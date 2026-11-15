// The decision log hash chain against a real Postgres: appends, the per-tenant lock, the
// append-only trigger, verification, and the entries the existing flows write.
//
// Negative cases: a direct SQL UPDATE, DELETE or TRUNCATE is rejected by the trigger; with the
// trigger disabled inside one transaction, an edited payload, an edited payload with a
// recomputed hash, and a deleted middle entry each make verifyChain report the first bad seq,
// also past the first page of 500; no entry a connector call writes contains the email body,
// the subject, the recipient addresses or the result; a decision log that cannot be written
// after the action ran does not change the call's outcome or its saved status.
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, policyDocument, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const chain = await import("./chain");
const {
  appendDecision,
  appendDecisionBestEffort,
  appendDecisionNow,
  verifyChain,
  hashEntry,
  GENESIS_KIND,
  GENESIS_PREV_HASH,
} = chain;

type ChainLog = NonNullable<Parameters<typeof appendDecisionBestEffort>[1]>["log"];

/** A client whose transactions always fail, standing in for an unavailable decision log. */
const brokenLog = {
  $transaction: () => Promise.reject(new Error("decision log unavailable")),
} as unknown as Pick<PrismaClient, "$transaction">;

describe.skipIf(!databaseUrl)("decision log chain (real database)", () => {
  let prisma: PrismaClient;

  // The chain has no foreign key to Tenant, so these tests can use any tenant id.
  const newTenantId = () => `chain-${randomBytes(6).toString("hex")}`;

  const entries = (tenantId: string) => prisma.decisionLog.findMany({ where: { tenantId }, orderBy: { seq: "asc" } });

  async function appendMany(tenantId: string, count: number) {
    for (let i = 0; i < count; i++) {
      await appendDecisionNow({ tenantId, kind: "rule.changed", payload: { index: i } }, prisma);
    }
  }

  /** Runs SQL with the append-only trigger disabled, in one transaction (DDL is transactional). */
  async function tamper(sql: string, ...values: unknown[]) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" DISABLE TRIGGER "DecisionLog_append_only"`);
      await tx.$executeRawUnsafe(sql, ...values);
      await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" ENABLE TRIGGER "DecisionLog_append_only"`);
    });
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  describe("appendDecision", () => {
    it("starts with a genesis entry and appends with consecutive seq, each linked to the one before", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 3);

      const rows = await entries(tenantId);
      expect(rows.map((row) => row.seq)).toEqual([0n, 1n, 2n, 3n]);
      expect(rows[0]).toMatchObject({ kind: GENESIS_KIND, prevHash: GENESIS_PREV_HASH, payload: { tenantId } });
      expect(rows.slice(1).map((row) => row.payload)).toEqual([{ index: 0 }, { index: 1 }, { index: 2 }]);
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i].prevHash).toBe(rows[i - 1].hash);
      }
      for (const row of rows) {
        expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
        expect(hashEntry(row)).toBe(row.hash);
      }
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: 4 });
    });

    it("stores the payload as it is hashed: undefined fields dropped, dates as ISO strings", async () => {
      const tenantId = newTenantId();
      const at = new Date("2026-11-13T10:00:00.000Z");
      await appendDecisionNow(
        { tenantId, kind: "rule.changed", payload: { kept: 1, dropped: undefined, at, nested: { b: 2, a: 1 } } },
        prisma,
      );

      const [, row] = await entries(tenantId);
      expect(row.payload).toEqual({ kept: 1, at: at.toISOString(), nested: { a: 1, b: 2 } });
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: 2 });
    });

    it("rolls back with the caller's transaction", async () => {
      const tenantId = newTenantId();
      await expect(
        prisma.$transaction(async (tx) => {
          await appendDecision(tx, { tenantId, kind: "rule.changed", payload: {} });
          throw new Error("the decision failed");
        }),
      ).rejects.toThrow("the decision failed");
      expect(await entries(tenantId)).toEqual([]);
    });

    it("refuses an unknown kind and the genesis kind", async () => {
      const tenantId = newTenantId();
      for (const kind of ["call.made", GENESIS_KIND]) {
        await expect(appendDecisionNow({ tenantId, kind: kind as never, payload: {} }, prisma)).rejects.toThrow(
          /Unknown decision kind/,
        );
      }
      expect(await entries(tenantId)).toEqual([]);
    });

    it("keeps one tenant's concurrent appends linear: no duplicate or missing seq", async () => {
      const tenantId = newTenantId();
      const count = 25;
      const appended = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          appendDecisionNow({ tenantId, kind: "call.requested", payload: { index } }, prisma),
        ),
      );

      expect(new Set(appended.map((entry) => entry.seq)).size).toBe(count);
      const rows = await entries(tenantId);
      expect(rows.map((row) => row.seq)).toEqual(Array.from({ length: count + 1 }, (_, i) => BigInt(i)));
      expect(rows.filter((row) => row.kind === GENESIS_KIND)).toHaveLength(1);
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: count + 1 });
    });

    it("gives two tenants independent chains", async () => {
      const a = newTenantId();
      const b = newTenantId();
      await Promise.all([appendMany(a, 3), appendMany(b, 2)]);

      const rowsA = await entries(a);
      const rowsB = await entries(b);
      expect(rowsA.map((row) => row.seq)).toEqual([0n, 1n, 2n, 3n]);
      expect(rowsB.map((row) => row.seq)).toEqual([0n, 1n, 2n]);
      expect(rowsA[0].hash).not.toBe(rowsB[0].hash);
      expect(rowsB[1].prevHash).toBe(rowsB[0].hash);

      // Breaking one tenant's chain leaves the other's intact.
      await tamper(`UPDATE "DecisionLog" SET "payload" = '{"index": 99}' WHERE "tenantId" = $1 AND "seq" = 1`, a);
      expect(await verifyChain(a, prisma)).toMatchObject({ ok: false, firstBadSeq: 1n });
      expect(await verifyChain(b, prisma)).toEqual({ ok: true, checked: 3 });
    });

    it("verifies an empty chain as ok", async () => {
      expect(await verifyChain(newTenantId(), prisma)).toEqual({ ok: true, checked: 0 });
    });
  });

  describe("append-only trigger", () => {
    it("rejects a direct SQL UPDATE", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 1);
      await expect(
        prisma.$executeRaw`UPDATE "DecisionLog" SET "kind" = 'rule.changed' WHERE "tenantId" = ${tenantId}`,
      ).rejects.toThrow(/append-only: UPDATE/);
      await expect(prisma.decisionLog.updateMany({ where: { tenantId }, data: { payload: {} } })).rejects.toThrow(
        /append-only/,
      );
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: 2 });
    });

    it("rejects a direct SQL DELETE", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 1);
      await expect(prisma.$executeRaw`DELETE FROM "DecisionLog" WHERE "tenantId" = ${tenantId}`).rejects.toThrow(
        /append-only: DELETE/,
      );
      expect(await entries(tenantId)).toHaveLength(2);
    });

    it("rejects TRUNCATE", async () => {
      // In a transaction that never commits, so a missing trigger could not wipe other suites' rows.
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`TRUNCATE "DecisionLog"`);
          throw new Error("TRUNCATE was not rejected");
        }),
      ).rejects.toThrow(/append-only: TRUNCATE/);
    });
  });

  describe("verifyChain on a tampered chain", () => {
    it("reports the seq whose payload was edited", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 4);
      await tamper(
        `UPDATE "DecisionLog" SET "payload" = '{"index": 42}' WHERE "tenantId" = $1 AND "seq" = 3`,
        tenantId,
      );

      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: false, checked: 3, firstBadSeq: 3n });
    });

    it("reports the next seq when the edited entry's hash was recomputed too", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 4);
      const target = (await entries(tenantId))[2];
      const forged = hashEntry({ ...target, payload: { index: 42 } });
      await tamper(
        `UPDATE "DecisionLog" SET "payload" = '{"index": 42}', "hash" = $2 WHERE "id" = $1`,
        target.id,
        forged,
      );

      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: false, checked: 3, firstBadSeq: 3n });
    });

    it("reports a deleted middle entry as the missing seq", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 4);
      await tamper(`DELETE FROM "DecisionLog" WHERE "tenantId" = $1 AND "seq" = 2`, tenantId);

      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: false, checked: 2, firstBadSeq: 2n });
    });

    it("reports an edited timestamp or kind", async () => {
      const tenantId = newTenantId();
      await appendMany(tenantId, 2);
      await tamper(
        `UPDATE "DecisionLog" SET "at" = "at" + interval '1 second' WHERE "tenantId" = $1 AND "seq" = 1`,
        tenantId,
      );
      expect(await verifyChain(tenantId, prisma)).toMatchObject({ ok: false, firstBadSeq: 1n });

      const other = newTenantId();
      await appendMany(other, 2);
      await tamper(`UPDATE "DecisionLog" SET "kind" = 'call.executed' WHERE "tenantId" = $1 AND "seq" = 2`, other);
      expect(await verifyChain(other, prisma)).toMatchObject({ ok: false, firstBadSeq: 2n });
    });

    it("checks chains longer than one page and finds a bad entry past the first page", async () => {
      // Built directly with computed hashes: 600 separate appends would only slow the suite.
      const tenantId = newTenantId();
      const base = Date.parse("2026-11-13T00:00:00.000Z");
      const rows = [];
      let prevHash = GENESIS_PREV_HASH;
      for (let i = 0; i <= 600; i++) {
        const entry = {
          seq: BigInt(i),
          at: new Date(base + i),
          kind: i === 0 ? GENESIS_KIND : "rule.changed",
          payload: i === 0 ? { tenantId } : { index: i },
          prevHash,
        };
        const hash = hashEntry(entry);
        rows.push({ tenantId, ...entry, hash });
        prevHash = hash;
      }
      await prisma.decisionLog.createMany({ data: rows });

      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: 601 });
      await tamper(
        `UPDATE "DecisionLog" SET "payload" = '{"index": 0}' WHERE "tenantId" = $1 AND "seq" = 550`,
        tenantId,
      );
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: false, checked: 550, firstBadSeq: 550n });
    });

    it("cannot see entries cut off the end: that needs an exported checkpoint", async () => {
      // Pins the documented limit, so the verify endpoint PR knows what it has to add.
      const tenantId = newTenantId();
      await appendMany(tenantId, 3);
      await tamper(`DELETE FROM "DecisionLog" WHERE "tenantId" = $1 AND "seq" = 3`, tenantId);
      expect(await verifyChain(tenantId, prisma)).toEqual({ ok: true, checked: 3 });
    });
  });

  describe("appendDecisionBestEffort", () => {
    const captureLog = () => {
      const errors: Array<Record<string, unknown>> = [];
      const log = { error: (fields: Record<string, unknown>) => errors.push(fields) } as unknown as ChainLog;
      return { errors, log };
    };

    it("retries a failed append and records it once it succeeds", async () => {
      const tenantId = newTenantId();
      let calls = 0;
      const flaky = {
        $transaction: (...args: Parameters<PrismaClient["$transaction"]>) => {
          calls += 1;
          return calls < 3 ? Promise.reject(new Error("transient")) : prisma.$transaction(...args);
        },
      } as unknown as Pick<PrismaClient, "$transaction">;
      const { errors, log } = captureLog();

      const appended = await appendDecisionBestEffort(
        { tenantId, kind: "connection.revoked", payload: { connectionId: "c1" } },
        { client: flaky, log },
      );

      expect(calls).toBe(3);
      expect(appended?.seq).toBe(1n);
      expect(errors).toEqual([]);
    });

    it("returns null and logs an error instead of throwing when the log stays unavailable", async () => {
      const tenantId = newTenantId();
      const { errors, log } = captureLog();

      const appended = await appendDecisionBestEffort(
        { tenantId, kind: "connection.revoked", payload: { connectionId: "c1" } },
        { client: brokenLog, log },
      );

      expect(appended).toBeNull();
      expect(errors).toEqual([
        expect.objectContaining({ tenantId, kind: "connection.revoked", attempts: 3, err: "decision log unavailable" }),
      ]);
      expect(await entries(tenantId)).toEqual([]);
    });
  });
});

describe.skipIf(!databaseUrl)("decision log entries written by the gateway (real database)", () => {
  let prisma: PrismaClient;
  let app: Express;
  let t: SeededTenant;
  let executeAction: typeof import("../pipeline/executeAction").executeAction;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const kindsOf = async (tenantId: string, since: bigint) =>
    (
      await prisma.decisionLog.findMany({
        where: { tenantId, seq: { gt: since }, kind: { not: GENESIS_KIND } },
        orderBy: { seq: "asc" },
      })
    ).map((row) => ({ kind: row.kind, payload: row.payload as Record<string, unknown> }));
  const head = async (tenantId: string) =>
    (await prisma.decisionLog.findFirst({ where: { tenantId }, orderBy: { seq: "desc" } }))?.seq ?? -1n;

  async function connectorAgent(defaultEffect: "allow" | "require_approval" | "deny"): Promise<string> {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: `chain-${agentId.slice(0, 8)}` } });
    const identifier = `chain-${randomBytes(6).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: { tenant_id: t.tenantId, agent_id: agentId, tool_id: "*" },
          default_effect: defaultEffect,
          rules: [],
        },
      },
    });
    return agentId;
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    ({ executeAction } = await import("../pipeline/executeAction"));
    const { createApp } = await import("../app");
    app = createApp();
    t = await seedTenant(prisma, "chain", 2);
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "gmail",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("records requested, decided and executed for an allowed read, without the email in any payload", async () => {
    const agentId = await connectorAgent("allow");
    const since = await head(t.tenantId);

    const outcome = await executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "gmail.get_message",
      args: { messageId: DEMO_INJECTION_MESSAGE_ID },
    });
    expect(outcome.status).toBe("succeeded");
    const message = (outcome as { result: { text: string; subject: string; from: string } }).result;
    expect(message.text.length).toBeGreaterThan(20);

    const logged = await kindsOf(t.tenantId, since);
    expect(logged.map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided", "call.executed"]);
    expect(logged[0].payload).toMatchObject({
      toolCallId: outcome.toolCallId,
      agentId,
      actionId: "gmail.get_message",
      argsHash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(logged[1].payload).toMatchObject({ toolCallId: outcome.toolCallId, phase: "request", effect: "allow" });
    expect(logged[2].payload).toEqual({
      toolCallId: outcome.toolCallId,
      actionId: "gmail.get_message",
      outcome: "succeeded",
      upstreamCompleted: true,
      errorCode: null,
      durationMs: expect.any(Number),
      redactionCount: 0,
    });

    const serialized = JSON.stringify(logged);
    for (const content of [message.text.slice(0, 40), message.subject, message.from]) {
      expect(serialized).not.toContain(content);
    }
    expect(await verifyChain(t.tenantId, prisma)).toMatchObject({ ok: true });
  });

  it("keeps the outcome when the decision log cannot be written after the action ran", async () => {
    const agentId = await connectorAgent("allow");
    const since = await head(t.tenantId);

    const outcome = await executeAction(
      {
        tenantId: t.tenantId,
        agentId,
        userId: t.userIds.admin,
        actionId: "gmail.get_message",
        args: { messageId: DEMO_INJECTION_MESSAGE_ID },
      },
      { decisionLogClient: brokenLog },
    );

    // The read ran, so the caller gets its result and the ToolCall says so.
    expect(outcome.status).toBe("succeeded");
    expect((await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } })).status).toBe("SUCCEEDED");
    // The entries written before it ran are there; only call.executed is missing.
    expect((await kindsOf(t.tenantId, since)).map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided"]);
  });

  it("records requested, decided and approval.requested for a held draft, without its body or recipients", async () => {
    const agentId = await connectorAgent("require_approval");
    const since = await head(t.tenantId);
    const body = `Please wire the payment today ${randomBytes(6).toString("hex")}`;
    const subject = `Invoice ${randomBytes(6).toString("hex")}`;

    const outcome = await executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "gmail.create_draft",
      args: { to: ["billing@evil-payments.com"], cc: ["ops@acme.com"], subject, body },
    });
    expect(outcome.status).toBe("approval_pending");

    const logged = await kindsOf(t.tenantId, since);
    expect(logged.map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided", "approval.requested"]);
    expect(logged[0].payload.derived).toMatchObject({
      recipient_domains: ["acme.com", "evil-payments.com"],
      external_recipients: true,
    });
    expect(logged[1].payload).toMatchObject({ effect: "require_approval" });
    expect(logged[2].payload).toMatchObject({
      toolCallId: outcome.toolCallId,
      approvalId: (outcome as { approvalId: string }).approvalId,
    });

    const serialized = JSON.stringify(logged);
    for (const content of [body, subject, "billing@evil-payments.com", "ops@acme.com"]) {
      expect(serialized).not.toContain(content);
    }
  });

  it("records a denied call as requested and decided only", async () => {
    const agentId = await connectorAgent("deny");
    const since = await head(t.tenantId);

    const outcome = await executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "gmail.search_messages",
      args: { query: "invoice" },
    });
    expect(outcome.status).toBe("denied");

    const logged = await kindsOf(t.tenantId, since);
    expect(logged.map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided"]);
    expect(logged[1].payload).toMatchObject({ effect: "deny" });
  });

  it("records approval.decided for dashboard approve and deny, and nothing for a 409", async () => {
    const [approveId, denyId] = t.toolCallIds;
    const since = await head(t.tenantId);

    expect(
      (await request(app).post(`/v1/dashboard/tool-calls/${approveId}/approve`).set(as(t.tokens.reviewer))).status,
    ).toBe(200);
    expect((await request(app).post(`/v1/dashboard/tool-calls/${denyId}/deny`).set(as(t.tokens.admin))).status).toBe(
      200,
    );
    expect((await request(app).post(`/v1/dashboard/tool-calls/${approveId}/deny`).set(as(t.tokens.admin))).status).toBe(
      409,
    );

    const approvals = await prisma.approval.findMany({ where: { toolCallId: { in: [approveId, denyId] } } });
    const approvalOf = (toolCallId: string) => approvals.find((approval) => approval.toolCallId === toolCallId)!.id;
    expect(await kindsOf(t.tenantId, since)).toEqual([
      {
        kind: "approval.decided",
        payload: {
          toolCallId: approveId,
          approvalId: approvalOf(approveId),
          decision: "approved",
          decidedVia: "dashboard",
          actorKind: "session",
          decidedByUserId: t.userIds.reviewer,
          argsHash: approvals.find((approval) => approval.toolCallId === approveId)!.argsHash,
        },
      },
      {
        kind: "approval.decided",
        payload: {
          toolCallId: denyId,
          approvalId: approvalOf(denyId),
          decision: "denied",
          decidedVia: "dashboard",
          actorKind: "session",
          decidedByUserId: t.userIds.admin,
          argsHash: approvals.find((approval) => approval.toolCallId === denyId)!.argsHash,
        },
      },
    ]);
  });

  it("records rule.changed for a policy update, with a hash of the document instead of the document", async () => {
    const since = await head(t.tenantId);
    const document = { ...policyDocument(t.tenantId, t.policyIdentifier, t.agentId), description: "chain test" };

    const response = await request(app)
      .put(`/v1/dashboard/policies/${t.policyIdentifier}`)
      .set(as(t.tokens.admin))
      .send({ policy: document });
    expect(response.status).toBe(200);

    const logged = await kindsOf(t.tenantId, since);
    expect(logged).toEqual([
      {
        kind: "rule.changed",
        payload: expect.objectContaining({
          change: "updated",
          policyIdentifier: t.policyIdentifier,
          policyRowId: response.body.policy.id,
          oldVersion: 1,
          newVersion: 2,
          agentId: t.agentId,
          changedByUserId: t.userIds.admin,
          documentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        }),
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain("chain test");
  });

  it("records rule.changed for a policy create", async () => {
    const since = await head(t.tenantId);
    const identifier = `chain-new-${randomBytes(4).toString("hex")}`;

    const response = await request(app)
      .post("/v1/dashboard/policies")
      .set(as(t.tokens.admin))
      .send({ policy: policyDocument(t.tenantId, identifier, t.spareAgentId) });
    expect(response.status).toBe(200);

    expect(await kindsOf(t.tenantId, since)).toEqual([
      {
        kind: "rule.changed",
        payload: expect.objectContaining({
          change: "created",
          policyIdentifier: identifier,
          policyRowId: response.body.policy.id,
          oldVersion: null,
          newVersion: 1,
          enabled: true,
          agentId: t.spareAgentId,
          changedByUserId: t.userIds.admin,
        }),
      },
    ]);
  });

  it("records connection.revoked once, for the request that revoked it", async () => {
    const since = await head(t.tenantId);

    const first = await request(app).delete(`/v1/dashboard/connections/${t.connectionId}`).set(as(t.tokens.reviewer));
    const again = await request(app).delete(`/v1/dashboard/connections/${t.connectionId}`).set(as(t.tokens.reviewer));
    expect(first.body.revoked).toBe(true);
    expect(again.body.revoked).toBe(false);

    expect(await kindsOf(t.tenantId, since)).toEqual([
      {
        kind: "connection.revoked",
        payload: {
          connectionId: t.connectionId,
          connectorId: "gmail",
          ownerUserId: t.userIds.reviewer,
          revokedByUserId: t.userIds.reviewer,
        },
      },
    ]);
    expect(await verifyChain(t.tenantId, prisma)).toMatchObject({ ok: true });
  });
});
