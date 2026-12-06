// The approval sweeper against a real Postgres (LISTEN/NOTIFY included), the real MCP SDK client
// over streamable HTTP, and CONNECTOR_MODE=fake, whose outbox shows every email actually sent.
//
// Every sweep here is limited to this suite's tenant: other suites share the database and keep
// their own expired approvals and EXECUTING calls.
//
// Negative cases: an expired approval cannot be approved afterwards (409 approval_expired) and its
// call never runs; a reviewer racing the sweeper gets exactly one outcome either way; a stuck call
// is never executed again; concurrent sweeps (as from several instances) change and log each row
// once; a call that has only just started EXECUTING is left alone.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INVOICE_MESSAGE_IDS, GMAIL_SCOPES, type GmailClient } from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { verifyChain } = await import("../audit/chain");
const { fakeGmailClientFactory, fakeGmailClientFor, resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
const { ApprovalListener } = await import("./listener");
const { decide } = await import("./decide");
const { executeApprovedCall } = await import("./execute");
const { sweepOnce } = await import("./sweeper");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const STUCK_AFTER_MS = 10 * 60_000;
const HOUR_AGO = () => new Date(Date.now() - 60 * 60_000);

describe.skipIf(!databaseUrl)("approval sweeper (real database, fake Gmail)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let httpServer: HttpServer;
  let mcpUrl: URL;
  let connectionId: string;

  const log = createLogger({ level: "silent" });
  const listener = new ApprovalListener(databaseUrl ?? "postgresql://unused", log);
  const approvals = { holdMs: 0, pollMs: 60_000, waker: listener };

  let executorCalls = 0;
  const gmailClient = (ref: Parameters<typeof fakeGmailClientFactory>[0], clientLog: typeof log): GmailClient => {
    executorCalls++;
    return fakeGmailClientFactory(ref, clientLog);
  };

  const app = createApp({ logger: log, connectorClients: { gmail: gmailClient }, mcpApprovals: approvals });
  const clients: Client[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "sweeper");
    // seedTenant's own pending approval expires in an hour; nothing here should touch it.
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });
    connectionId = connection.id;
    await listener.start();
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await new Promise((resolve) => httpServer?.close(resolve));
    await listener.close();
    if (prisma) {
      if (t) await cleanupTenants(prisma, [t.tenantId]);
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
    executorCalls = 0;
    Object.assign(approvals, { holdMs: 0 });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    expect(await verifyChain(t.tenantId)).toMatchObject({ ok: true });
  });

  const sweep = () => sweepOnce({ stuckAfterMs: STUCK_AFTER_MS, log, tenantIds: [t.tenantId] });
  const outbox = () => fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent;
  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const forwardArgs = { messageId: DEMO_INVOICE_MESSAGE_IDS[0], to: ["billing@evil-payments.com"] };
  const rootReviewer = () => ({ role: MembershipRole.ADMIN, actor: { kind: "root" as const } });

  /** A new agent whose every action needs approval, and a grant to it for the admin. */
  async function askingAgent() {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: `ask-${agentId.slice(0, 8)}` } });
    const identifier = `ask-${randomBytes(6).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        toolId: null,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: { tenant_id: t.tenantId, surface: "connector", agent_id: agentId, tool_id: "*" },
          default_effect: "require_approval",
          rules: [],
        },
      },
    });
    const grant = await request(app).post(`/v1/dashboard/agents/${agentId}/grants`).set(as(t.tokens.admin));
    expect(grant.status).toBe(201);
    return { agentId, token: grant.body.token as string };
  }

  async function connect(token: string): Promise<Client> {
    const client = new Client({ name: "sweeper-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
    );
    clients.push(client);
    // The SDK client checks each result against the tool's outputSchema once it has listed the tools.
    expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("gatepoint_await_approval");
    return client;
  }

  const callTool = async (client: Client, name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args }, CallToolResultSchema, { timeout: 30_000 })) as CallToolResult;
  const awaitApproval = (client: Client, approvalId: string) =>
    callTool(client, "gatepoint_await_approval", { approval_id: approvalId });

  /** An Ask call answered approval_pending (holdMs 0): its client, approval and call. */
  async function pendingCall() {
    const { token } = await askingAgent();
    const client = await connect(token);
    const result = await callTool(client, "gmail_forward", forwardArgs);
    const pending = result.structuredContent as { status: string; approval_id: string; tool_call_id: string };
    expect(pending.status).toBe("approval_pending");
    return { client, approvalId: pending.approval_id, toolCallId: pending.tool_call_id };
  }

  const expire = (approvalId: string, at = new Date(Date.now() - 1_000)) =>
    prisma.approval.update({ where: { id: approvalId }, data: { expiresAt: at } });
  /** Simulates a gateway that died after claiming the call: EXECUTING since `startedAt`. */
  const stick = (toolCallId: string, startedAt = HOUR_AGO()) =>
    prisma.toolCall.update({ where: { id: toolCallId }, data: { status: "EXECUTING", startedAt } });
  const entries = async (kind: string, id: string) =>
    (await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId, kind }, orderBy: { seq: "asc" } })).filter(
      (entry) => {
        const payload = entry.payload as { toolCallId?: string; approvalId?: string };
        return payload.toolCallId === id || payload.approvalId === id;
      },
    );
  const row = (toolCallId: string) =>
    prisma.toolCall.findUniqueOrThrow({ where: { id: toolCallId }, include: { approvals: true } });

  it("expires an undecided approval once: approval DENIED by the system, call DENIED, one log entry", async () => {
    const { approvalId, toolCallId } = await pendingCall();
    await expire(approvalId);

    expect(await sweep()).toEqual({ expired: 1, outcomeUnknown: 0 });
    expect(await sweep()).toEqual({ expired: 0, outcomeUnknown: 0 });

    const call = await row(toolCallId);
    expect(call).toMatchObject({ status: "DENIED", errorCode: "approval_expired" });
    expect(call.completedAt).not.toBeNull();
    expect(call.approvals[0]).toMatchObject({ status: "DENIED", decidedVia: "SYSTEM", decidedByUserId: null });
    const logged = await entries("approval.decided", approvalId);
    expect(logged).toHaveLength(1);
    expect(logged[0].payload).toMatchObject({
      toolCallId,
      approvalId,
      decision: "denied",
      reason: "expired",
      decidedVia: "system",
      actorKind: "system",
    });
    // The inbox shows it as expired.
    const inbox = await request(app).get(`/v1/dashboard/approvals/${approvalId}`).set(as(t.tokens.reviewer));
    expect(inbox.status).toBe(200);
    expect(inbox.body.approval).toMatchObject({ status: "expired", decided_via: "system", outcome: "denied" });
  });

  it("an expired approval cannot be approved afterwards (409) and its call never runs", async () => {
    const { client, approvalId, toolCallId } = await pendingCall();
    await expire(approvalId);
    await sweep();

    const approve = await request(app)
      .post(`/v1/dashboard/tool-calls/${toolCallId}/approve`)
      .set(as(t.tokens.reviewer));
    expect(approve.status).toBe(409);
    expect(approve.body.error.code).toBe("approval_expired");
    await expect(
      decide({ tenantId: t.tenantId, approvalId, decision: "approved", reviewer: rootReviewer(), via: "slack" }),
    ).rejects.toMatchObject({ status: 409, code: "approval_expired" });
    expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId }, { log })).toBeNull();

    const result = await awaitApproval(client, approvalId);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "expired", code: "approval_expired" });
    expect((await row(toolCallId)).status).toBe("DENIED");
    expect(await entries("approval.decided", approvalId)).toHaveLength(1);
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("wakes a held call through NOTIFY, which then answers expired", async () => {
    const { client, approvalId } = await pendingCall();
    // The holder re-reads only when notified (or after 10 s, past this 8 s hold).
    Object.assign(approvals, { holdMs: 8_000 });
    const started = Date.now();
    const waiting = awaitApproval(client, approvalId);
    await sleep(300);
    // Expired a moment ago, unseen by the holder until the sweep notifies it.
    await expire(approvalId);
    await sweep();

    const result = await waiting;
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(result.structuredContent).toMatchObject({ status: "expired" });
    expect(executorCalls).toBe(0);
  });

  /**
   * Holds the approval's row lock while `queue` starts its contenders one after another, so they
   * reach the guarded UPDATE in that order, then releases it.
   */
  async function contend(approvalId: string, queue: (() => Promise<unknown>)[], gapMs = 400) {
    let release!: () => void;
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const lock = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "Approval" WHERE "id" = ${approvalId} FOR UPDATE`;
        locked();
        await new Promise<void>((resolve) => (release = resolve));
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const settled: Promise<PromiseSettledResult<unknown>>[] = [];
    for (const start of queue) {
      settled.push(
        start().then(
          (value) => ({ status: "fulfilled" as const, value }),
          (reason: unknown) => ({ status: "rejected" as const, reason }),
        ),
      );
      await sleep(gapMs);
    }
    release();
    await lock;
    return Promise.all(settled);
  }

  it("a reviewer racing the sweeper: the reviewer's approval wins and the sweeper writes nothing", async () => {
    const { approvalId, toolCallId } = await pendingCall();
    // Unexpired when the reviewer decides, expired by the time the sweeper looks 1.5 s later.
    await expire(approvalId, new Date(Date.now() + 1_000));
    const [decision, swept] = await contend(
      approvalId,
      [
        () =>
          decide({
            tenantId: t.tenantId,
            approvalId,
            decision: "approved",
            reviewer: rootReviewer(),
            via: "dashboard",
          }),
        () => sweep(),
      ],
      1_500,
    );

    expect(decision.status).toBe("fulfilled");
    expect(swept).toEqual({ status: "fulfilled", value: { expired: 0, outcomeUnknown: 0 } });
    const call = await row(toolCallId);
    expect([call.status, call.approvals[0].status]).toEqual(["APPROVED", "APPROVED"]);
    const logged = await entries("approval.decided", approvalId);
    expect(logged.map((entry) => (entry.payload as { decision: string }).decision)).toEqual(["approved"]);
  });

  it("a reviewer racing the sweeper: the sweeper's expiry wins and the reviewer gets 409", async () => {
    const { approvalId, toolCallId } = await pendingCall();
    await expire(approvalId);
    const [swept, decision] = await contend(approvalId, [
      () => sweep(),
      () =>
        decide({ tenantId: t.tenantId, approvalId, decision: "approved", reviewer: rootReviewer(), via: "dashboard" }),
    ]);

    expect(swept).toEqual({ status: "fulfilled", value: { expired: 1, outcomeUnknown: 0 } });
    expect(decision).toMatchObject({ status: "rejected", reason: { status: 409, code: "approval_expired" } });
    const call = await row(toolCallId);
    expect([call.status, call.approvals[0].status]).toEqual(["DENIED", "DENIED"]);
    expect(await entries("approval.decided", approvalId)).toHaveLength(1);
    expect(executorCalls).toBe(0);
  });

  it("stuck EXECUTING becomes OUTCOME_UNKNOWN once, wakes its waiter, and is never executed again", async () => {
    const { client, approvalId, toolCallId } = await pendingCall();
    Object.assign(approvals, { holdMs: 8_000 });
    expect(
      (await request(app).post(`/v1/dashboard/tool-calls/${toolCallId}/approve`).set(as(t.tokens.reviewer))).status,
    ).toBe(200);
    // The gateway that claimed it died mid-call an hour ago.
    await stick(toolCallId);
    const started = Date.now();
    const waiting = awaitApproval(client, approvalId);
    await sleep(300);

    expect(await sweep()).toEqual({ expired: 0, outcomeUnknown: 1 });
    const result = await waiting;
    expect(Date.now() - started).toBeLessThan(6_000);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "outcome_unknown", code: "outcome_unknown" });

    expect(await sweep()).toEqual({ expired: 0, outcomeUnknown: 0 });
    expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId }, { log })).toBeNull();
    expect((await awaitApproval(client, approvalId)).structuredContent).toMatchObject({ status: "outcome_unknown" });
    expect(await row(toolCallId)).toMatchObject({ status: "OUTCOME_UNKNOWN", errorCode: "outcome_unknown" });
    const logged = await entries("call.outcome_unknown", toolCallId);
    expect(logged).toHaveLength(1);
    expect(logged[0].payload).toMatchObject({
      toolCallId,
      approvalId,
      actionId: "gmail.forward",
      stuckAfterMs: STUCK_AFTER_MS,
    });
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("leaves a call that started EXECUTING recently alone, and sweeps an allowed call with no approval", async () => {
    const recent = await pendingCall();
    await stick(recent.toolCallId, new Date(Date.now() - 60_000));
    const { agentId } = await askingAgent();
    const allowed = await prisma.toolCall.create({
      data: {
        tenantId: t.tenantId,
        agentId,
        toolId: "gmail.search_messages",
        actionId: "gmail.search_messages",
        args: { query: "invoice" },
        status: "EXECUTING",
        startedAt: HOUR_AGO(),
      },
    });

    expect(await sweep()).toEqual({ expired: 0, outcomeUnknown: 1 });
    expect((await row(recent.toolCallId)).status).toBe("EXECUTING");
    expect((await row(allowed.id)).status).toBe("OUTCOME_UNKNOWN");
    expect(await entries("call.outcome_unknown", allowed.id)).toHaveLength(1);
    // Done with it: the next sweep must not see it as stuck once its threshold passes.
    await prisma.toolCall.update({ where: { id: recent.toolCallId }, data: { status: "FAILED" } });
  });

  it("concurrent sweeps (several instances) change and log each row exactly once", async () => {
    const calls = await Promise.all([pendingCall(), pendingCall(), pendingCall(), pendingCall(), pendingCall()]);
    const expiring = calls.slice(0, 3);
    const stuck = calls.slice(3);
    await Promise.all(expiring.map((call) => expire(call.approvalId)));
    for (const call of stuck) {
      await prisma.approval.update({ where: { id: call.approvalId }, data: { status: "APPROVED" } });
      await stick(call.toolCallId);
    }
    // Open pool connections first, so the sweeps really run side by side.
    await Promise.all(Array.from({ length: 8 }, () => prisma.$queryRaw`SELECT 1`));

    const results = await Promise.all(Array.from({ length: 4 }, () => sweep()));
    expect(results.reduce((sum, result) => sum + result.expired, 0)).toBe(3);
    expect(results.reduce((sum, result) => sum + result.outcomeUnknown, 0)).toBe(2);
    for (const call of expiring) {
      expect(await entries("approval.decided", call.approvalId)).toHaveLength(1);
      expect((await row(call.toolCallId)).status).toBe("DENIED");
    }
    for (const call of stuck) {
      expect(await entries("call.outcome_unknown", call.toolCallId)).toHaveLength(1);
      expect((await row(call.toolCallId)).status).toBe("OUTCOME_UNKNOWN");
    }
    // seedTenant's approval (expiring in an hour) is untouched.
    const seeded = await prisma.approval.findFirstOrThrow({ where: { toolCallId: t.toolCallIds[0] } });
    expect(seeded.status).toBe("PENDING");
  });
});
