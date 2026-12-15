// GET /v1/dashboard/logs, /logs/filters and /logs/:logId against a real Postgres. Rows come from the
// real flows where it matters (an Ask forward from executeAction denied in the dashboard, an allowed
// read) and from direct inserts for the other statuses, with fixed times so paging is predictable.
//
// Negative cases: tenant B lists, filters and opens none of tenant A's rows, even with A's ids as
// filters or in the path, and A's cursor is refused for B and for other filters; a VIEWER gets the
// same rows as an ADMIN but no tool results (Activity shows a VIEWER none), and nobody gets raw
// args, result or meta; previews and the detail never hold a string past their bound, attachment
// content, or email text; a call whose result did not validate is failed, not allowed; the run filter
// (execution_id) returns only that run's calls of this tenant, though tenant B labels a call with the
// same run id, and a malformed run id is refused.
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, DEMO_INVOICE_MESSAGE_IDS, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { Express } from "express";
import { Prisma, type PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../../app");
const { createLogger } = await import("../../lib/logger");
const { executeAction } = await import("../../pipeline/executeAction");
const { LOGS_CONFIG } = await import("../../logs/config");

interface Entry {
  id: string;
  source: string;
  type: string;
  at: string;
  input: string | null;
  output: string | null;
  outputKind: string;
  actor: { kind: string; agent: { id: string; name: string } | null; person: { id: string; name: string } | null };
  action: { id: string; title: string } | null;
  connector: { id: string; name: string } | null;
  durationMs: number | null;
  status: string;
  executionId: string | null;
}

/** Every string in a JSON value, keys included. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([key, entry]) => [key, ...strings(entry)]);
  return [];
}

describe.skipIf(!databaseUrl)("dashboard logs (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  const claudeId = randomUUID();
  const readerId = randomUUID();
  const secretNote = `Wire it today ${randomBytes(6).toString("hex")}`;
  const attachment = `${randomBytes(9).toString("base64")}${"QUJD".repeat(20_000)}`;
  const hugeArg = `start-${"h".repeat(60_000)}-end`;
  const hugeResult = `res-${"r".repeat(120_000)}`;
  const ids: Record<string, string> = {};
  // A Code Mode script's run id. Client-chosen: tenant B labels one of its calls with it too.
  const RUN = `run-${randomBytes(4).toString("hex")}`;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const list = (token: string, query: Record<string, string> = {}) =>
    request(app).get("/v1/dashboard/logs").query(query).set(as(token));
  const open = (token: string, id: string) => request(app).get(`/v1/dashboard/logs/${id}`).set(as(token));

  /** Every row of tenant A for `query`, paging with `limit`. */
  async function allPages(limit: number, query: Record<string, string> = {}) {
    const pages: Entry[][] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 50; guard++) {
      const response = await list(a.tokens.reviewer, { ...query, limit: String(limit), ...(cursor ? { cursor } : {}) });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      pages.push(response.body.entries);
      if (!response.body.nextCursor) return pages;
      cursor = response.body.nextCursor;
    }
    throw new Error("paging did not end");
  }

  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

  async function insertCall(name: string, data: Partial<Prisma.ToolCallUncheckedCreateInput>, minutesAgo: number) {
    const call = await prisma.toolCall.create({
      data: {
        tenantId: a.tenantId,
        agentId: claudeId,
        userId: a.userIds.viewer,
        toolId: "gmail.forward",
        actionId: "gmail.forward",
        args: { messageId: `msg-${name}`, to: ["someone@acme.com"] },
        evaluatedPayload: {
          args: { messageId: `msg-${name}`, to: ["someone@acme.com"] },
          derived: { recipient_count: 1 },
        },
        meta: {
          decision: { effect: "allow", reason: null, policyIdentifier: null, policyVersion: null, ruleId: null },
        },
        status: "SUCCEEDED",
        createdAt: at(minutesAgo),
        ...data,
      },
    });
    ids[name] = call.id;
    return call;
  }

  beforeAll(async () => {
    ({ prisma } = await import("../../prisma"));
    a = await seedTenant(prisma, "logs-a");
    b = await seedTenant(prisma, "logs-b");
    ids.seededAsk = a.toolCallIds[0];
    await prisma.tenant.update({ where: { id: a.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    await prisma.portalUser.update({ where: { id: a.userIds.admin }, data: { displayName: "Priya" } });
    await prisma.portalUser.update({ where: { id: a.userIds.reviewer }, data: { displayName: "Aditya" } });
    await prisma.portalUser.update({ where: { id: a.userIds.viewer }, data: { displayName: "Vik" } });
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

    // An Ask forward, denied by Aditya: the decision log has its rule and the denial.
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
      executionId: RUN,
    });
    expect(forward.status).toBe("approval_pending");
    ids.denied = forward.toolCallId;
    await request(app)
      .post(`/v1/dashboard/tool-calls/${ids.denied}/deny`)
      .set(as(a.tokens.reviewer))
      .send({})
      .expect(200);

    // An allowed read.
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
    ids.allowed = read.toolCallId;

    // The other statuses, older than the two above, a few minutes apart.
    await insertCall(
      "blocked",
      {
        status: "DENIED",
        errorCode: "policy_denied",
        errorMessage: "Default policy effect (deny) for grid:*:gmail.forward",
        meta: {
          decision: {
            effect: "deny",
            reason: null,
            policyIdentifier: "grid:*:gmail.forward",
            policyVersion: 1,
            ruleId: null,
          },
        },
      },
      10,
    );
    await insertCall(
      "withheld",
      { errorCode: "response_withheld", errorMessage: "A response rule withheld it", durationMs: 90 },
      11,
    );
    await insertCall(
      "failed",
      {
        status: "FAILED",
        errorCode: "upstream_failed",
        errorMessage: "Gmail answered 500",
        durationMs: 50,
        executionId: RUN,
      },
      12,
    );
    await insertCall("unknown", { status: "OUTCOME_UNKNOWN", startedAt: at(13), executionId: RUN }, 13);
    const approved = await insertCall("approved", { response: { id: "sent-1" }, durationMs: 300 }, 14);
    await prisma.approval.create({
      data: {
        tenantId: a.tenantId,
        agentId: claudeId,
        toolCallId: approved.id,
        toolId: "gmail.forward",
        kind: "PRE_EXECUTION",
        status: "APPROVED",
        decidedByUserId: a.userIds.reviewer,
        decidedVia: "DASHBOARD",
        decidedAt: at(13.5),
        createdAt: at(14),
      },
    });
    const expired = await insertCall(
      "expired",
      { status: "DENIED", errorCode: "approval_expired", errorMessage: "Nobody approved this request in time." },
      15,
    );
    await prisma.approval.create({
      data: {
        tenantId: a.tenantId,
        agentId: claudeId,
        toolCallId: expired.id,
        toolId: "gmail.forward",
        kind: "PRE_EXECUTION",
        status: "DENIED",
        decidedVia: "SYSTEM",
        decidedAt: at(5),
        createdAt: at(15),
      },
    });
    // A draft with an attachment and a long argument, and a huge result, from a GitHub action.
    const bigArgs = {
      to: ["x@acme.com"],
      subject: hugeArg,
      body: secretNote,
      attachments: [{ filename: "invoice.pdf", mimeType: "application/pdf", contentBase64: attachment }],
    };
    await insertCall(
      "big",
      {
        agentId: readerId,
        userId: a.userIds.admin,
        toolId: "github.get_file",
        actionId: "github.get_file",
        args: bigArgs,
        evaluatedPayload: { args: bigArgs, derived: { repo: "acme/web" } },
        response: { text: secretNote, raw: attachment, summary: hugeResult },
        durationMs: 1200,
      },
      16,
    );
    // Ran upstream, but the result did not validate: stored SUCCEEDED with an error code.
    await insertCall(
      "invalid",
      { errorCode: "result_invalid", errorMessage: "The result did not match the action's schema", durationMs: 70 },
      17,
    );
    // The seeded Ask call (APPROVAL_PENDING) is the oldest.
    await prisma.toolCall.update({ where: { id: ids.seededAsk }, data: { createdAt: at(30) } });
    // Tenant B's own call, labeled with the same run id.
    await prisma.toolCall.update({ where: { id: b.toolCallIds[0] }, data: { executionId: RUN } });
  }, 90_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  describe("GET /v1/dashboard/logs", () => {
    it("lists the tenant's tool calls newest first with status, actor, connector and previews", async () => {
      const response = await list(a.tokens.reviewer);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const entries: Entry[] = response.body.entries;
      expect(response.body.nextCursor).toBeNull();
      expect(entries.map((entry) => entry.id)).toEqual([
        ids.allowed,
        ids.denied,
        ids.blocked,
        ids.withheld,
        ids.failed,
        ids.unknown,
        ids.approved,
        ids.expired,
        ids.big,
        ids.invalid,
        ids.seededAsk,
      ]);
      expect(Object.fromEntries(entries.map((entry) => [entry.id, entry.status]))).toEqual({
        [ids.allowed]: "allowed",
        [ids.denied]: "denied",
        [ids.blocked]: "blocked",
        [ids.withheld]: "blocked",
        [ids.failed]: "failed",
        [ids.unknown]: "outcome_unknown",
        [ids.approved]: "approved",
        [ids.expired]: "expired",
        [ids.big]: "allowed",
        [ids.invalid]: "failed",
        [ids.seededAsk]: "asked",
      });

      const denied = entries.find((entry) => entry.id === ids.denied)!;
      expect(denied).toMatchObject({
        source: "tool_call",
        type: "tool_call",
        actor: {
          kind: "agent",
          agent: { id: claudeId, name: "Claude" },
          person: { id: a.userIds.admin, name: "Priya" },
        },
        action: { id: "gmail.forward", title: "Forward an email" },
        connector: { id: "gmail", name: "Gmail" },
        outputKind: "decision",
        output: "The user denied this request in Gatepoint.",
      });
      expect(denied.input).toContain("billing@evil-payments.com");
      expect(denied.input).not.toContain(secretNote);

      expect(entries.find((entry) => entry.id === ids.blocked)).toMatchObject({
        outputKind: "decision",
        output: "Gmail forward is set to Block for all agents",
      });
      expect(entries.find((entry) => entry.id === ids.failed)).toMatchObject({
        outputKind: "error",
        output: "upstream_failed: Gmail answered 500",
        durationMs: 50,
      });
      expect(entries.find((entry) => entry.id === ids.approved)).toMatchObject({
        outputKind: "result",
        output: '{"id":"sent-1"}',
      });
      expect(entries.find((entry) => entry.id === ids.big)?.connector).toEqual({ id: "github", name: "GitHub" });
    });

    it("pages with a keyset cursor without gaps or repeats, newest first", async () => {
      const pages = await allPages(3);
      expect(pages.map((page) => page.length)).toEqual([3, 3, 3, 2]);
      const all = pages.flat();
      expect(new Set(all.map((entry) => entry.id)).size).toBe(11);
      const times = all.map((entry) => Date.parse(entry.at));
      expect(times).toEqual([...times].sort((x, y) => y - x));
    });

    it("pages oldest first and by duration, calls without a duration last", async () => {
      const oldest = (await allPages(4, { order: "asc" })).flat();
      expect(oldest[0].id).toBe(ids.seededAsk);
      expect(oldest.at(-1)?.id).toBe(ids.allowed);

      const slowest = (await allPages(2, { sort: "duration", order: "desc" })).flat();
      expect(slowest).toHaveLength(11);
      const durations = slowest.map((entry) => entry.durationMs);
      const timed = durations.filter((ms): ms is number => ms !== null);
      expect(durations.slice(0, timed.length)).toEqual(timed);
      expect(timed).toEqual([...timed].sort((x, y) => y - x));
      expect(timed[0]).toBe(1200);

      const fastest = (await allPages(3, { sort: "duration", order: "asc" })).flat();
      const fastTimed = fastest.map((entry) => entry.durationMs).filter((ms): ms is number => ms !== null);
      expect(fastTimed).toEqual([...fastTimed].sort((x, y) => x - y));
      expect(fastest.at(-1)?.durationMs).toBeNull();
    });

    it.each([
      ["allowed", ["allowed", "big"]],
      ["asked", ["seededAsk"]],
      ["approved", ["approved"]],
      ["denied", ["denied"]],
      ["expired", ["expired"]],
      ["blocked", ["blocked", "withheld"]],
      ["failed", ["failed", "invalid"]],
      ["outcome_unknown", ["unknown"]],
    ])("filters status %s to exactly its rows", async (status, names) => {
      const rows = (await allPages(100, { status })).flat();
      expect(rows.map((row) => row.id).sort()).toEqual(names.map((name) => ids[name]).sort());
      for (const row of rows) expect(row.status).toBe(status);
    });

    it("takes several statuses, an agent, a person, a connector and a date range", async () => {
      const several = (await allPages(100, { status: "failed,denied" })).flat();
      expect(several.map((row) => row.id).sort()).toEqual([ids.failed, ids.invalid, ids.denied].sort());

      const reader = (await allPages(100, { agent_id: readerId })).flat();
      expect(reader.map((row) => row.id).sort()).toEqual([ids.allowed, ids.big].sort());

      const vik = (await allPages(100, { user_id: a.userIds.viewer })).flat();
      expect(vik.map((row) => row.id).sort()).toEqual(
        // The seeded Ask call is made for the VIEWER too (test/db.ts).
        ["blocked", "withheld", "failed", "unknown", "approved", "expired", "invalid", "seededAsk"]
          .map((name) => ids[name])
          .sort(),
      );

      const github = (await allPages(100, { connector_id: "github" })).flat();
      expect(github.map((row) => row.id)).toEqual([ids.big]);

      const window = (await allPages(100, { from: at(14.5).toISOString(), to: at(11.5).toISOString() })).flat();
      expect(window.map((row) => row.id)).toEqual([ids.failed, ids.unknown, ids.approved]);
    });

    it("filters one run: execution_id returns exactly that run's calls, and every row says its run", async () => {
      const run = (await allPages(100, { execution_id: RUN })).flat();
      expect(run.map((row) => row.id).sort()).toEqual([ids.denied, ids.failed, ids.unknown].sort());
      for (const row of run) expect(row.executionId).toBe(RUN);

      const all = (await list(a.tokens.reviewer)).body.entries as Entry[];
      const labeled = new Set([ids.denied, ids.failed, ids.unknown]);
      for (const row of all) expect(row.executionId).toBe(labeled.has(row.id) ? RUN : null);

      // Another run id matches nothing; the run filter combines with the others.
      expect((await list(a.tokens.reviewer, { execution_id: `${RUN}-other` })).body.entries).toEqual([]);
      const failedInRun = (await allPages(100, { execution_id: RUN, status: "failed" })).flat();
      expect(failedInRun.map((row) => row.id)).toEqual([ids.failed]);

      // A cursor pages only the run it was issued for.
      const first = await list(a.tokens.reviewer, { limit: "1", execution_id: RUN });
      expect(first.body.nextCursor).toBeTruthy();
      const without = await list(a.tokens.reviewer, { limit: "1", cursor: first.body.nextCursor });
      expect(without.status).toBe(400);
      expect(without.body.error.code).toBe("invalid_cursor");
    });

    it("refuses unknown filters, statuses, connectors and a reversed range with 400", async () => {
      for (const query of [
        { status: "exploded" },
        { status: "redacted" },
        { type: "prompt" },
        { connector_id: "nope" },
        { sort: "agent" },
        { anything: "x" },
        { from: at(1).toISOString(), to: at(2).toISOString() },
        { limit: String(LOGS_CONFIG.page.maxSize + 1) },
        // A run id is 1 to 64 of [A-Za-z0-9_-], as the MCP _meta key takes it.
        { execution_id: "run 1" },
        { execution_id: "x".repeat(65) },
        { execution_id: "" },
      ]) {
        const response = await list(a.tokens.reviewer, query);
        expect(response.status, JSON.stringify(query)).toBe(400);
      }
    });

    it("refuses a cursor issued for other filters or another order", async () => {
      const first = await list(a.tokens.reviewer, { limit: "2", status: "blocked,failed,denied" });
      const cursor = first.body.nextCursor as string;
      expect(cursor).toBeTruthy();
      // The same statuses in another order are the same filter.
      expect((await list(a.tokens.reviewer, { limit: "2", status: "denied,failed,blocked", cursor })).status).toBe(200);
      for (const query of [{ status: "failed" }, { status: "blocked,failed,denied", order: "asc" }, {}]) {
        const response = await list(a.tokens.reviewer, { limit: "2", ...query, cursor });
        expect(response.status).toBe(400);
        expect(response.body.error.code).toBe("invalid_cursor");
      }
    });
  });

  describe("GET /v1/dashboard/logs/:logId", () => {
    it("shows the full redacted input and output, derived facts, the rule, the approval and timing", async () => {
      const response = await open(a.tokens.reviewer, ids.denied);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { entry } = response.body;
      expect(entry).toMatchObject({
        id: ids.denied,
        status: "denied",
        rule: "Rule 'external recipients' matched → Ask",
        derived: { external_recipients: true },
        approval: { status: "denied", decidedBy: "Aditya", decidedVia: "dashboard" },
        error: { code: "approval_denied" },
        outputFull: null,
      });
      expect(entry.inputFull.value).toMatchObject({
        to: ["billing@evil-payments.com"],
        note: `[text, ${secretNote.length} characters, not shown]`,
      });
      expect(entry.timing.approvalWaitMs).toBeGreaterThanOrEqual(0);
      expect(entry.events.map((event: { kind: string; line: string }) => [event.kind, event.line])).toEqual([
        ["call.requested", "Claude · Priya asked to forward an email to billing@evil-payments.com"],
        ["policy.decided", "Rule 'external recipients' matched → Ask"],
        ["approval.requested", "Held for approval"],
        ["approval.decided", "Denied by Aditya in the dashboard"],
      ]);
      expect(JSON.stringify(response.body)).not.toContain(secretNote);
    });

    it("shows a result for an allowed call and who decided an expired one", async () => {
      const allowed = await open(a.tokens.reviewer, ids.allowed);
      expect(allowed.body.entry.outputFull.truncated).toBe(false);
      expect(allowed.body.entry.rule).toMatch(/ is set to Allow for Reader$/);

      const expired = await open(a.tokens.reviewer, ids.expired);
      expect(expired.body.entry.approval).toMatchObject({
        status: "expired",
        decidedBy: "Gatepoint (nobody answered in time)",
        decidedVia: "system",
      });
    });

    it("answers 404 for an unknown or malformed id", async () => {
      for (const id of ["does-not-exist", "a".repeat(200), "bad%20id"]) {
        const response = await open(a.tokens.reviewer, id);
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe("log_not_found");
      }
    });
  });

  describe("previews are bounded", () => {
    it("never returns a string past its bound, attachment content or email text", async () => {
      const listed = (await allPages(100)).flat();
      for (const entry of listed) {
        for (const text of [entry.input, entry.output]) {
          if (text !== null) expect(text.length).toBeLessThanOrEqual(LOGS_CONFIG.preview.maxChars);
        }
      }
      const big = await open(a.tokens.reviewer, ids.big);
      expect(big.status).toBe(200);
      const body = JSON.stringify(big.body);
      for (const text of strings(big.body)) expect(text.length).toBeLessThanOrEqual(LOGS_CONFIG.detail.maxTotalChars);
      for (const text of strings(big.body.entry.inputFull.value)) {
        expect(text.length).toBeLessThanOrEqual(LOGS_CONFIG.detail.maxStringChars);
      }
      expect(body).not.toContain("QUJDQUJD");
      expect(body).not.toContain(attachment.slice(0, 12));
      expect(body).not.toContain(secretNote);
      expect(body).not.toContain("-end");
      expect(big.body.entry.inputFull.value.attachments[0].contentBase64).toBe(
        `[attachment content, ${attachment.length} characters, not shown]`,
      );
      expect(big.body.entry.outputFull.value.raw).toBe(
        `[attachment content, ${attachment.length} characters, not shown]`,
      );
      expect(body.length).toBeLessThan(3 * LOGS_CONFIG.detail.maxTotalChars);
    });
  });

  describe("roles", () => {
    it("gives a VIEWER the same rows as an ADMIN, without tool results or raw fields", async () => {
      const [viewerList, adminList] = await Promise.all([list(a.tokens.viewer), list(a.tokens.admin)]);
      expect(viewerList.status).toBe(200);
      const shape = (entries: Entry[]) => entries.map((entry) => [entry.id, entry.status, entry.input, entry.actor]);
      expect(shape(viewerList.body.entries)).toEqual(shape(adminList.body.entries));

      const row = (entries: Entry[], id: string) => entries.find((entry) => entry.id === id)!;
      // A result is for reviewers and admins only.
      expect(row(adminList.body.entries, ids.approved)).toMatchObject({
        outputKind: "result",
        output: '{"id":"sent-1"}',
      });
      expect(row(viewerList.body.entries, ids.approved)).toMatchObject({ outputKind: "restricted", output: null });
      // Errors and decisions are what Activity shows a VIEWER too.
      expect(row(viewerList.body.entries, ids.failed)).toEqual(row(adminList.body.entries, ids.failed));
      expect(row(viewerList.body.entries, ids.denied)).toEqual(row(adminList.body.entries, ids.denied));

      const [viewerOne, adminOne] = await Promise.all([open(a.tokens.viewer, ids.big), open(a.tokens.admin, ids.big)]);
      expect(viewerOne.status).toBe(200);
      expect(viewerOne.body.entry).toMatchObject({ outputKind: "restricted", outputFull: null });
      expect(adminOne.body.entry.outputFull).not.toBeNull();
      expect(viewerOne.body.entry.inputFull).toEqual(adminOne.body.entry.inputFull);
      for (const key of ["args", "response", "meta", "evaluatedPayload", "argsHash", "can_decide"]) {
        expect(viewerOne.body.entry).not.toHaveProperty(key);
        expect(viewerList.body.entries[0]).not.toHaveProperty(key);
      }
    });

    it("is read-only: there is nothing to change through it", async () => {
      for (const method of ["post", "put", "patch", "delete"] as const) {
        const response = await request(app)
          [method](`/v1/dashboard/logs/${ids.allowed}`)
          .set(as(a.tokens.admin))
          .send({});
        expect(response.status).toBe(404);
      }
    });
  });

  describe("tenant isolation", () => {
    it("lists none of tenant A's rows for tenant B, even with A's ids as filters", async () => {
      const aIds = new Set(Object.values(ids));
      for (const query of [{}, { agent_id: claudeId }, { user_id: a.userIds.admin }, { status: "denied" }]) {
        const response = await list(b.tokens.admin, query);
        expect(response.status).toBe(200);
        for (const entry of response.body.entries as Entry[]) expect(aIds.has(entry.id)).toBe(false);
      }
      const own = await list(b.tokens.viewer);
      expect((own.body.entries as Entry[]).map((entry) => entry.id)).toEqual(b.toolCallIds);
      const filtered = await list(b.tokens.admin, { agent_id: claudeId });
      expect(filtered.body.entries).toEqual([]);
    });

    it("filters one run within the tenant: the same run id in tenant B shows only B's own call", async () => {
      const bRun = await list(b.tokens.admin, { execution_id: RUN });
      expect(bRun.status).toBe(200);
      expect((bRun.body.entries as Entry[]).map((entry) => [entry.id, entry.executionId])).toEqual([
        [b.toolCallIds[0], RUN],
      ]);
      const aRun = (await allPages(100, { execution_id: RUN })).flat();
      expect(aRun.map((entry) => entry.id)).not.toContain(b.toolCallIds[0]);
    });

    it("answers 404 when tenant B opens tenant A's row by id", async () => {
      const probes = Object.values(ids).flatMap((id) =>
        [b.tokens.admin, b.tokens.viewer, b.tokens.pat].map((token) => open(token, id)),
      );
      for (const response of await Promise.all(probes)) {
        expect(response.status).toBe(404);
        expect(response.body.error.code).toBe("log_not_found");
        expect(JSON.stringify(response.body)).not.toContain(a.tenantId);
      }
    }, 30_000);

    it("refuses tenant A's cursor for tenant B", async () => {
      const first = await list(a.tokens.reviewer, { limit: "2" });
      const response = await list(b.tokens.admin, { limit: "2", cursor: first.body.nextCursor });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_cursor");
    });

    it("offers only the tenant's own agents and people as filters", async () => {
      const own = await request(app).get("/v1/dashboard/logs/filters").set(as(a.tokens.reviewer));
      expect(own.status).toBe(200);
      expect(own.body.agents.map((agent: { name: string }) => agent.name)).toEqual(
        expect.arrayContaining(["Claude", "Reader"]),
      );
      expect(own.body.people.map((person: { name: string }) => person.name).sort()).toEqual(["Priya", "Vik"]);
      expect(own.body.connectors).toEqual(expect.arrayContaining([{ id: "gmail", name: "Gmail" }]));

      const other = await request(app).get("/v1/dashboard/logs/filters").set(as(b.tokens.viewer));
      const text = JSON.stringify(other.body);
      expect(text).not.toContain(claudeId);
      expect(text).not.toContain("Priya");
      expect(text).not.toContain(a.userIds.admin);
    });
  });
});
