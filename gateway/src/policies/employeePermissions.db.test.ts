// The employee permission layers against a real Postgres, through the dashboard routes and the real
// executeAction (CONNECTOR_MODE=fake): an admin's workspace default, person row and agent row, and
// the person's own restrict-only self layer, which the engine combines strictest-wins.
//
// Negative cases: a self setting looser than the admin's level is a 400; an employee cannot write a
// person row (403) or anyone else's self settings (403), and an admin cannot write theirs either; a
// stored self setting the admin later tightened past never loosens a call; a reviewer cannot decide
// someone's self-imposed Ask or their own admin-imposed one.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../pipeline/executeAction");
const { resetFakeMailboxes } = await import("../pipeline/connectors/gmail");

const ACTION = "gmail.forward";
const INTERNAL = "finance@acme.com";
const EXTERNAL = "billing@evil-payments.com";

interface ActionPermission {
  action_id: string;
  admin: { effect: string; layer: string | null };
  self: { effect: string } | null;
  self_options: string[];
  effective: { effect: string; layer: string | null };
  agents: Array<{ agent_id: string; effect: string; layer: string | null }>;
}

describe.skipIf(!databaseUrl)("employee permission layers (real database, fake Gmail)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  // The employee is the seeded VIEWER; their agent acts for them with their own Gmail connection.
  let employee: string;
  let agentId: string;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const admin = () => as(t.tokens.admin);
  const me = () => as(t.tokens.viewer);

  const putDefault = (body: object) =>
    request(app).put(`/v1/dashboard/rules/*/${ACTION}`).set(admin()).send(body).expect(200);
  const putAgent = (body: object) =>
    request(app).put(`/v1/dashboard/rules/${agentId}/${ACTION}`).set(admin()).send(body).expect(200);
  const putPerson = (body: object, headers = admin(), userId = employee) =>
    request(app).put(`/v1/dashboard/people/${userId}/rules/${ACTION}`).set(headers).send(body);
  const putSelf = (body: object, headers = me(), userId = employee) =>
    request(app).put(`/v1/dashboard/people/${userId}/self-rules/${ACTION}`).set(headers).send(body);
  const permissionsOf = async (headers = me(), userId = employee): Promise<ActionPermission> => {
    const response = await request(app).get(`/v1/dashboard/people/${userId}/permissions`).set(headers).expect(200);
    return (response.body.actions as ActionPermission[]).find((action) => action.action_id === ACTION)!;
  };
  const forward = (to: string, agent = agentId) =>
    executeAction({
      tenantId: t.tenantId,
      agentId: agent,
      userId: employee,
      actionId: ACTION,
      args: { messageId: DEMO_INJECTION_MESSAGE_ID, to: [to] },
    });

  async function resetLayers() {
    await prisma.ruleGridCell.deleteMany({ where: { tenantId: t.tenantId, subjectType: "USER" } });
    await prisma.ruleGridCell.deleteMany({ where: { tenantId: t.tenantId, agentKey: agentId } });
    await prisma.policy.updateMany({
      where: { tenantId: t.tenantId, OR: [{ userId: { not: null } }, { agentId }] },
      data: { isEnabled: false },
    });
    await putDefault({ effect: "ALLOW" });
  }

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "layers");
    other = await seedTenant(prisma, "layers-other");
    employee = t.userIds.viewer;
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));

    agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: "Claude · employee" } });
    const membership = await prisma.tenantMembership.findUniqueOrThrow({
      where: { tenantId_userId: { tenantId: t.tenantId, userId: employee } },
    });
    await prisma.agentUserGrant.create({
      data: { tenantId: t.tenantId, userId: employee, membershipId: membership.id, agentId, oauthClientId: null },
    });
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: employee,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "employee@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(async () => {
    resetFakeMailboxes();
    await resetLayers();
  });

  // ---- the admin layers ----

  it("person row beats the workspace default; the agent's own row beats the person row", async () => {
    await putPerson({ effect: "BLOCK" }).expect(200);
    expect(await forward(INTERNAL)).toMatchObject({ status: "denied" });
    expect(await permissionsOf()).toMatchObject({
      admin: { effect: "BLOCK", layer: "person" },
      effective: { effect: "BLOCK", layer: "person" },
    });

    await putAgent({ effect: "ALLOW" });
    expect(await forward(INTERNAL)).toMatchObject({ status: "succeeded" });
    const permission = await permissionsOf();
    expect(permission.agents).toEqual([
      expect.objectContaining({ agent_id: agentId, effect: "ALLOW", layer: "agent" }),
    ]);
  });

  it("an employee cannot write a person row (403), for themselves or anyone", async () => {
    expect((await putPerson({ effect: "ALLOW" }, me())).status).toBe(403);
    expect((await putPerson({ effect: "ALLOW" }, as(t.tokens.reviewer))).status).toBe(403);
    expect((await request(app).put(`/v1/dashboard/rules/*/${ACTION}`).set(me()).send({ effect: "ALLOW" })).status).toBe(
      403,
    );
  });

  // ---- the self layer ----

  it("admin Allow + self Ask: the call asks the employee, and the decision log says self decided", async () => {
    const saved = await putSelf({ effect: "ASK" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const result = await forward(INTERNAL);
    expect(result).toMatchObject({ status: "approval_pending" });
    if (result.status !== "approval_pending") throw new Error("expected a held call");
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: result.approvalId } });
    expect(approval.imposedBy).toBe("SELF");

    const decided = await prisma.decisionLog.findFirstOrThrow({
      where: {
        tenantId: t.tenantId,
        kind: "policy.decided",
        payload: { path: ["toolCallId"], equals: result.toolCallId },
      },
    });
    expect(decided.payload).toMatchObject({ effect: "require_approval", layer: "self" });
    expect(await permissionsOf()).toMatchObject({
      admin: { effect: "ALLOW", layer: "default" },
      self: { effect: "ASK" },
      effective: { effect: "ASK", layer: "self" },
    });
  });

  it("a self condition (Ask before sending outside acme.com) applies; inside it runs", async () => {
    const saved = await putSelf({
      effect: "ALLOW",
      conditions: [{ field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" }],
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(await forward(EXTERNAL)).toMatchObject({ status: "approval_pending" });
    expect(await forward(INTERNAL)).toMatchObject({ status: "succeeded" });
  });

  it("refuses a self setting looser than the admin's level (400), and allows that level or stricter", async () => {
    await putPerson({ effect: "ASK" }).expect(200);
    expect(await permissionsOf()).toMatchObject({ admin: { effect: "ASK" }, self_options: ["ASK", "BLOCK"] });

    const looser = await putSelf({ effect: "ALLOW" });
    expect(looser.status).toBe(400);
    expect(looser.body.error?.code ?? looser.body.code).toBe("looser_than_admin");
    expect(await prisma.ruleGridCell.count({ where: { tenantId: t.tenantId, layer: "SELF" } })).toBe(0);

    expect((await putSelf({ effect: "ASK" })).status).toBe(200);
    expect((await putSelf({ effect: "BLOCK" })).status).toBe(200);

    // A condition row may only be stricter than the setting it belongs to.
    const allowRow = await putSelf({
      effect: "BLOCK",
      conditions: [{ field: "derived.external_recipients", operator: "equals", value: false, effect: "ASK" }],
    });
    expect(allowRow.status).toBe(400);
  });

  it("admin Block locks it: only Block can be saved", async () => {
    await putPerson({ effect: "BLOCK" }).expect(200);
    expect(await permissionsOf()).toMatchObject({ self_options: ["BLOCK"] });
    expect((await putSelf({ effect: "ASK" })).status).toBe(400);
    expect((await putSelf({ effect: "BLOCK" })).status).toBe(200);
  });

  it("a stored self setting never loosens: the admin tightening later wins", async () => {
    expect((await putSelf({ effect: "ASK" })).status).toBe(200);
    await putPerson({ effect: "BLOCK" }).expect(200);

    expect(await forward(INTERNAL)).toMatchObject({ status: "denied" });
    expect(await permissionsOf()).toMatchObject({
      self: { effect: "ASK" },
      effective: { effect: "BLOCK", layer: "person" },
    });
  });

  it("the employee's stricter choice stays when the admin loosens later", async () => {
    await putPerson({ effect: "ASK" }).expect(200);
    expect((await putSelf({ effect: "BLOCK" })).status).toBe(200);
    await putPerson({ effect: "ALLOW" }).expect(200);

    expect(await forward(INTERNAL)).toMatchObject({ status: "denied" });
    expect(await permissionsOf()).toMatchObject({
      admin: { effect: "ALLOW" },
      effective: { effect: "BLOCK", layer: "self" },
    });
  });

  it("nobody else writes a person's self settings (403), not even an admin", async () => {
    expect((await putSelf({ effect: "BLOCK" }, as(t.tokens.reviewer))).status).toBe(403);
    expect((await putSelf({ effect: "BLOCK" }, admin())).status).toBe(403);
    expect(
      (await request(app).delete(`/v1/dashboard/people/${employee}/self-rules/${ACTION}`).set(admin())).status,
    ).toBe(403);
    // Another workspace's admin cannot reach this person at all.
    expect((await putPerson({ effect: "BLOCK" }, as(other.tokens.admin))).status).toBe(404);
    expect(await prisma.ruleGridCell.count({ where: { tenantId: t.tenantId, subjectType: "USER" } })).toBe(0);
  });

  it("an employee sees only their own effective permissions; admins see anyone's", async () => {
    expect((await request(app).get(`/v1/dashboard/people/${t.userIds.reviewer}/permissions`).set(me())).status).toBe(
      403,
    );
    const own = await request(app).get(`/v1/dashboard/people/${employee}/permissions`).set(me()).expect(200);
    expect(own.body).toMatchObject({ can_edit_self: true, can_edit_admin: false });
    const asAdmin = await request(app).get(`/v1/dashboard/people/${employee}/permissions`).set(admin()).expect(200);
    expect(asAdmin.body).toMatchObject({ can_edit_self: false, can_edit_admin: true });
  });

  it("clearing the self setting leaves the admin's level alone", async () => {
    expect((await putSelf({ effect: "BLOCK" })).status).toBe(200);
    await request(app).delete(`/v1/dashboard/people/${employee}/self-rules/${ACTION}`).set(me()).expect(200);
    expect(await forward(INTERNAL)).toMatchObject({ status: "succeeded" });
  });

  // ---- who decides an Ask ----

  describe("self-approval", () => {
    const approve = (toolCallId: string, token: string) =>
      request(app).post(`/v1/dashboard/tool-calls/${toolCallId}/approve`).set(as(token)).send({});

    it("the employee may approve their own self-imposed Ask; a reviewer may not", async () => {
      expect((await putSelf({ effect: "ASK" })).status).toBe(200);
      const held = await forward(INTERNAL);
      if (held.status !== "approval_pending") throw new Error("expected a held call");

      const byReviewer = await approve(held.toolCallId, t.tokens.reviewer);
      expect(byReviewer.status).toBe(403);
      expect(JSON.stringify(byReviewer.body)).toContain("self_confirmation_only");

      const byEmployee = await approve(held.toolCallId, t.tokens.viewer);
      expect(byEmployee.status, JSON.stringify(byEmployee.body)).toBe(200);
      const approval = await prisma.approval.findUniqueOrThrow({ where: { id: held.approvalId } });
      expect(approval).toMatchObject({ status: "APPROVED", decidedByUserId: employee });
    });

    it("an admin-imposed Ask goes to a reviewer: the employee cannot approve it", async () => {
      await putPerson({ effect: "ASK" }).expect(200);
      const held = await forward(INTERNAL);
      if (held.status !== "approval_pending") throw new Error("expected a held call");
      expect((await prisma.approval.findUniqueOrThrow({ where: { id: held.approvalId } })).imposedBy).toBe("ADMIN");

      expect((await approve(held.toolCallId, t.tokens.viewer)).status).toBe(403);
      expect((await approve(held.toolCallId, t.tokens.reviewer)).status).toBe(200);
    });

    it("when both layers ask, it is the admin's Ask (a reviewer decides)", async () => {
      await putPerson({ effect: "ASK" }).expect(200);
      expect((await putSelf({ effect: "ASK" })).status).toBe(200);
      const held = await forward(INTERNAL);
      if (held.status !== "approval_pending") throw new Error("expected a held call");
      expect((await prisma.approval.findUniqueOrThrow({ where: { id: held.approvalId } })).imposedBy).toBe("ADMIN");
      expect((await approve(held.toolCallId, t.tokens.viewer)).status).toBe(403);
    });

    it("a reviewer cannot approve their own admin-imposed Ask", async () => {
      // The seeded call, made for the REVIEWER this time; its approval is admin-imposed.
      await prisma.toolCall.update({ where: { id: t.toolCallIds[0] }, data: { userId: t.userIds.reviewer } });
      const response = await approve(t.toolCallIds[0], t.tokens.reviewer);
      expect(response.status).toBe(403);
      expect(JSON.stringify(response.body)).toContain("own_request");
      expect((await approve(t.toolCallIds[0], t.tokens.admin)).status).toBe(200);
    });

    it("an admin cannot approve their own admin-imposed Ask while someone else can review it", async () => {
      // The other workspace's seeded call, made for its ADMIN; it has a REVIEWER too.
      await prisma.toolCall.update({ where: { id: other.toolCallIds[0] }, data: { userId: other.userIds.admin } });
      const own = await approve(other.toolCallIds[0], other.tokens.admin);
      expect(own.status).toBe(403);
      expect(JSON.stringify(own.body)).toContain("own_request");
      const inbox = await request(app).get("/v1/dashboard/approvals").set(as(other.tokens.admin)).expect(200);
      expect(inbox.body.approvals[0]).toMatchObject({ imposed_by: "admin", can_decide: false });

      // Once nobody else could review (a one-person workspace), the admin decides it, and the
      // decision log says it was their own.
      await prisma.portalUser.deleteMany({ where: { id: { in: [other.userIds.reviewer, other.userIds.viewer] } } });
      const alone = await approve(other.toolCallIds[0], other.tokens.admin);
      expect(alone.status, JSON.stringify(alone.body)).toBe(200);
      const decided = await prisma.decisionLog.findFirstOrThrow({
        where: {
          tenantId: other.tenantId,
          kind: "approval.decided",
          payload: { path: ["toolCallId"], equals: other.toolCallIds[0] },
        },
      });
      expect(decided.payload).toMatchObject({ decision: "approved", imposedBy: "admin", selfApproved: true });
    });
  });

  // ---- who can read the layers ----

  it("lists a person's rows and own settings only to admins and that person", async () => {
    await putPerson({ effect: "ASK" }).expect(200);
    expect((await putSelf({ effect: "BLOCK" })).status).toBe(200);
    const ids = async (token: string) =>
      (
        (await request(app).get("/v1/dashboard/policies").set(as(token)).expect(200)).body.policies as Array<{
          policy_id: string;
        }>
      ).map((policy) => policy.policy_id);
    const personal = (list: string[]) => list.filter((id) => /^(person|self):/.test(id)).sort();

    // Another member sees the workspace's policies but none of the employee's (negative case).
    const byReviewer = await ids(t.tokens.reviewer);
    expect(byReviewer.some((id) => id.startsWith("grid:"))).toBe(true);
    expect(personal(byReviewer)).toEqual([]);
    expect(personal(await ids(t.tokens.viewer))).toEqual(
      [`person:${employee}:${ACTION}`, `self:${employee}:${ACTION}`].sort(),
    );
    expect(personal(await ids(t.tokens.admin))).toEqual(
      [`person:${employee}:${ACTION}`, `self:${employee}:${ACTION}`].sort(),
    );
  });
});
