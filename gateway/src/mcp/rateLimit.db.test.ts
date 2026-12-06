// Per-agent rate limits through /mcp: createApp() on a real port, a real Postgres, the fake
// Gmail client behind a counting factory, and the official MCP SDK client (which validates
// structuredContent against each tool's outputSchema, isError results included).
//
// Negative case: the call over the limit answers rate_limited with retry_after_seconds, and
// neither executeAction nor the Gmail client runs for it: no ToolCall row is written and the
// Gmail factory is not called.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES } from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { fakeGmailClientFactory, resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
type GmailClientFactory = import("../pipeline/connectors/gmail").GmailClientFactory;

const T0 = Date.UTC(2026, 10, 15, 12, 0, 0);
// Reads: two back to back, then one a second. Writes: one, then one every 6 seconds.
const LIMITS = { read: { perMinute: 60, burst: 2 }, write: { perMinute: 10, burst: 1 } };

const SEARCH = ["gmail_search_messages", { query: "invoice" }] as const;
const GET = ["gmail_get_message", { messageId: DEMO_INJECTION_MESSAGE_ID }] as const;
const DRAFT = ["gmail_create_draft", { to: ["dan@acme.com"], subject: "Hello", body: "Hi Dan" }] as const;

describe.skipIf(!databaseUrl)("MCP tool-call rate limits (real database, fake Gmail, real MCP client)", () => {
  let prisma: PrismaClient;
  const tenants: SeededTenant[] = [];
  let httpServer: HttpServer;
  let mcpUrl: URL;
  let now = T0;
  let gmailCalls = 0;

  const countingGmail: GmailClientFactory = (ref, log) => {
    gmailCalls += 1;
    return fakeGmailClientFactory(ref, log);
  };
  const app = createApp({
    logger: createLogger({ level: "silent" }),
    connectorClients: { gmail: countingGmail },
    mcpRateLimits: { limits: LIMITS, now: () => now },
  });
  const clients: Client[] = [];

  async function newTenant(label: string): Promise<SeededTenant> {
    const t = await seedTenant(prisma, label);
    tenants.push(t);
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });
    return t;
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    await newTenant("rl-a");
    await newTenant("rl-b");
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await new Promise((resolve) => httpServer?.close(resolve));
    if (prisma) {
      await cleanupTenants(
        prisma,
        tenants.map((t) => t.tenantId),
      );
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
    // Each test starts a minute after the previous one's clock, so every bucket is full again.
    now += 10 * 60_000;
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  /** A new agent in tenant `t` that may do everything, and an SDK client connected as it. */
  async function agentClient(t: SeededTenant): Promise<{ client: Client; agentId: string }> {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: `rl-${agentId.slice(0, 8)}` } });
    const identifier = `rl-${randomBytes(6).toString("hex")}`;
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
          default_effect: "allow",
          rules: [],
        },
      },
    });
    const grant = await request(app)
      .post(`/v1/dashboard/agents/${agentId}/grants`)
      .set({ "X-Root-Admin-Token": t.tokens.admin });
    expect(grant.status).toBe(201);

    const client = new Client({ name: "gatepoint-rate-limit-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${grant.body.token as string}` } },
      }),
    );
    clients.push(client);
    // The SDK client validates a tool's output only once it has seen the tool in tools/list.
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    return { client, agentId };
  }

  const call = async (client: Client, [name, args]: readonly [string, Record<string, unknown>]) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;

  const expectAllowed = (result: CallToolResult, label: string) => {
    expect(result.isError, label).toBeFalsy();
    expect(result.structuredContent, label).not.toHaveProperty("status");
  };

  const expectRateLimited = (result: CallToolResult, retryAfterSeconds: number) => {
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "rate_limited", retry_after_seconds: retryAfterSeconds });
    const text = (result.content as { type: string; text: string }[])[0].text;
    expect(text).toContain(`Rate limited by Gatepoint: try again in ${retryAfterSeconds} second`);
  };

  it("calls under the limit run normally", async () => {
    const { client } = await agentClient(tenants[0]);

    expectAllowed(await call(client, SEARCH), "first read");
    expectAllowed(await call(client, GET), "second read");
    expectAllowed(await call(client, DRAFT), "first write");
  });

  it("negative: the call over the limit is refused with rate_limited, and neither executeAction nor Gmail runs", async () => {
    const t = tenants[0];
    const { client, agentId } = await agentClient(t);
    expectAllowed(await call(client, SEARCH), "read 1");
    expectAllowed(await call(client, GET), "read 2");

    const toolCallsBefore = await prisma.toolCall.count({ where: { tenantId: t.tenantId, agentId } });
    const gmailCallsBefore = gmailCalls;

    // The SDK client validates structuredContent against the tool's outputSchema and would throw
    // -32602 here if rate_limited were not part of it.
    const refused = await call(client, SEARCH);

    expectRateLimited(refused, 1);
    expect(gmailCalls).toBe(gmailCallsBefore);
    expect(await prisma.toolCall.count({ where: { tenantId: t.tenantId, agentId } })).toBe(toolCallsBefore);
    // Recorded in the ops audit log, not the hash-chained DecisionLog.
    const audit = await prisma.auditLog.findFirst({
      where: { tenantId: t.tenantId, agentId, eventType: "rate_limit.exceeded" },
    });
    expect(audit).toMatchObject({ errorCode: "rate_limited", userId: t.userIds.admin });
    expect(audit?.metadata).toMatchObject({ bucket: "read", toolName: "gmail_search_messages" });
    const decisions = await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId } });
    expect(decisions.some((entry) => JSON.stringify(entry.payload).includes("rate_limit"))).toBe(false);
  });

  it("the window resets: after retry_after_seconds the agent can call again", async () => {
    const { client } = await agentClient(tenants[0]);
    expectAllowed(await call(client, SEARCH), "read 1");
    expectAllowed(await call(client, SEARCH), "read 2");
    expectRateLimited(await call(client, SEARCH), 1);

    now += 1000;
    expectAllowed(await call(client, SEARCH), "after one second");
    expectRateLimited(await call(client, SEARCH), 1);

    now += 60_000;
    expectAllowed(await call(client, SEARCH), "after a minute, 1");
    expectAllowed(await call(client, SEARCH), "after a minute, 2");
  });

  it("two agents of one tenant have independent limits", async () => {
    const a = await agentClient(tenants[0]);
    const b = await agentClient(tenants[0]);
    expectAllowed(await call(a.client, SEARCH), "a 1");
    expectAllowed(await call(a.client, SEARCH), "a 2");
    expectRateLimited(await call(a.client, SEARCH), 1);

    expectAllowed(await call(b.client, SEARCH), "b 1");
    expectAllowed(await call(b.client, SEARCH), "b 2");
  });

  // The same agent id in two tenants is covered in limits/rateLimit.db.test.ts (Agent ids are
  // globally unique, so it can't happen through /mcp).
  it("two tenants are isolated", async () => {
    const a = await agentClient(tenants[0]);
    expectAllowed(await call(a.client, SEARCH), "tenant a 1");
    expectAllowed(await call(a.client, SEARCH), "tenant a 2");
    expectRateLimited(await call(a.client, SEARCH), 1);

    const b = await agentClient(tenants[1]);
    expectAllowed(await call(b.client, SEARCH), "tenant b 1");
    expectAllowed(await call(b.client, SEARCH), "tenant b 2");
    expect(
      await prisma.toolCallRateLimit.findMany({ where: { agentId: b.agentId }, select: { tenantId: true } }),
    ).toEqual([{ tenantId: tenants[1].tenantId }]);
  });

  it("the write bucket is separate from the read bucket, and stricter", async () => {
    const { client } = await agentClient(tenants[0]);
    expectAllowed(await call(client, DRAFT), "write 1");
    // The write limit is one, then one every 6 seconds.
    expectRateLimited(await call(client, DRAFT), 6);

    // Reads still have their whole burst...
    expectAllowed(await call(client, SEARCH), "read 1");
    expectAllowed(await call(client, GET), "read 2");
    expectRateLimited(await call(client, GET), 1);

    // ...and an exhausted read bucket does not block writes.
    now += 6000;
    expectAllowed(await call(client, DRAFT), "write after 6 s");
  });
});
