// Audit #1: dashboard credentials follow the user's current membership, against a real Postgres.
// A session (cookie or header) or PAT issued while the user was a member stops working once the
// membership is removed (401 not_a_member), and acts with the current role once the role changes.
// A member removed and added again does not get their old credentials back, whatever the
// timestamps say. Negative cases: the other members and the root token keep working.
import { randomBytes } from "crypto";
import type { Express } from "express";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const databaseUrl = useTestDatabase();

describe.skipIf(!databaseUrl)("dashboard credentials after a membership change (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  const userIds: string[] = [];

  const CSRF = "membership-test-csrf";
  const header = (token: string) => ({ "X-Root-Admin-Token": token });
  const cookie = (token: string) => ({ Cookie: `gp_session=${token}` });
  // A cookie session with a matching CSRF cookie and header, for write routes.
  const cookieWrite = (token: string) => ({ Cookie: `gp_session=${token}; gp_csrf=${CSRF}`, "X-CSRF-Token": CSRF });

  /** A new member of the seeded tenant with `role`, a session and a PAT issued now. */
  async function newMember(role: MembershipRole) {
    const { createPortalSession } = await import("../utils/session");
    const { generateApiKey, hashApiKey } = await import("../utils/security");

    const user = await prisma.portalUser.create({
      data: { email: `member-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "not-a-real-hash" },
    });
    userIds.push(user.id);
    const membership = await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: user.id, role } });
    const { token: session } = await createPortalSession({ tenantId: t.tenantId, userId: user.id, role });
    const pat = generateApiKey();
    await prisma.portalPersonalAccessToken.create({
      data: {
        tenantId: t.tenantId,
        userId: user.id,
        membershipId: membership.id,
        role,
        name: "membership test",
        tokenHash: await hashApiKey(pat),
        tokenPrefix: pat.slice(0, 8),
        scopes: [],
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    return { userId: user.id, membershipId: membership.id, session, pat };
  }

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "membership");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.portalUser.deleteMany({ where: { id: { in: userIds } } });
      await prisma.$disconnect();
    }
  });

  describe("a removed member", () => {
    it("is refused with their existing session cookie, as not_a_member", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      expect((await request(app).get("/v1/dashboard/tenant").set(cookie(member.session))).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: member.membershipId } });

      const response = await request(app).get("/v1/dashboard/tenant").set(cookie(member.session));
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("not_a_member");
    });

    it("is refused with their existing session in the header", async () => {
      const member = await newMember(MembershipRole.VIEWER);
      expect((await request(app).get("/v1/dashboard/tenant").set(header(member.session))).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: member.membershipId } });

      const response = await request(app).get("/v1/dashboard/tenant").set(header(member.session));
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("not_a_member");
    });

    it("is refused with their existing personal access token", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      expect((await request(app).get("/v1/dashboard/agents").set(header(member.pat))).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: member.membershipId } });

      const response = await request(app).get("/v1/dashboard/agents").set(header(member.pat));
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe("not_a_member");
    });

    // The new membership is dated before the credentials, so no timestamp comparison can tell them
    // apart: only the credential's link to the membership it was issued under does.
    it("stays refused with credentials issued before they were removed and added again", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      await prisma.tenantMembership.delete({ where: { id: member.membershipId } });
      await prisma.tenantMembership.create({
        data: { tenantId: t.tenantId, userId: member.userId, role: "ADMIN", createdAt: new Date(0) },
      });

      expect((await request(app).get("/v1/dashboard/tenant").set(cookie(member.session))).status).toBe(401);
      expect((await request(app).get("/v1/dashboard/tenant").set(header(member.session))).status).toBe(401);
      expect((await request(app).get("/v1/dashboard/agents").set(header(member.pat))).status).toBe(401);
    });
  });

  describe("a demoted member", () => {
    it("loses ADMIN routes on their existing session", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      const adminRoute = () => request(app).get("/v1/dashboard/personal-access-tokens").set(header(member.session));
      expect((await adminRoute()).status).toBe(200);

      await prisma.tenantMembership.update({ where: { id: member.membershipId }, data: { role: "VIEWER" } });

      const response = await adminRoute();
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      // The workspace reports the current role, which the web UI uses to hide admin controls.
      const tenant = await request(app).get("/v1/dashboard/tenant").set(cookie(member.session));
      expect(tenant.status).toBe(200);
      expect(tenant.body.role).toBe("VIEWER");
    });

    it("is refused on a CSRF-protected write route through the cookie, and nothing changes", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      await prisma.tenantMembership.update({ where: { id: member.membershipId }, data: { role: "REVIEWER" } });

      // insufficient_role, not a CSRF error: the CSRF check passed and the role check refused.
      const response = await request(app)
        .delete(`/v1/dashboard/policies/${t.policyIdentifier}`)
        .set(cookieWrite(member.session));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect(await prisma.policy.count({ where: { tenantId: t.tenantId, policyIdentifier: t.policyIdentifier } })).toBe(
        1,
      );
    });

    it("loses ADMIN routes on their existing personal access token", async () => {
      const member = await newMember(MembershipRole.ADMIN);
      await prisma.tenantMembership.update({ where: { id: member.membershipId }, data: { role: "REVIEWER" } });

      // requireTenantRole refuses before the body is read, so an empty body is enough.
      const response = await request(app)
        .delete(`/v1/dashboard/policies/${t.policyIdentifier}`)
        .set(header(member.pat));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect(await prisma.policy.count({ where: { tenantId: t.tenantId, policyIdentifier: t.policyIdentifier } })).toBe(
        1,
      );
    });

    it("gains a promoted role on their existing session", async () => {
      const member = await newMember(MembershipRole.VIEWER);
      await prisma.tenantMembership.update({ where: { id: member.membershipId }, data: { role: "ADMIN" } });

      expect((await request(app).get("/v1/dashboard/personal-access-tokens").set(header(member.session))).status).toBe(
        200,
      );
    });
  });

  describe("unaffected credentials (negative cases)", () => {
    it("other members keep working with their sessions, cookies and PATs after one is removed", async () => {
      const leaver = await newMember(MembershipRole.ADMIN);
      await prisma.tenantMembership.delete({ where: { id: leaver.membershipId } });

      for (const role of ["viewer", "reviewer", "admin"] as const) {
        const viaHeader = await request(app).get("/v1/dashboard/tenant").set(header(t.tokens[role]));
        expect(viaHeader.status).toBe(200);
        expect(viaHeader.body.role).toBe(role.toUpperCase());
        expect((await request(app).get("/v1/dashboard/tenant").set(cookie(t.tokens[role]))).status).toBe(200);
      }
      expect((await request(app).get("/v1/dashboard/personal-access-tokens").set(header(t.tokens.admin))).status).toBe(
        200,
      );
      expect((await request(app).get("/v1/dashboard/agents").set(header(t.tokens.pat))).status).toBe(200);
    });

    it("the root token keeps working: it has no membership to check", async () => {
      const leaver = await newMember(MembershipRole.ADMIN);
      await prisma.tenantMembership.delete({ where: { id: leaver.membershipId } });

      const response = await request(app)
        .get("/v1/dashboard/agents")
        .set({ ...header(ROOT_TOKEN), "X-Gatepoint-Tenant": t.tenantId });
      expect(response.status).toBe(200);
      expect(response.body.agents.map((agent: { id: string }) => agent.id)).toContain(t.agentId);
    });
  });
});
