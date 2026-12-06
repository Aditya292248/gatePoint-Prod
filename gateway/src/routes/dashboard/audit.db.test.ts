// GET /v1/dashboard/audit and /audit/verify against a real Postgres, with entries written by the
// real flows: a grid rule saved through PUT /v1/dashboard/rules, an Ask forward from executeAction
// (CONNECTOR_MODE=fake) denied through POST /v1/dashboard/tool-calls/:callId/deny, and an allowed
// read by a second agent.
//
// Negative cases: tenant B reads nothing of tenant A's log, even with A's tool call, approval and
// agent ids as filters, and B's verify covers only B's chain (it stays ok while A's is broken);
// an unknown kind or a malformed cursor answers 400; the forward note and the email body never
// reach the response; an entry edited with direct SQL (the append-only trigger disabled inside one
// transaction, as chain.db.test.ts does) makes verify answer ok: false with that entry's seq.
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, DEMO_INVOICE_MESSAGE_IDS, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../../app");
const { createLogger } = await import("../../lib/logger");
const { executeAction } = await import("../../pipeline/executeAction");
const { appendDecisionNow } = await import("../../audit/chain");

interface Entry {
  seq: string;
  kind: string;
  hash: string;
  prevHash: string;
  payload: Record<string, unknown>;
  toolCallId: string | null;
  approvalId: string | null;
  agent: { id: string; name: string | null } | null;
  line: string;
  tone: string;
}

describe.skipIf(!databaseUrl)("dashboard audit log (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  const claudeId = randomUUID();
  const readerId = randomUUID();
  const secretNote = `Wire it today ${randomBytes(6).toString("hex")}`;
  let forwardCallId: string;
  let approvalId: string;
  let readCallId: string;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const list = (token: string, query: Record<string, string> = {}) =>
    request(app).get("/v1/dashboard/audit").query(query).set(as(token));
  const entriesOf = (body: { entries: Entry[] }) => body.entries;

  /** Every entry of tenant A, paging with `limit`. */
  async function allPages(limit: number, query: Record<string, string> = {}) {
    const pages: Entry[][] = [];
    let cursor: string | undefined;
    for (;;) {
      const response = await list(a.tokens.viewer, { ...query, limit: String(limit), ...(cursor ? { cursor } : {}) });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      pages.push(entriesOf(response.body));
      if (!response.body.nextCursor) return pages;
      cursor = response.body.nextCursor;
    }
  }

  beforeAll(async () => {
    ({ prisma } = await import("../../prisma"));
    a = await seedTenant(prisma, "audit-a");
    b = await seedTenant(prisma, "audit-b");
    await prisma.tenant.update({ where: { id: a.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    await prisma.portalUser.update({ where: { id: a.userIds.admin }, data: { displayName: "Priya" } });
    await prisma.portalUser.update({ where: { id: a.userIds.reviewer }, data: { displayName: "Aditya" } });
    await prisma.agent.create({ data: { id: claudeId, tenantId: a.tenantId, name: "Claude" } });
    await prisma.agent.create({ data: { id: readerId, tenantId: a.tenantId, name: "Reader" } });
    await prisma.connection.create({
      data: {
        tenantId: a.tenantId,
        userId: a.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });

    // Claude may forward, but must ask before sending outside acme.com (appends rule.changed).
    await request(app)
      .put(`/v1/dashboard/rules/${claudeId}/gmail.forward`)
      .set(as(a.tokens.admin))
      .send({
        effect: "ALLOW",
        conditions: [{ field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" }],
      })
      .expect(200);

    const forward = await executeAction({
      tenantId: a.tenantId,
      agentId: claudeId,
      userId: a.userIds.admin,
      actionId: "gmail.forward",
      args: { messageId: DEMO_INVOICE_MESSAGE_IDS[0], to: ["billing@evil-payments.com"], note: secretNote },
    });
    expect(forward.status).toBe("approval_pending");
    forwardCallId = forward.toolCallId;
    approvalId = (forward as { approvalId: string }).approvalId;
    await request(app)
      .post(`/v1/dashboard/tool-calls/${forwardCallId}/deny`)
      .set(as(a.tokens.reviewer))
      .send({})
      .expect(200);

    // Reader may read email.
    await request(app)
      .put(`/v1/dashboard/rules/${readerId}/gmail.get_message`)
      .set(as(a.tokens.admin))
      .send({ effect: "ALLOW" })
      .expect(200);
    const read = await executeAction({
      tenantId: a.tenantId,
      agentId: readerId,
      userId: a.userIds.admin,
      actionId: "gmail.get_message",
      args: { messageId: DEMO_INJECTION_MESSAGE_ID },
    });
    expect(read.status).toBe("succeeded");
    readCallId = read.toolCallId;

    // Tenant B's own chain: genesis plus two entries.
    for (let i = 0; i < 2; i++) {
      await appendDecisionNow({ tenantId: b.tenantId, kind: "rule.changed", payload: { change: "created", index: i } });
    }
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      const tenants = [a?.tenantId, b?.tenantId].filter(Boolean);
      await cleanupTenants(prisma, tenants);
      // The chain has no foreign key to Tenant and its trigger rejects DELETE: leave the rows, as
      // chain.db.test.ts does. They are keyed by these random tenant ids.
      await prisma.$disconnect();
    }
  });

  describe("GET /v1/dashboard/audit", () => {
    it("lists the tenant's entries newest first, with a plain-language line per kind", async () => {
      const response = await list(a.tokens.viewer);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const entries = entriesOf(response.body);
      const seqs = entries.map((entry) => BigInt(entry.seq));
      expect(seqs).toEqual([...seqs].sort((x, y) => (x > y ? -1 : x < y ? 1 : 0)));
      expect(entries.at(-1)).toMatchObject({ seq: "0", kind: "chain.genesis", line: "Decision log started" });
      expect(response.body.nextCursor).toBeNull();

      const forward = entries.filter((entry) => entry.toolCallId === forwardCallId).reverse();
      expect(forward.map((entry) => [entry.kind, entry.line, entry.tone])).toEqual([
        ["call.requested", "Claude · Priya asked to forward an email to billing@evil-payments.com", "neutral"],
        ["policy.decided", "Rule 'external recipients' matched → Ask", "ask"],
        ["approval.requested", "Held for approval", "ask"],
        ["approval.decided", "Denied by Aditya in the dashboard", "block"],
      ]);
      expect(forward[0]).toMatchObject({ agent: { id: claudeId, name: "Claude" }, approvalId: null });
      expect(forward[2]).toMatchObject({ approvalId, agent: { id: claudeId, name: "Claude" } });
      // Each entry links to the one before it.
      for (let i = 0; i < entries.length - 1; i++) {
        if (BigInt(entries[i].seq) === BigInt(entries[i + 1].seq) + 1n) {
          expect(entries[i].prevHash).toBe(entries[i + 1].hash);
        }
      }

      const read = entries.filter((entry) => entry.toolCallId === readCallId).reverse();
      expect(read.map((entry) => entry.line)).toEqual([
        "Reader · Priya asked to read an email",
        "Gmail read is set to Allow for Reader",
        expect.stringMatching(/^Gmail read ran in \d+ ms$/),
      ]);
      expect(entries.filter((entry) => entry.kind === "rule.changed").map((entry) => entry.line)).toEqual([
        "Priya created the Gmail read permission for Reader",
        "Priya created the Gmail forward permission for Claude",
      ]);

      // The note and the email are never in the response; the payloads hold no addresses either.
      const body = JSON.stringify(response.body);
      expect(body).not.toContain(secretNote);
      expect(body).not.toContain("Invoice INV");
      for (const entry of entries) expect(JSON.stringify(entry.payload)).not.toContain("billing@evil-payments.com");
    });

    it("pages by seq with nextCursor, without gaps or overlaps", async () => {
      const full = entriesOf((await list(a.tokens.viewer)).body);
      const pages = await allPages(3);
      expect(pages.length).toBe(Math.ceil(full.length / 3));
      expect(pages.flat().map((entry) => entry.seq)).toEqual(full.map((entry) => entry.seq));
    });

    it("filters by kind, tool call, approval and agent", async () => {
      const kinds = entriesOf((await list(a.tokens.viewer, { kind: "approval.decided,policy.decided" })).body);
      // The forward's decision and denial, and the read's decision.
      expect(kinds.map((entry) => entry.kind)).toEqual(["policy.decided", "approval.decided", "policy.decided"]);

      const repeated = await request(app)
        .get("/v1/dashboard/audit?kind=call.requested&kind=call.executed")
        .set(as(a.tokens.viewer));
      expect(entriesOf(repeated.body).map((entry) => entry.kind)).toEqual([
        "call.executed",
        "call.requested",
        "call.requested",
      ]);

      const byCall = entriesOf((await list(a.tokens.viewer, { tool_call_id: forwardCallId })).body);
      expect(byCall.map((entry) => entry.kind)).toEqual([
        "approval.decided",
        "approval.requested",
        "policy.decided",
        "call.requested",
      ]);

      // An approval id gives the whole story of its call.
      const byApproval = entriesOf((await list(a.tokens.viewer, { approval_id: approvalId })).body);
      expect(byApproval.map((entry) => entry.seq)).toEqual(byCall.map((entry) => entry.seq));

      // Claude's entries: its rule change and its call, not Reader's call.
      const byAgent = entriesOf((await list(a.tokens.viewer, { agent_id: claudeId })).body);
      expect(byAgent.map((entry) => entry.kind)).toEqual([...byCall.map((entry) => entry.kind), "rule.changed"]);
      expect(byAgent.some((entry) => entry.toolCallId === readCallId)).toBe(false);

      // Filters page too.
      expect((await allPages(1, { agent_id: claudeId })).flat().map((entry) => entry.seq)).toEqual(
        byAgent.map((entry) => entry.seq),
      );
    });

    it("rejects an unknown kind, a malformed cursor and unknown parameters with 400", async () => {
      for (const query of [
        { kind: "call.deleted" },
        { before: "-1" },
        { before: "abc" },
        { cursor: "abc" },
        { limit: "0" },
        { foo: "1" },
      ]) {
        const response = await list(a.tokens.viewer, query);
        expect(response.status, JSON.stringify(query)).toBe(400);
      }
    });

    it("requires a signed-in member", async () => {
      expect((await request(app).get("/v1/dashboard/audit")).status).toBe(401);
      expect((await request(app).get("/v1/dashboard/audit/verify")).status).toBe(401);
    });

    it("shows tenant B none of tenant A's entries, whatever ids it filters by", async () => {
      for (const query of [{}, { tool_call_id: forwardCallId }, { approval_id: approvalId }, { agent_id: claudeId }]) {
        const response = await list(b.tokens.viewer, query);
        expect(response.status).toBe(200);
        const body = JSON.stringify(response.body);
        for (const marker of [a.tenantId, forwardCallId, approvalId, claudeId, readCallId, "Claude", "Priya"]) {
          expect(body).not.toContain(marker);
        }
      }
      const own = entriesOf((await list(b.tokens.viewer)).body);
      expect(own.map((entry) => entry.seq)).toEqual(["2", "1", "0"]);
    });
  });

  describe("GET /v1/dashboard/audit/verify", () => {
    it("verifies the tenant's own chain for a VIEWER", async () => {
      const count = await prisma.decisionLog.count({ where: { tenantId: a.tenantId } });
      const response = await request(app).get("/v1/dashboard/audit/verify").set(as(a.tokens.viewer));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ ok: true, checked: count, verifiedAt: expect.any(String) });
      expect(Date.now() - Date.parse(response.body.verifiedAt)).toBeLessThan(60_000);

      const other = await request(app).get("/v1/dashboard/audit/verify").set(as(b.tokens.viewer));
      expect(other.body).toMatchObject({ ok: true, checked: 3 });
    });

    // Runs last: it leaves tenant A's chain broken.
    it("reports the first edited entry after a direct SQL edit, and tenant B's chain stays verified", async () => {
      const decided = await prisma.decisionLog.findFirstOrThrow({
        where: {
          tenantId: a.tenantId,
          kind: "policy.decided",
          payload: { path: ["toolCallId"], equals: forwardCallId },
        },
      });
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" DISABLE TRIGGER "DecisionLog_append_only"`);
        await tx.$executeRawUnsafe(
          `UPDATE "DecisionLog" SET "payload" = jsonb_set("payload", '{effect}', '"allow"') WHERE "id" = $1`,
          decided.id,
        );
        await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" ENABLE TRIGGER "DecisionLog_append_only"`);
      });

      const response = await request(app).get("/v1/dashboard/audit/verify").set(as(a.tokens.viewer));
      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        ok: false,
        checked: Number(decided.seq),
        firstBadSeq: decided.seq.toString(),
        verifiedAt: expect.any(String),
      });

      // The list still shows what is stored, so the page can point at the edited entry.
      const edited = entriesOf((await list(a.tokens.viewer, { tool_call_id: forwardCallId })).body).find(
        (entry) => entry.seq === decided.seq.toString(),
      );
      expect(edited).toMatchObject({
        payload: { effect: "allow" },
        line: "Rule 'external recipients' matched → Allow",
      });

      const other = await request(app).get("/v1/dashboard/audit/verify").set(as(b.tokens.viewer));
      expect(other.body).toMatchObject({ ok: true, checked: 3 });
    });
  });
});
