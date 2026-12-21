// Workspace invitations by email against a real Postgres, with Resend replaced by
// test/fakeResend.ts: inviting or resending emails the link to the invited address and still
// returns it, and signing up from it asks the new account to confirm its address first.
//
// Negative cases: when Resend refuses, or the workspace reached its daily cap of invitation emails,
// the invitation is still created and its link returned (email_sent false); a resent invitation's
// old link stops working.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, cookieValue, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";
import { stubResend, tokenIn } from "../../test/fakeResend";

const WEB_APP_URL = "http://web.test";
process.env.WEB_APP_URL = WEB_APP_URL;
process.env.RATE_LIMIT_PORTAL_AUTH_PER_MIN = "1000";
const databaseUrl = useTestDatabase();
process.env.RESEND_API_KEY = "re_test_key";
process.env.EMAIL_FROM = "Gatepoint <noreply@mail.example.test>";
const resend = stubResend();

const secretFromLink = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get("workspace_invite")!;
const unique = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!databaseUrl)("workspace invitations by email (real database, fake Resend)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let adminEmail: string;
  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    t = await seedTenant(prisma, "invite-email");
    adminEmail = (await prisma.portalUser.findUniqueOrThrow({ where: { id: t.userIds.admin } })).email;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
    vi.unstubAllGlobals();
  });

  it("inviting emails the link to the invited address, and also returns it", async () => {
    const email = `invitee-${unique()}@example.test`;
    const response = await request(app).post("/v1/dashboard/invites").set(admin()).send({ email, role: "REVIEWER" });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.email_sent).toBe(true);
    expect(response.body.link).toMatch(new RegExp(`^${WEB_APP_URL}/join#workspace_invite=gpwi_`));

    const sent = resend.to(email);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toBe(`${adminEmail} invited you to ${t.tenantName} on Gatepoint`);
    expect(sent[0].text).toContain(response.body.link);
    expect(sent[0].text).toContain(`${t.tenantName} workspace on Gatepoint as a reviewer`);
  });

  it("resending emails a new link, and the old one stops working", async () => {
    const email = `resent-${unique()}@example.test`;
    const first = await request(app).post("/v1/dashboard/invites").set(admin()).send({ email }).expect(201);
    const resent = await request(app)
      .post(`/v1/dashboard/invites/${first.body.invite.id}/resend`)
      .set(admin())
      .send({})
      .expect(200);
    expect(resent.body.email_sent).toBe(true);
    expect(resent.body.link).not.toBe(first.body.link);
    expect(resend.to(email).map((sent) => sent.text.includes(resent.body.link))).toEqual([false, true]);

    const lookup = (link: string) =>
      request(app)
        .post("/v1/portal/invites/lookup")
        .send({ invite: secretFromLink(link) });
    expect((await lookup(first.body.link)).status).toBe(403);
    expect((await lookup(resent.body.link)).status).toBe(200);
  });

  it("still creates the invitation and returns its link when the email cannot be sent", async () => {
    const email = `unsent-${unique()}@example.test`;
    resend.answer(500);
    try {
      const response = await request(app).post("/v1/dashboard/invites").set(admin()).send({ email });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      expect(response.body.email_sent).toBe(false);
      expect(response.body.link).toContain("#workspace_invite=");
      expect(await prisma.workspaceInvite.count({ where: { tenantId: t.tenantId, email } })).toBe(1);
    } finally {
      resend.answer(200);
    }
  });

  it("signing up from the invitation asks the new account to confirm its address, then joins it", async () => {
    const email = `joiner-${unique()}@example.test`;
    const invited = await request(app)
      .post("/v1/dashboard/invites")
      .set(admin())
      .send({ email, role: "REVIEWER" })
      .expect(201);

    const created = await request(app)
      .post("/v1/portal/signup")
      .send({ email, password: "a-long-password", workspace_invite: secretFromLink(invited.body.link) });
    expect(created.status, JSON.stringify(created.body)).toBe(202);
    expect(created.body).toEqual({ status: "verification_sent", email });
    expect(cookieValue(created, "gp_session")).toBeUndefined();

    await vi.waitFor(() => expect(resend.to(email)).toHaveLength(2));
    const verification = resend.to(email)[1];
    expect(verification.subject).toBe("Confirm your email address");
    const verified = await request(app)
      .post("/v1/portal/verify-email")
      .send({ token: tokenIn(verification.text), password: "a-long-password" });
    expect(verified.status, JSON.stringify(verified.body)).toBe(200);
    expect(verified.body).toMatchObject({ tenant_id: t.tenantId, role: "REVIEWER", email });
  });

  it("stops emailing once the workspace sent its daily cap of invitations, and still returns the link", async () => {
    // Every invitation and resend leaves an audit row; the cap counts them.
    const before = await prisma.auditLog.count({ where: { tenantId: t.tenantId, eventType: "member.invited" } });
    await prisma.auditLog.createMany({
      data: Array.from({ length: Math.max(0, 50 - before) }, () => ({
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        eventType: "member.invited",
        success: true,
      })),
    });
    const email = `capped-${unique()}@example.test`;
    const response = await request(app).post("/v1/dashboard/invites").set(admin()).send({ email });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.email_sent).toBe(false);
    expect(response.body.link).toContain("#workspace_invite=");
    expect(resend.to(email)).toHaveLength(0);
  });
});
