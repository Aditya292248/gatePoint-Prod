// The rule preview against a real Postgres: POST /v1/dashboard/rules/:agentKey/:actionId/preview
// re-decides an action's recent calls (their stored evaluatedPayload) under a candidate cell,
// with the real compiler and engine, and compares the result with what was decided then. It never
// writes. Negative cases: another tenant's calls are never included and its agents are a 404, a
// candidate the save route would refuse is refused the same way, an agent's cell never changes
// another agent's result, calls without a stored copy are skipped (and counted), and the summary
// carries no addresses or message text.
import { randomUUID } from "crypto";
import type { Express } from "express";
import type { PrismaClient, ToolCallStatus } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  cleanupTenants,
  policyDocument,
  seedTenant,
  useTestDatabase,
  writeHandWrittenPolicy,
  type SeededTenant,
} from "../../test/db";

const databaseUrl = useTestDatabase();

const external = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };

type Effect = "ALLOW" | "ASK" | "BLOCK";

describe.skipIf(!databaseUrl)("rule preview (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  let seedGridDefaults: typeof import("../../policies/gridCells").seedGridDefaults;
  let findConnectorAction: typeof import("../../pipeline/executeAction").findConnectorAction;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const previewUrl = (agentKey: string, actionId = "gmail.forward") =>
    `/v1/dashboard/rules/${agentKey}/${actionId}/preview`;
  const preview = (tenant: SeededTenant, agentKey: string, body: object, actionId = "gmail.forward") =>
    request(app).post(previewUrl(agentKey, actionId)).set(as(tenant.tokens.viewer)).send(body);
  const save = (tenant: SeededTenant, agentKey: string, body: object, actionId = "gmail.forward") =>
    request(app).put(`/v1/dashboard/rules/${agentKey}/${actionId}`).set(as(tenant.tokens.admin)).send(body);

  /** A call the way executeAction records it: the engine's input, the decision and the status. */
  async function seedCall(
    tenant: SeededTenant,
    agentId: string,
    options: {
      to: string[];
      status?: ToolCallStatus;
      decided?: "allow" | "require_approval" | "deny";
      snapshot?: boolean;
      body?: string;
      createdAt?: Date;
      actionId?: string;
    },
  ) {
    const actionId = options.actionId ?? "gmail.forward";
    const action = findConnectorAction(actionId)!;
    const args = action.args.parse(
      actionId === "gmail.forward"
        ? { messageId: "m1", to: options.to, note: options.body }
        : { to: options.to, subject: "subject", body: options.body ?? "body" },
    );
    const derived = action.derive(args, { tenantVerifiedDomains: ["acme.com"] });
    const payload = {
      tenant_id: tenant.tenantId,
      agent_id: agentId,
      user_id: tenant.userIds.reviewer,
      connector_id: "gmail",
      action_id: actionId,
      args,
      derived,
    };
    const status = options.status ?? "SUCCEEDED";
    return prisma.toolCall.create({
      data: {
        tenantId: tenant.tenantId,
        agentId,
        userId: tenant.userIds.reviewer,
        toolId: actionId,
        actionId,
        intent: "connector_action",
        args,
        status,
        ...(options.snapshot === false ? {} : { evaluatedPayload: payload }),
        meta: {
          decision: {
            effect:
              options.decided ??
              (status === "DENIED" ? "deny" : status === "APPROVAL_PENDING" ? "require_approval" : "allow"),
          },
        },
        ...(options.createdAt ? { createdAt: options.createdAt } : {}),
      },
    });
  }

  const effectOf = (body: { calls: Array<{ id: string; now: Effect }> }, id: string) =>
    body.calls.find((call) => call.id === id)?.now;

  const ids: Record<string, string> = {};
  let spareId: string;

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    ({ seedGridDefaults } = await import("../../policies/gridCells"));
    ({ findConnectorAction } = await import("../../pipeline/executeAction"));
    a = await seedTenant(prisma, "preview-a");
    b = await seedTenant(prisma, "preview-b");
    spareId = a.spareAgentId;
    for (const tenant of [a, b]) {
      await prisma.tenant.update({ where: { id: tenant.tenantId }, data: { verifiedDomains: ["acme.com"] } });
      await prisma.$transaction((tx) => seedGridDefaults(tx, tenant.tenantId));
    }
    // seedTenant gives the first agent a hand-written Allow policy; the grid decides in these tests
    // (one test turns it back on).
    await prisma.policy.updateMany({
      where: { tenantId: a.tenantId, policyIdentifier: a.policyIdentifier },
      data: { isEnabled: false },
    });
    // Forwarding is allowed to everyone today.
    expect((await save(a, "*", { effect: "ALLOW" })).status).toBe(200);
    expect((await save(b, "*", { effect: "ALLOW" })).status).toBe(200);

    const old = (minutes: number) => new Date(Date.now() - minutes * 60_000);
    ids.externalA = (await seedCall(a, a.agentId, { to: ["pay@evil-payments.com"], createdAt: old(5) })).id;
    ids.internalA = (await seedCall(a, a.agentId, { to: ["dan@acme.com"], createdAt: old(4) })).id;
    ids.externalSpare = (await seedCall(a, spareId, { to: ["pay@evil-payments.com"], createdAt: old(3) })).id;
    // Asked then (and approved), so the stored decision is "ask" whatever the status became.
    ids.askedInternal = (
      await seedCall(a, spareId, {
        to: ["dan@acme.com"],
        status: "SUCCEEDED",
        decided: "require_approval",
        createdAt: old(2),
      })
    ).id;
    // From before snapshots existed.
    ids.old = (await seedCall(a, a.agentId, { to: ["dan@acme.com"], snapshot: false, createdAt: old(1) })).id;
    // Another action: never part of a forward preview.
    ids.otherAction = (await seedCall(a, a.agentId, { to: ["dan@acme.com"], actionId: "gmail.create_draft" })).id;
    // Tenant B's own forward, with an external recipient.
    ids.externalB = (await seedCall(b, b.agentId, { to: ["pay@evil-payments.com"] })).id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  describe("a stricter candidate", () => {
    it("an external-recipient forward that was allowed now asks", async () => {
      const response = await preview(a, "*", { effect: "ALLOW", conditions: [external] });

      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { body } = response;
      expect(body).toMatchObject({ action_id: "gmail.forward", agent_key: "*", window: 50 });
      expect(effectOf(body, ids.externalA)).toBe("ASK");
      expect(effectOf(body, ids.externalSpare)).toBe("ASK");
      expect(effectOf(body, ids.internalA)).toBe("ALLOW");
      expect(body.calls.find((c: { id: string }) => c.id === ids.externalA)).toMatchObject({
        then: "ALLOW",
        now: "ASK",
        changed: true,
        agent: { id: a.agentId },
      });
      // Two external forwards go from allowed to asked; the one that was asked (and approved) then is
      // allowed under this candidate, since only external recipients ask.
      expect(body.counts.changes).toEqual([
        { from: "ALLOW", to: "ASK", count: 2 },
        { from: "ASK", to: "ALLOW", count: 1 },
      ]);
      expect(body.counts).toMatchObject({ changed: 3, unchanged: 1 });
    });

    it("leaves a call that was already asked alone, even if it ran after approval", async () => {
      const { body } = await preview(a, "*", { effect: "ASK" });
      // The approved call (status SUCCEEDED) was decided "ask" then; under ASK it is not a change.
      expect(body.calls.find((c: { id: string }) => c.id === ids.askedInternal)).toMatchObject({
        then: "ASK",
        now: "ASK",
        changed: false,
      });
    });
  });

  describe("a looser candidate", () => {
    it("a call that asked is now allowed", async () => {
      const waiting = await seedCall(a, a.agentId, {
        to: ["dan@acme.com"],
        status: "APPROVAL_PENDING",
        createdAt: new Date(),
      });
      try {
        const { body } = await preview(a, "*", { effect: "ALLOW" });
        expect(body.calls.find((c: { id: string }) => c.id === waiting.id)).toMatchObject({
          then: "ASK",
          now: "ALLOW",
          changed: true,
        });
        expect(body.counts.changes).toContainEqual({ from: "ASK", to: "ALLOW", count: 2 });
      } finally {
        await prisma.toolCall.delete({ where: { id: waiting.id } });
      }
    });

    it("a blocked call that is now allowed counts as BLOCK -> ALLOW", async () => {
      const blocked = await seedCall(a, a.agentId, { to: ["dan@acme.com"], status: "DENIED", createdAt: new Date() });
      try {
        const { body } = await preview(a, a.agentId, { effect: "ALLOW" });
        expect(body.calls.find((c: { id: string }) => c.id === blocked.id)).toMatchObject({
          then: "BLOCK",
          now: "ALLOW",
        });
        expect(body.counts.changes).toContainEqual({ from: "BLOCK", to: "ALLOW", count: 1 });
      } finally {
        await prisma.toolCall.delete({ where: { id: blocked.id } });
      }
    });
  });

  describe("the all-agents row and an agent's row", () => {
    it("an agent's cell previews only that agent's calls", async () => {
      const { body } = await preview(a, a.agentId, { effect: "BLOCK" });

      expect(body.calls.map((c: { id: string }) => c.id).sort()).toEqual([ids.externalA, ids.internalA].sort());
      expect(body.calls.every((c: { now: Effect }) => c.now === "BLOCK")).toBe(true);
      expect(body.calls.every((c: { agent: { id: string } }) => c.agent.id === a.agentId)).toBe(true);
    });

    it("the all-agents row previews every agent's calls", async () => {
      const { body } = await preview(a, "*", { effect: "BLOCK" });

      const agents = new Set(body.calls.map((c: { agent: { id: string } }) => c.agent.id));
      expect(agents).toEqual(new Set([a.agentId, spareId]));
      expect(body.calls).toHaveLength(4);
    });

    it("a candidate for one agent does not change another agent's result", async () => {
      const before = await preview(a, "*", { effect: "ASK" });
      expect(effectOf(before.body, ids.externalSpare)).toBe("ASK");
      expect(effectOf(before.body, ids.externalA)).toBe("ASK");

      // The first agent gets its own Block; the all-agents candidate then cannot reach its calls,
      // and the spare agent (no cell of its own) still follows the candidate.
      expect((await save(a, a.agentId, { effect: "BLOCK" })).status).toBe(200);
      try {
        const after = await preview(a, "*", { effect: "ASK" });
        expect(effectOf(after.body, ids.externalA)).toBe("BLOCK");
        expect(effectOf(after.body, ids.internalA)).toBe("BLOCK");
        expect(effectOf(after.body, ids.externalSpare)).toBe("ASK");

        // And previewing the spare agent's own cell never moves the first agent's calls.
        const spare = await preview(a, spareId, { effect: "ALLOW" });
        expect(spare.body.calls.every((c: { agent: { id: string } }) => c.agent.id === spareId)).toBe(true);
      } finally {
        await request(app).delete(`/v1/dashboard/rules/${a.agentId}/gmail.forward`).set(as(a.tokens.admin));
      }
    });

    it("a hand-written policy that decides an agent still decides it in the preview", async () => {
      await prisma.policy.updateMany({
        where: { tenantId: a.tenantId, policyIdentifier: a.policyIdentifier },
        data: { isEnabled: true },
      });
      try {
        const { body } = await preview(a, "*", { effect: "BLOCK" });
        // The first agent's own policy (Allow, for every tool) is more specific than the grid's "*" cell.
        expect(effectOf(body, ids.externalA)).toBe("ALLOW");
        expect(effectOf(body, ids.externalSpare)).toBe("BLOCK");
      } finally {
        await prisma.policy.updateMany({
          where: { tenantId: a.tenantId, policyIdentifier: a.policyIdentifier },
          data: { isEnabled: false },
        });
      }
    });

    it("the all-agents candidate's conditions still apply to an agent with its own cell", async () => {
      expect((await save(a, a.agentId, { effect: "ALLOW" })).status).toBe(200);
      try {
        const { body } = await preview(a, "*", { effect: "ALLOW", conditions: [external] });
        // The engine combines matched conditions across policies: the agent's own Allow does not hide them.
        expect(effectOf(body, ids.externalA)).toBe("ASK");
        expect(effectOf(body, ids.internalA)).toBe("ALLOW");
      } finally {
        await request(app).delete(`/v1/dashboard/rules/${a.agentId}/gmail.forward`).set(as(a.tokens.admin));
      }
    });
  });

  describe("calls without a stored copy", () => {
    it("are skipped and counted, not evaluated", async () => {
      const { body } = await preview(a, "*", { effect: "ALLOW" });

      expect(body.evaluated).toBe(4);
      // The one seeded above, and the pending forward seedTenant creates (it has no stored copy either).
      expect(body.skipped_without_snapshot).toBe(2);
      expect(body.calls.map((c: { id: string }) => c.id)).not.toContain(ids.old);
      expect(body.limits.join(" ")).toMatch(/shortened/);
      expect(body.limits.join(" ")).toMatch(/skipped/);
    });

    it("looks at the 50 most recent calls with a stored copy", async () => {
      const t = await seedTenant(prisma, "preview-window");
      try {
        await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
        const base = Date.now() - 3_600_000;
        for (let i = 0; i < 55; i++) {
          await seedCall(t, t.agentId, { to: ["dan@acme.com"], createdAt: new Date(base + i * 1000) });
        }
        const { body } = await preview(t, "*", { effect: "ASK" });
        expect(body.evaluated).toBe(50);
        expect(body.calls).toHaveLength(50);
        // Newest first.
        expect(new Date(body.calls[0].at).getTime()).toBeGreaterThan(new Date(body.calls[49].at).getTime());
      } finally {
        await cleanupTenants(prisma, [t.tenantId]);
      }
    });
  });

  describe("validation is the save route's", () => {
    it("refuses a condition the save route refuses, with the same status and code", async () => {
      const bad = { effect: "ASK", conditions: [{ ...external, field: "derived.attachment_count", value: 0 }] };
      const saved = await save(a, "*", bad);
      const previewed = await preview(a, "*", bad);

      expect(saved.status).toBe(400);
      expect(previewed.status).toBe(400);
      expect(previewed.body.error.code).toBe(saved.body.error.code);
      expect(previewed.body.error.code).toBe("invalid_condition");
    });

    it("refuses unknown fields, a missing effect and an unknown action", async () => {
      expect((await preview(a, "*", { effect: "ALLOW", surprise: true })).status).toBe(400);
      expect((await preview(a, "*", {})).status).toBe(400);
      expect((await preview(a, "*", { effect: "MAYBE" })).status).toBe(400);
      const unknown = await preview(a, "*", { effect: "ALLOW" }, "gmail.nope");
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe("unknown_action");
    });

    it("answers 404 for an agent that is not in the tenant", async () => {
      const response = await preview(a, randomUUID(), { effect: "ALLOW" });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("agent_not_found");
    });

    it("answers 409 for a cell written as JSON, as saving it does", async () => {
      const t = await seedTenant(prisma, "preview-custom");
      try {
        await writeHandWrittenPolicy(prisma, t.tenantId, {
          ...policyDocument(t.tenantId, `grid:${t.agentId}:gmail.forward`, t.agentId),
          scope: { tenant_id: t.tenantId, agent_id: t.agentId, tool_id: "gmail.forward" },
        });
        const response = await preview(t, t.agentId, { effect: "ALLOW" });
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe("custom_policy");
      } finally {
        await cleanupTenants(prisma, [t.tenantId]);
      }
    });
  });

  describe("tenant isolation", () => {
    it("never includes another tenant's calls", async () => {
      const mine = await preview(a, "*", { effect: "ALLOW" });
      const theirs = await preview(b, "*", { effect: "ALLOW" });

      expect(mine.body.calls.map((c: { id: string }) => c.id)).not.toContain(ids.externalB);
      expect(JSON.stringify(mine.body)).not.toContain(b.agentId);
      expect(theirs.body.calls.map((c: { id: string }) => c.id)).toEqual([ids.externalB]);
      expect(JSON.stringify(theirs.body)).not.toContain(a.agentId);
    });

    it("is a 404 to use another tenant's agent", async () => {
      const response = await preview(b, a.agentId, { effect: "ALLOW" });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("agent_not_found");
    });

    it("evaluates against the caller's policies only", async () => {
      // Tenant B blocks forwarding for everyone; that must not show in tenant A's preview.
      expect((await save(b, "*", { effect: "BLOCK" })).status).toBe(200);
      const { body } = await preview(a, "*", { effect: "ALLOW" });
      expect(body.calls.every((c: { now: Effect }) => c.now === "ALLOW")).toBe(true);
    });
  });

  describe("what a preview does and shows", () => {
    it("writes nothing: no policy, no cell, no decision-log entry", async () => {
      const snapshot = async () => ({
        policies: await prisma.policy.findMany({
          where: { tenantId: a.tenantId },
          orderBy: [{ policyIdentifier: "asc" }, { version: "asc" }],
          select: { policyIdentifier: true, version: true, isEnabled: true },
        }),
        cells: await prisma.ruleGridCell.findMany({ where: { tenantId: a.tenantId }, orderBy: { id: "asc" } }),
        log: await prisma.$queryRaw<
          Array<{ n: bigint }>
        >`SELECT count(*) AS n FROM "DecisionLog" WHERE "tenantId" = ${a.tenantId}`,
        audit: await prisma.auditLog.count({ where: { tenantId: a.tenantId } }),
      });
      const before = await snapshot();

      await preview(a, "*", { effect: "BLOCK", conditions: [external] });
      await preview(a, a.agentId, { effect: "ASK" });

      expect(await snapshot()).toEqual(before);
    });

    it("lets a VIEWER (the role that reads the grid) preview", async () => {
      expect((await preview(a, "*", { effect: "ALLOW" })).status).toBe(200);
    });

    it("summarizes a call by recipient domains, never addresses or message text", async () => {
      const secret = await seedCall(a, a.agentId, {
        to: ["ceo.private@evil-payments.com"],
        body: "SECRET-BODY-TEXT wire the money",
        createdAt: new Date(),
      });
      try {
        const { body, text } = await preview(a, "*", { effect: "ALLOW" });
        const call = body.calls.find((c: { id: string }) => c.id === secret.id);
        expect(call.summary).toBe("Forward to 1 recipient at evil-payments.com · outside your organization");
        expect(text).not.toContain("SECRET-BODY-TEXT");
        expect(text).not.toContain("ceo.private");
      } finally {
        await prisma.toolCall.delete({ where: { id: secret.id } });
      }
    });
  });
});
