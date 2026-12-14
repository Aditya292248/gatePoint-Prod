// Workspace invitations on a gateway with a sign-up allow-list (SIGNUP_ALLOWED_EMAILS), against a
// real Postgres. The list still decides who may get an account: an admin cannot invite an address it
// refuses, and a new password account made from an invitation still needs the operator's sign-up
// invitation as proof the person owns the address (a workspace invitation is the admin's say-so).
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const LISTED_DOMAIN = "allowed-invites.example.test";
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();
// After useTestDatabase(), which blanks it for every other suite.
process.env.SIGNUP_ALLOWED_EMAILS = `@${LISTED_DOMAIN}`;

const { createApp } = await import("../app");
const { createSignupInvitation } = await import("./signupInvitations");

const secretFromLink = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get("workspace_invite")!;
const unique = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!databaseUrl)("workspace invitations under a sign-up allow-list (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });
  const invite = (email: string) => request(app).post("/v1/dashboard/invites").set(admin()).send({ email });
  const signup = (body: object) =>
    request(app)
      .post("/v1/portal/signup")
      .send({ password: "a-long-password", ...body });

  beforeAll(async () => {
    app = createApp();
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "invite-list");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.portalUser.deleteMany({ where: { email: { endsWith: `@${LISTED_DOMAIN}` } } });
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("refuses to invite an address the list does not accept", async () => {
    const response = await invite(`someone-${unique()}@elsewhere.example.test`);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("signup_not_allowed");
    expect(await prisma.workspaceInvite.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });

  it("still needs proof of ownership for a new password account", async () => {
    const email = `priya-${unique()}@${LISTED_DOMAIN}`;
    const created = await invite(email);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const workspaceInvite = secretFromLink(created.body.link);

    const refused = await signup({ email, workspace_invite: workspaceInvite });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("invitation_required");
    expect(await prisma.portalUser.count({ where: { email } })).toBe(0);

    // With the operator's sign-up invitation as proof, the account joins the inviting workspace.
    const { secret } = await createSignupInvitation({ email });
    const joined = await signup({ email, workspace_invite: workspaceInvite, invitation: secret });
    expect(joined.status, JSON.stringify(joined.body)).toBe(201);
    expect(joined.body).toMatchObject({ tenant_id: t.tenantId, role: "VIEWER" });
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { email }, include: { memberships: true } });
    expect(user.memberships.map((membership) => membership.tenantId)).toEqual([t.tenantId]);
  });
});
