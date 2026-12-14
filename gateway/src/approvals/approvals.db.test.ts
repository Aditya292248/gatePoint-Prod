// Ask -> hold -> decide -> execute exactly once, end to end: the real MCP SDK client over streamable
// HTTP against createApp() on a real port, a real Postgres (LISTEN/NOTIFY included) and
// CONNECTOR_MODE=fake, whose outbox shows every email that was actually sent.
//
// Negative cases: two reviewers approving at once get one 200 and one 409 and one email goes out;
// the held tools/call and gatepoint_await_approval racing for the same approved call send it once
// (the fake outbox has exactly 1 message); an expired approval cannot be approved and never runs;
// another grant (other agent, other user, other tenant) cannot wait on or run someone's approval
// and learns nothing about it; tampered stored args are refused without sending; with LISTEN
// unavailable the polling fallback still delivers the decision; a `_meta` hold_ms above the
// configured hold does not extend it, and an invalid one is ignored; a `_meta` execution_id labels
// the call and an invalid one is ignored, and neither changes the decision or the args hash; two
// approve-alls of a run at once approve each call once, and each runs once.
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
const { fakeGmailClientFactory, fakeGmailClientFor, resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
const { ApprovalListener, POLL_ONLY } = await import("./listener");
const { decide } = await import("./decide");
const { executeApprovedCall } = await import("./execute");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!databaseUrl)("approvals: hold, decide and execute once (real database, fake Gmail)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  let httpServer: HttpServer;
  let mcpUrl: URL;
  let connectionId: string;

  const log = createLogger({ level: "silent" });
  // One LISTEN connection on the test database (a direct connection, as DATABASE_LISTEN_URL must be).
  const listener = new ApprovalListener(databaseUrl ?? "postgresql://unused", log);
  // A listener whose database is unreachable: LISTEN is unavailable, so waiters must poll.
  const deadListener = new ApprovalListener("postgresql://gatepoint:gatepoint@127.0.0.1:1/none", log);

  // Read on every call, so each test sets how the gateway holds.
  const approvals: { holdMs: number; pollMs: number; waker: InstanceType<typeof ApprovalListener> | typeof POLL_ONLY } =
    { holdMs: 0, pollMs: 100, waker: POLL_ONLY };

  // Counts upstream Gmail clients handed out (one per executed action), optionally slowed down.
  let executorCalls = 0;
  let upstreamDelayMs = 0;
  const gmailClient = (ref: Parameters<typeof fakeGmailClientFactory>[0], clientLog: typeof log): GmailClient => {
    executorCalls++;
    const client = fakeGmailClientFactory(ref, clientLog);
    return new Proxy(client, {
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          if (upstreamDelayMs > 0) await sleep(upstreamDelayMs);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  };

  const app = createApp({ logger: log, connectorClients: { gmail: gmailClient }, mcpApprovals: approvals });
  const clients: Client[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "approvals");
    other = await seedTenant(prisma, "approvals-other");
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
    await Promise.all([listener.start(), deadListener.start()]);
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
    await new Promise((resolve) => httpServer?.close(resolve));
    await Promise.all([listener.close(), deadListener.close()]);
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
    executorCalls = 0;
    upstreamDelayMs = 0;
    Object.assign(approvals, { holdMs: 0, pollMs: 100, waker: listener });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  const outbox = () => fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent;
  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const forwardArgs = { messageId: DEMO_INVOICE_MESSAGE_IDS[0], to: ["billing@evil-payments.com"] };

  /** A new agent whose every action needs approval, and a grant to it for `userToken`'s user. */
  async function askingAgent(tenant: SeededTenant = t, userToken = tenant.tokens.admin) {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: tenant.tenantId, name: `ask-${agentId.slice(0, 8)}` } });
    const identifier = `ask-${randomBytes(6).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId: tenant.tenantId,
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
          scope: { tenant_id: tenant.tenantId, surface: "connector", agent_id: agentId, tool_id: "*" },
          default_effect: "require_approval",
          rules: [],
        },
      },
    });
    const grant = await request(app).post(`/v1/dashboard/agents/${agentId}/grants`).set(as(userToken));
    expect(grant.status).toBe(201);
    return { agentId, token: grant.body.token as string };
  }

  /** `listed`: the grant's user has a connection, so tools (and the await tool) are listed. */
  async function connect(token: string, listed = true): Promise<Client> {
    const client = new Client({ name: "approvals-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
    );
    clients.push(client);
    // The SDK client checks each result against the tool's outputSchema once it has listed the tools.
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    if (listed) expect(names).toContain("gatepoint_await_approval");
    return client;
  }

  const callTool = async (client: Client, name: string, args: Record<string, unknown>, onprogress?: () => void) =>
    (await client.callTool({ name, arguments: args }, CallToolResultSchema, {
      timeout: 30_000,
      ...(onprogress ? { onprogress } : {}),
    })) as CallToolResult;
  const forward = (client: Client, onprogress?: () => void) =>
    callTool(client, "gmail_forward", forwardArgs, onprogress);
  const awaitApproval = (client: Client, approvalId: string) =>
    callTool(client, "gatepoint_await_approval", { approval_id: approvalId });

  /** A tools/call with a request `_meta`, and how long it took. */
  async function timedCall(
    client: Client,
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ) {
    const startedAt = Date.now();
    const result = (await client.callTool(
      { name, arguments: args, ...(meta ? { _meta: meta } : {}) },
      CallToolResultSchema,
      { timeout: 30_000 },
    )) as CallToolResult;
    return { result, elapsedMs: Date.now() - startedAt };
  }
  const holdMs = (value: unknown) => ({ "dev.gatepoint/hold_ms": value });
  const executionId = (value: unknown) => ({ "dev.gatepoint/execution_id": value });

  /** The agent's approval, once its held call has created it. */
  async function pendingApproval(agentId: string) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const approval = await prisma.approval.findFirst({ where: { agentId }, orderBy: { createdAt: "desc" } });
      if (approval?.toolCallId) return { approvalId: approval.id, toolCallId: approval.toolCallId };
      await sleep(25);
    }
    throw new Error("No approval was created.");
  }

  const approve = (toolCallId: string, token = t.tokens.reviewer) =>
    request(app).post(`/v1/dashboard/tool-calls/${toolCallId}/approve`).set(as(token));
  const deny = (toolCallId: string, token = t.tokens.reviewer) =>
    request(app).post(`/v1/dashboard/tool-calls/${toolCallId}/deny`).set(as(token));
  const toolCall = (id: string) => prisma.toolCall.findUniqueOrThrow({ where: { id }, include: { approvals: true } });
  const chainKinds = async (toolCallId: string) =>
    (await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId }, orderBy: { seq: "asc" } }))
      .filter((entry) => (entry.payload as { toolCallId?: string }).toolCallId === toolCallId)
      .map((entry) => entry.kind);

  it("ask -> approve during the hold -> runs once and returns the real result (woken by LISTEN)", async () => {
    // Without a notification the holder would not re-read for 60 s, long after the 8 s hold.
    Object.assign(approvals, { holdMs: 8_000, pollMs: 60_000, waker: listener });
    expect(listener.listening).toBe(true);
    const { agentId, token } = await askingAgent();
    const client = await connect(token);

    const held = forward(client);
    const { toolCallId } = await pendingApproval(agentId);
    expect(outbox()).toHaveLength(0);
    const startedAt = Date.now();
    expect((await approve(toolCallId)).status).toBe(200);
    const result = await held;

    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ forwardedMessageId: DEMO_INVOICE_MESSAGE_IDS[0] });
    expect(outbox()).toHaveLength(1);
    expect(outbox()[0].email.to).toBe("billing@evil-payments.com");
    expect(executorCalls).toBe(1);

    const row = await toolCall(toolCallId);
    expect(row.status).toBe("SUCCEEDED");
    expect(row.approvals.map((a) => [a.status, a.decidedVia, a.decidedByUserId])).toEqual([
      ["APPROVED", "DASHBOARD", t.userIds.reviewer],
    ]);
    expect(row.approvals[0].argsHash).toBe(row.argsHash);
    expect(await chainKinds(toolCallId)).toEqual([
      "call.requested",
      "policy.decided",
      "approval.requested",
      "approval.decided",
      "call.executed",
    ]);
  });

  it("ask -> deny during the hold -> returns the denial and sends nothing", async () => {
    Object.assign(approvals, { holdMs: 8_000, pollMs: 60_000, waker: listener });
    const { agentId, token } = await askingAgent();
    const client = await connect(token);

    const held = forward(client);
    const { toolCallId } = await pendingApproval(agentId);
    expect((await deny(toolCallId)).status).toBe(200);
    const result = await held;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "denied", tool_call_id: toolCallId });
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
    const row = await toolCall(toolCallId);
    expect([row.status, row.errorCode, row.approvals[0].status]).toEqual(["DENIED", "approval_denied", "DENIED"]);
    // A denied call cannot be approved afterwards.
    expect((await approve(toolCallId)).status).toBe(409);
  });

  it("ask -> hold times out -> approve -> gatepoint_await_approval runs it and returns the result", async () => {
    Object.assign(approvals, { holdMs: 300, pollMs: 50 });
    const { token } = await askingAgent();
    const client = await connect(token);

    const pending = await forward(client);
    expect(pending.isError).toBeFalsy();
    const structured = pending.structuredContent as { status: string; approval_id: string; tool_call_id: string };
    expect(structured.status).toBe("approval_pending");

    // Approving alone runs nothing: the agent's next request does.
    expect((await approve(structured.tool_call_id)).status).toBe(200);
    expect((await toolCall(structured.tool_call_id)).status).toBe("APPROVED");
    expect(outbox()).toHaveLength(0);

    Object.assign(approvals, { holdMs: 5_000 });
    const result = await awaitApproval(client, structured.approval_id);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ forwardedMessageId: DEMO_INVOICE_MESSAGE_IDS[0] });
    expect(outbox()).toHaveLength(1);

    // Asking again returns the stored outcome and never runs it twice.
    const again = await awaitApproval(client, structured.approval_id);
    expect(again.structuredContent).toEqual(result.structuredContent);
    expect(outbox()).toHaveLength(1);
    expect(executorCalls).toBe(1);
  });

  it("await_approval while nobody decides answers approval_pending again", async () => {
    Object.assign(approvals, { holdMs: 200, pollMs: 50 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { approval_id: string };

    const result = await awaitApproval(client, pending.approval_id);
    expect(result.structuredContent).toMatchObject({ status: "approval_pending", approval_id: pending.approval_id });
    expect(outbox()).toHaveLength(0);
  });

  it("_meta hold_ms 0 answers approval_pending at once, for the call and await_approval; without it the call holds", async () => {
    Object.assign(approvals, { holdMs: 2_000, pollMs: 50 });
    const { token } = await askingAgent();
    const client = await connect(token);

    const now = await timedCall(client, "gmail_forward", forwardArgs, holdMs(0));
    expect(now.elapsedMs).toBeLessThan(1_500);
    expect(now.result.isError).toBeFalsy();
    const pending = now.result.structuredContent as { status: string; approval_id: string };
    expect(pending.status).toBe("approval_pending");

    const awaited = await timedCall(
      client,
      "gatepoint_await_approval",
      { approval_id: pending.approval_id },
      holdMs(0),
    );
    expect(awaited.elapsedMs).toBeLessThan(1_500);
    expect(awaited.result.structuredContent).toMatchObject({
      status: "approval_pending",
      approval_id: pending.approval_id,
    });

    // The negative case: with no _meta the same call is held for the configured 2 s.
    const held = await timedCall(client, "gmail_forward", forwardArgs);
    expect(held.elapsedMs).toBeGreaterThanOrEqual(1_900);
    expect(held.result.structuredContent).toMatchObject({ status: "approval_pending" });
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("_meta hold_ms above the configured hold does not extend it, and an invalid one is ignored", async () => {
    Object.assign(approvals, { holdMs: 500, pollMs: 50 });
    const { token } = await askingAgent();
    const client = await connect(token);

    const longer = await timedCall(client, "gmail_forward", forwardArgs, holdMs(30_000));
    expect(longer.elapsedMs).toBeGreaterThanOrEqual(450);
    expect(longer.elapsedMs).toBeLessThan(5_000);
    expect(longer.result.structuredContent).toMatchObject({ status: "approval_pending" });

    for (const invalid of ["0", -1, 0.5, 60_000]) {
      const ignored = await timedCall(client, "gmail_forward", forwardArgs, holdMs(invalid));
      expect(ignored.elapsedMs, String(invalid)).toBeGreaterThanOrEqual(450);
      expect(ignored.result.structuredContent, String(invalid)).toMatchObject({ status: "approval_pending" });
    }
    expect(outbox()).toHaveLength(0);
  });

  it("an error's gatepoint_status line, all a thrown Error keeps, has the status and ids structuredContent has", async () => {
    Object.assign(approvals, { holdMs: 5_000, pollMs: 50 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const { result: pendingResult } = await timedCall(client, "gmail_forward", forwardArgs, holdMs(0));
    const pending = pendingResult.structuredContent as { approval_id: string; tool_call_id: string };
    expect((await deny(pending.tool_call_id)).status).toBe(200);

    const { result } = await timedCall(
      client,
      "gatepoint_await_approval",
      { approval_id: pending.approval_id },
      holdMs(0),
    );
    expect(result.isError).toBe(true);
    // What Code Mode's McpConnector throws for an error result: the text, without structuredContent.
    const thrown = new Error(result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"));
    const line = thrown.message.split("\n").at(-1)!;
    expect(line.startsWith("gatepoint_status: ")).toBe(true);
    const status = JSON.parse(line.slice("gatepoint_status: ".length)) as Record<string, unknown>;
    expect(status).toEqual(result.structuredContent);
    expect(status).toMatchObject({ status: "denied", code: "approval_denied", tool_call_id: pending.tool_call_id });

    // The approval_id the script returned still answers the same way, and nothing ran.
    const again = await awaitApproval(client, pending.approval_id);
    expect(again.structuredContent).toEqual(result.structuredContent);
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("_meta execution_id is stored on the call; an invalid one is ignored; neither changes policy, args hash or approval", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const run = `script-${randomBytes(4).toString("hex")}`;

    const labeled = await timedCall(client, "gmail_forward", forwardArgs, { ...holdMs(0), ...executionId(run) });
    const plain = await timedCall(client, "gmail_forward", forwardArgs, holdMs(0));
    const invalid: Array<{ result: CallToolResult }> = [];
    for (const value of ["has space", "x".repeat(65), "", "run/1", 42, null, { id: run }]) {
      invalid.push(await timedCall(client, "gmail_forward", forwardArgs, { ...holdMs(0), ...executionId(value) }));
    }

    const calls = [];
    for (const { result } of [labeled, plain, ...invalid]) {
      // The same decision whatever the label: Ask, held for approval.
      expect(result.structuredContent).toMatchObject({ status: "approval_pending" });
      calls.push(await toolCall((result.structuredContent as { tool_call_id: string }).tool_call_id));
    }
    expect(calls.map((call) => call.executionId)).toEqual([run, ...calls.slice(1).map(() => null)]);
    for (const call of calls.slice(1)) {
      // The label is not part of the args hash, what policy evaluated, its decision or the approval.
      expect(call.argsHash).toBe(calls[0].argsHash);
      expect(call.approvals[0].argsHash).toBe(calls[0].approvals[0].argsHash);
      expect(call.evaluatedPayload).toEqual(calls[0].evaluatedPayload);
      expect(call.meta).toEqual(calls[0].meta);
      expect(call.args).toEqual(calls[0].args);
    }
    expect(JSON.stringify([calls[0].evaluatedPayload, calls[0].meta, calls[0].args])).not.toContain(run);
    const entries = await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId }, orderBy: { seq: "asc" } });
    const ofLabeled = entries.filter((entry) => (entry.payload as { toolCallId?: string }).toolCallId === calls[0].id);
    expect(ofLabeled.map((entry) => entry.kind)).toEqual(["call.requested", "policy.decided", "approval.requested"]);
    expect(JSON.stringify(ofLabeled.map((entry) => entry.payload))).not.toContain(run);
  });

  it("two approve-alls of a run at once: each call is approved once and runs exactly once", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const run = `script-${randomBytes(4).toString("hex")}`;
    const pending: Array<{ approval_id: string; tool_call_id: string }> = [];
    for (let i = 0; i < 3; i++) {
      const { result } = await timedCall(client, "gmail_forward", forwardArgs, { ...holdMs(0), ...executionId(run) });
      pending.push(result.structuredContent as { approval_id: string; tool_call_id: string });
    }
    const ids = pending.map((item) => item.approval_id);

    const responses = await Promise.all(
      [t.tokens.reviewer, t.tokens.reviewer].map((reviewerToken) =>
        request(app).post("/v1/dashboard/approvals/run/approve").set(as(reviewerToken)).send({ approval_ids: ids }),
      ),
    );
    const approvedBy = new Map<string, number>();
    for (const response of responses) {
      expect(response.status).toBe(200);
      for (const result of response.body.results as Array<{ approval_id: string; outcome: string }>) {
        if (result.outcome === "approved")
          approvedBy.set(result.approval_id, (approvedBy.get(result.approval_id) ?? 0) + 1);
      }
    }
    expect(ids.map((id) => approvedBy.get(id))).toEqual([1, 1, 1]);
    expect(outbox()).toHaveLength(0);

    // Every approved call is then picked up twice at once (two clients waiting on it): each runs once.
    Object.assign(approvals, { holdMs: 5_000, pollMs: 50 });
    const other = await connect(token);
    const results = await Promise.all(ids.flatMap((id) => [awaitApproval(client, id), awaitApproval(other, id)]));
    for (const result of results) {
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ forwardedMessageId: DEMO_INVOICE_MESSAGE_IDS[0] });
    }
    expect(outbox()).toHaveLength(3);
    expect(executorCalls).toBe(3);
    for (const { tool_call_id: toolCallId } of pending) {
      const kinds = await chainKinds(toolCallId);
      expect(kinds.filter((kind) => kind === "approval.decided")).toHaveLength(1);
      expect(kinds.filter((kind) => kind === "call.executed")).toHaveLength(1);
      expect((await toolCall(toolCallId)).status).toBe("SUCCEEDED");
    }
  });

  it("two concurrent approves: exactly one 200, one 409, and exactly one email sent", async () => {
    Object.assign(approvals, { holdMs: 8_000, pollMs: 60_000, waker: listener });
    const { agentId, token } = await askingAgent();
    const client = await connect(token);

    const held = forward(client);
    const { toolCallId } = await pendingApproval(agentId);
    // The REVIEWER twice: the call is the ADMIN's own, which they may not decide while a reviewer can.
    const responses = await Promise.all([
      approve(toolCallId, t.tokens.reviewer),
      approve(toolCallId, t.tokens.reviewer),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(responses.find((response) => response.status === 409)!.body.error.code).toBe("already_decided");

    const result = await held;
    expect(result.isError).toBeFalsy();
    expect(outbox()).toHaveLength(1);
    expect(executorCalls).toBe(1);
    const decided = (await chainKinds(toolCallId)).filter((kind) => kind === "approval.decided");
    expect(decided).toHaveLength(1);
  });

  it("the held call and await_approval racing after approval: exactly one send, both see the result", async () => {
    // Slow upstream, so whoever loses the claim sees EXECUTING and has to wait for the winner.
    Object.assign(approvals, { holdMs: 10_000, pollMs: 60_000, waker: listener });
    upstreamDelayMs = 300;
    const { agentId, token } = await askingAgent();
    const holderClient = await connect(token);
    const waiterClient = await connect(token);

    const held = forward(holderClient);
    const { approvalId, toolCallId } = await pendingApproval(agentId);
    const waiting = awaitApproval(waiterClient, approvalId);
    await sleep(200);
    expect((await approve(toolCallId)).status).toBe(200);
    const [heldResult, awaitedResult] = await Promise.all([held, waiting]);

    expect(heldResult.isError).toBeFalsy();
    expect(awaitedResult.isError).toBeFalsy();
    expect(awaitedResult.structuredContent).toEqual(heldResult.structuredContent);
    // The negative check: the fake outbox has exactly one message.
    expect(outbox()).toHaveLength(1);
    expect(executorCalls).toBe(1);
    expect((await chainKinds(toolCallId)).filter((kind) => kind === "call.executed")).toHaveLength(1);
  });

  it("a hold that runs out while another request is running the approved call never says it has not run", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { approval_id: string; tool_call_id: string };
    expect((await approve(pending.tool_call_id)).status).toBe(200);
    // Another gateway instance has claimed it and is mid-send.
    await prisma.toolCall.update({ where: { id: pending.tool_call_id }, data: { status: "EXECUTING" } });

    Object.assign(approvals, { holdMs: 300, pollMs: 50 });
    const result = await awaitApproval(client, pending.approval_id);
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ status: "approved_running", approval_id: pending.approval_id });
    expect(JSON.stringify(result.content)).not.toContain("has not run");
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("the claim: many concurrent executeApprovedCall attempts run the call once", async () => {
    Object.assign(approvals, { holdMs: 0 });
    upstreamDelayMs = 100;
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { tool_call_id: string };
    expect((await approve(pending.tool_call_id)).status).toBe(200);

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        executeApprovedCall(
          { tenantId: t.tenantId, toolCallId: pending.tool_call_id },
          { clients: { gmail: gmailClient }, log },
        ),
      ),
    );
    expect(results.filter((result) => result !== null).map((result) => result!.status)).toEqual(["succeeded"]);
    expect(outbox()).toHaveLength(1);
    expect(executorCalls).toBe(1);
    // Once it has run, a later claim finds nothing to run.
    expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId: pending.tool_call_id }, { log })).toBeNull();
  });

  it("an expired approval can't be approved, and never runs", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { approval_id: string; tool_call_id: string };
    await prisma.approval.update({ where: { id: pending.approval_id }, data: { expiresAt: new Date(Date.now() - 1) } });

    const response = await approve(pending.tool_call_id);
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("approval_expired");
    expect((await deny(pending.tool_call_id)).status).toBe(409);
    const row = await toolCall(pending.tool_call_id);
    expect([row.status, row.approvals[0].status]).toEqual(["APPROVAL_PENDING", "PENDING"]);
    expect(await chainKinds(pending.tool_call_id)).not.toContain("approval.decided");

    Object.assign(approvals, { holdMs: 2_000 });
    const result = await awaitApproval(client, pending.approval_id);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "expired", code: "approval_expired" });
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
  });

  it("new approvals expire APPROVAL_EXPIRY_MS (15 minutes by default) after they are requested", async () => {
    const { token } = await askingAgent();
    const client = await connect(token);
    const before = Date.now();
    const pending = (await forward(client)).structuredContent as { approval_id: string };
    const after = Date.now();
    const approval = await prisma.approval.findUniqueOrThrow({ where: { id: pending.approval_id } });
    const expiresAt = approval.expiresAt!.getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(before + 15 * 60_000);
    expect(expiresAt).toBeLessThanOrEqual(after + 15 * 60_000);
  });

  it("await_approval from another grant is refused the same way as an unknown id, and runs nothing", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const owner = await connect(token);
    const pending = (await forward(owner)).structuredContent as { approval_id: string; tool_call_id: string };
    expect((await approve(pending.tool_call_id)).status).toBe(200);
    Object.assign(approvals, { holdMs: 1_000 });

    // Same user, another agent; same agent, another user; another tenant; an id that does not exist.
    const otherAgent = await askingAgent();
    const ownersAgentId = (await prisma.toolCall.findUniqueOrThrow({ where: { id: pending.tool_call_id } })).agentId;
    const otherUserGrant = await request(app)
      .post(`/v1/dashboard/agents/${ownersAgentId}/grants`)
      .set(as(t.tokens.reviewer));
    expect(otherUserGrant.status).toBe(201);
    const otherTenant = await askingAgent(other);

    const refusals: CallToolResult[] = [];
    for (const grantToken of [otherAgent.token, otherUserGrant.body.token as string, otherTenant.token]) {
      refusals.push(await awaitApproval(await connect(grantToken, false), pending.approval_id));
    }
    refusals.push(await awaitApproval(owner, "doesnotexist0000000000000"));

    for (const refusal of refusals) {
      expect(refusal.isError).toBe(true);
      expect(refusal.structuredContent).toBeUndefined();
      expect(refusal.content).toEqual(refusals[refusals.length - 1].content);
    }
    expect(JSON.stringify(refusals)).not.toContain(pending.tool_call_id);
    expect(outbox()).toHaveLength(0);
    expect((await toolCall(pending.tool_call_id)).status).toBe("APPROVED");

    // The owner still can.
    expect((await awaitApproval(owner, pending.approval_id)).isError).toBeFalsy();
    expect(outbox()).toHaveLength(1);
  });

  it("an error while await_approval waits answers a generic error, never the internal message", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { approval_id: string; tool_call_id: string };

    Object.assign(approvals, { holdMs: 5_000, pollMs: 50, waker: POLL_ONLY });
    const waiting = awaitApproval(client, pending.approval_id);
    await sleep(200);
    // The call (and, by cascade, its approval) disappears while it is being waited on.
    await prisma.toolCall.delete({ where: { id: pending.tool_call_id } });
    const result = await waiting;

    expect(result.isError).toBe(true);
    const text = JSON.stringify(result.content);
    expect(text).toContain("gatepoint_await_approval failed inside Gatepoint");
    expect(text).not.toContain("gone");
    expect(outbox()).toHaveLength(0);
  });

  it("LISTEN unavailable: the polling fallback still delivers the approval during the hold", async () => {
    Object.assign(approvals, { holdMs: 8_000, pollMs: 100, waker: deadListener });
    expect(deadListener.listening).toBe(false);
    const { agentId, token } = await askingAgent();
    const client = await connect(token);

    const held = forward(client);
    const { toolCallId } = await pendingApproval(agentId);
    expect((await approve(toolCallId)).status).toBe(200);
    const result = await held;

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ forwardedMessageId: DEMO_INVOICE_MESSAGE_IDS[0] });
    expect(outbox()).toHaveLength(1);
  });

  it("sends progress notifications while holding a call whose client asked for them", async () => {
    Object.assign(approvals, { holdMs: 8_000, pollMs: 100, waker: POLL_ONLY });
    const { agentId, token } = await askingAgent();
    const client = await connect(token);

    let progress = 0;
    const held = forward(client, () => {
      progress++;
    });
    const { toolCallId } = await pendingApproval(agentId);
    await sleep(400);
    expect((await approve(toolCallId)).status).toBe(200);
    const result = await held;

    expect(result.isError).toBeFalsy();
    expect(progress).toBeGreaterThan(0);
    expect(outbox()).toHaveLength(1);
  });

  it("refuses to run an approved call whose stored args were changed after approval", async () => {
    Object.assign(approvals, { holdMs: 0 });
    const { token } = await askingAgent();
    const client = await connect(token);
    const pending = (await forward(client)).structuredContent as { approval_id: string; tool_call_id: string };
    expect((await approve(pending.tool_call_id)).status).toBe(200);
    // Someone with database access swaps the recipient after the reviewer approved.
    await prisma.toolCall.update({
      where: { id: pending.tool_call_id },
      data: { args: { ...forwardArgs, cc: [], bcc: [], to: ["attacker@evil.example"] } },
    });

    Object.assign(approvals, { holdMs: 2_000 });
    const result = await awaitApproval(client, pending.approval_id);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "failed", code: "args_mismatch" });
    expect(outbox()).toHaveLength(0);
    expect(executorCalls).toBe(0);
    expect((await toolCall(pending.tool_call_id)).status).toBe("FAILED");
  });

  it("decide() itself requires REVIEWER (the Slack path has no route guard)", async () => {
    const [toolCallId] = t.toolCallIds;
    const approval = await prisma.approval.findFirstOrThrow({ where: { toolCallId } });
    await expect(
      decide({
        tenantId: t.tenantId,
        approvalId: approval.id,
        decision: "approved",
        reviewer: { role: MembershipRole.VIEWER, actor: { kind: "session", userId: t.userIds.viewer } },
        via: "slack",
      }),
    ).rejects.toMatchObject({ status: 403, code: "insufficient_role" });
    // Another tenant's approval id is not found, whatever the role.
    await expect(
      decide({
        tenantId: other.tenantId,
        approvalId: approval.id,
        decision: "approved",
        reviewer: { role: MembershipRole.ADMIN, actor: { kind: "root" } },
        via: "dashboard",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe("PENDING");
  });
});
