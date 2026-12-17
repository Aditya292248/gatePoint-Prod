// Workspace invitations and members against a real Postgres. Accepting an invitation joins the
// inviting workspace (as a new account or a signed-in one) instead of creating a workspace; admins
// list, resend and revoke invitations, change roles and remove members.
//
// Negative cases: a non-admin cannot invite, list invitations, change roles or remove anyone (403);
// an expired, reused, revoked or resent-over link is refused, as is one for another address (the
// sign-up allow-list: portal/workspaceInvites.allowList.db.test.ts); the last admin can be neither demoted nor removed; a removed
// member's grants, sessions and pending approvals end with the membership.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

const databaseUrl = useTestDatabase();

const secretFromLink = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get("workspace_invite")!;
const unique = () => Math.random().toString(36).slice(2, 10);

describe.skipIf(!databaseUrl)("workspace invitations and members (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  const extraTenants: string[] = [];

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const admin = () => as(t.tokens.admin);

  async function invite(email: string, body: object = {}, headers = admin()) {
    return request(app)
      .post("/v1/dashboard/invites")
      .set(headers)
      .send({ email, ...body });
  }
  async function inviteOk(email: string, body: object = {}) {
    const response = await invite(email, body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return { id: response.body.invite.id as string, secret: secretFromLink(response.body.link), body: response.body };
  }
  const signup = (body: object) =>
    request(app)
      .post("/v1/portal/signup")
      .send({ password: "a-long-password", ...body });

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    t = await seedTenant(prisma, "members");
    other = await seedTenant(prisma, "members-other");
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId, ...extraTenants].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  // ---- inviting ----

  it("only an admin can invite or list invitations", async () => {
    for (const token of [t.tokens.reviewer, t.tokens.viewer]) {
      expect((await invite(`x-${unique()}@example.test`, {}, as(token))).status).toBe(403);
      expect((await request(app).get("/v1/dashboard/invites").set(as(token))).status).toBe(403);
    }
    expect(await prisma.workspaceInvite.count({ where: { tenantId: t.tenantId } })).toBe(0);
  });

  it("a new account made from an invitation joins the inviting workspace with the invited role", async () => {
    const email = `new-${unique()}@example.test`;
    const { id, secret, body } = await inviteOk(email, { role: "REVIEWER" });
    expect(body.link).toContain("#workspace_invite=");
    // No RESEND_API_KEY here: the email is only logged, so the admin sends the link.
    expect(body.email_sent).toBe(false);
    expect(body.invite).toMatchObject({ email, role: "REVIEWER", status: "pending" });
    // Only the hash is stored.
    const stored = await prisma.workspaceInvite.findUniqueOrThrow({ where: { id } });
    expect(stored.tokenHash).not.toContain(secret);

    const lookup = await request(app).post("/v1/portal/invites/lookup").send({ invite: secret }).expect(200);
    expect(lookup.body).toMatchObject({ tenant_name: t.tenantName, email, role: "REVIEWER" });

    const created = await signup({ email, workspace_invite: secret });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ tenant_id: t.tenantId, role: "REVIEWER" });

    // Its only membership is the inviting workspace's: no workspace of its own was created.
    const user = await prisma.portalUser.findUniqueOrThrow({ where: { email }, include: { memberships: true } });
    expect(user.memberships).toEqual([expect.objectContaining({ tenantId: t.tenantId, role: "REVIEWER" })]);
    expect(await prisma.workspaceInvite.findUniqueOrThrow({ where: { id } })).toMatchObject({
      acceptedByUserId: user.id,
    });

    // Single use: the same link cannot make another account or be accepted again.
    const reused = await signup({ email: `other-${unique()}@example.test`, workspace_invite: secret });
    expect(reused.status).toBe(403);
    expect((await request(app).post("/v1/portal/invites/lookup").send({ invite: secret })).status).toBe(403);
  });

  it("an existing account accepts while signed in and joins that workspace", async () => {
    // The other workspace's viewer joins this one.
    const viewer = await prisma.portalUser.findUniqueOrThrow({ where: { id: other.userIds.viewer } });
    const { secret } = await inviteOk(viewer.email, { role: "VIEWER" });

    const accepted = await request(app)
      .post("/v1/portal/invites/accept")
      .set(as(other.tokens.viewer))
      .send({ invite: secret });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body).toMatchObject({ tenant_id: t.tenantId, role: "VIEWER" });
    const memberships = await prisma.tenantMembership.findMany({ where: { userId: viewer.id } });
    expect(memberships.map((membership) => membership.tenantId).sort()).toEqual([other.tenantId, t.tenantId].sort());

    const again = await request(app)
      .post("/v1/portal/invites/accept")
      .set(as(other.tokens.viewer))
      .send({ invite: secret });
    expect(again.status).toBe(403);
  });

  it("refuses an invitation for another address", async () => {
    const { secret } = await inviteOk(`someone-${unique()}@example.test`);
    const created = await signup({ email: `impostor-${unique()}@example.test`, workspace_invite: secret });
    expect(created.status).toBe(403);
    expect(JSON.stringify(created.body)).toContain("workspace_invite_invalid");
    const accepted = await request(app)
      .post("/v1/portal/invites/accept")
      .set(as(other.tokens.admin))
      .send({ invite: secret });
    expect(accepted.status).toBe(403);
  });

  it("refuses an expired invitation", async () => {
    const email = `late-${unique()}@example.test`;
    const { id, secret } = await inviteOk(email);
    await prisma.workspaceInvite.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const created = await signup({ email, workspace_invite: secret });
    expect(created.status).toBe(403);
    expect(await prisma.portalUser.count({ where: { email } })).toBe(0);
    const listed = await request(app).get("/v1/dashboard/invites").set(admin()).expect(200);
    expect(listed.body.invites.find((row: { id: string }) => row.id === id)).toMatchObject({ status: "expired" });
    // An expired invitation does not block a new one for the same address.
    await inviteOk(email);
  });

  it("revoking and resending end the old link", async () => {
    const email = `resend-${unique()}@example.test`;
    const first = await inviteOk(email);
    expect((await invite(email)).status).toBe(409); // one open invitation per address

    const resent = await request(app)
      .post(`/v1/dashboard/invites/${first.id}/resend`)
      .set(admin())
      .send({})
      .expect(200);
    const second = secretFromLink(resent.body.link);
    expect(second).not.toBe(first.secret);
    expect((await signup({ email, workspace_invite: first.secret })).status).toBe(403);

    await request(app).delete(`/v1/dashboard/invites/${first.id}`).set(admin()).expect(200);
    expect((await signup({ email, workspace_invite: second })).status).toBe(403);
    expect((await request(app).post(`/v1/dashboard/invites/${first.id}/resend`).set(admin()).send({})).status).toBe(
      409,
    );
    // Another workspace's admin cannot touch it.
    expect((await request(app).delete(`/v1/dashboard/invites/${first.id}`).set(as(other.tokens.admin))).status).toBe(
      404,
    );
  });

  it("refuses to invite an existing member", async () => {
    const reviewer = await prisma.portalUser.findUniqueOrThrow({ where: { id: t.userIds.reviewer } });
    expect((await invite(reviewer.email)).status).toBe(409);
  });

  it("a sign-up without an invitation still creates its own workspace", async () => {
    const email = `solo-${unique()}@example.test`;
    const created = await signup({ email, tenant_name: `Solo ${unique()}` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.tenant_id).not.toBe(t.tenantId);
    extraTenants.push(created.body.tenant_id);
    expect((await signup({ email: `x-${unique()}@example.test` })).status).toBe(400);
  });

  // ---- members ----

  it("lists members for any member; only an admin changes roles", async () => {
    const listed = await request(app).get("/v1/dashboard/members").set(as(t.tokens.viewer)).expect(200);
    expect(listed.body.can_manage).toBe(false);
    expect(listed.body.members.map((member: { user_id: string }) => member.user_id)).toEqual(
      expect.arrayContaining(Object.values(t.userIds)),
    );

    const change = (token: string, role: string) =>
      request(app).patch(`/v1/dashboard/members/${t.userIds.viewer}`).set(as(token)).send({ role });
    expect((await change(t.tokens.reviewer, "ADMIN")).status).toBe(403);
    expect((await change(t.tokens.admin, "REVIEWER")).status).toBe(200);
    expect((await change(t.tokens.admin, "VIEWER")).status).toBe(200);
  });

  it("keeps the last admin: they can be neither demoted nor removed", async () => {
    const demote = await request(app)
      .patch(`/v1/dashboard/members/${t.userIds.admin}`)
      .set(admin())
      .send({ role: "VIEWER" });
    expect(demote.status).toBe(409);
    expect((await request(app).delete(`/v1/dashboard/members/${t.userIds.admin}`).set(admin())).status).toBe(409);
  });

  it("removing a member revokes their agent grants, sessions and pending approvals", async () => {
    const { savePersonCell } = await import("../../policies/layerCells");
    const { CHAIN_TX_OPTIONS } = await import("../../audit/chain");
    // The seeded REVIEWER has an MCP grant, (here) a pending approval for a call made for them, and
    // a person row.
    await prisma.toolCall.update({ where: { id: t.toolCallIds[0] }, data: { userId: t.userIds.reviewer } });
    await prisma.$transaction(
      (tx) =>
        savePersonCell(
          tx,
          { tenantId: t.tenantId, userId: t.userIds.reviewer, actionId: "gmail.forward", layer: "ADMIN" },
          { effect: "BLOCK", conditions: [] },
          t.userIds.admin,
        ),
      CHAIN_TX_OPTIONS,
    );
    expect(await prisma.agentUserGrant.count({ where: { id: t.grantId } })).toBe(1);

    expect(
      (await request(app).delete(`/v1/dashboard/members/${t.userIds.reviewer}`).set(as(t.tokens.viewer))).status,
    ).toBe(403);
    const removed = await request(app).delete(`/v1/dashboard/members/${t.userIds.reviewer}`).set(admin());
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.removed).toMatchObject({ grants_revoked: 1, approvals_denied: 1, permissions_removed: 1 });

    expect(await prisma.agentUserGrant.count({ where: { id: t.grantId } })).toBe(0);
    expect(await prisma.tenantMembership.count({ where: { tenantId: t.tenantId, userId: t.userIds.reviewer } })).toBe(
      0,
    );
    expect(await prisma.approval.findUniqueOrThrow({ where: { id: t.approvalIds[0] } })).toMatchObject({
      status: "DENIED",
    });
    expect(await prisma.toolCall.findUniqueOrThrow({ where: { id: t.toolCallIds[0] } })).toMatchObject({
      status: "DENIED",
      errorCode: "member_removed",
    });
    expect(
      await prisma.policy.count({ where: { tenantId: t.tenantId, userId: t.userIds.reviewer, isEnabled: true } }),
    ).toBe(0);
    // Their session is refused from the next request.
    const refused = await request(app).get("/v1/dashboard/members").set(as(t.tokens.reviewer));
    expect(refused.status).toBe(401);
    expect(JSON.stringify(refused.body)).toContain("not_a_member");
  });
});
