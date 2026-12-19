// The MCP server end to end: the real MCP SDK client over streamable HTTP against createApp() on a
// real port, a real Postgres, and CONNECTOR_MODE=fake (an in-memory demo mailbox per connection).
// Grants are created through the dashboard route, as a user would.
//
// tools/list does not depend on what the user has connected: MCP clients (claude.ai) fetch it once,
// when the connector is added. A user who has not connected GitHub yet still sees GitHub's tools (fake
// mode configures GitHub), and once they connect it, the same call works without listing again.
//
// Negative cases: a blocked tool is hidden and calling it anyway is denied with the executor never
// hit; an Ask call returns approval_pending without running; invalid arguments and unknown tools are
// refused with no ToolCall; calling GitHub before connecting it (or through an ERROR connection)
// answers connection_required with no ToolCall and no GitHub client built; Gmail's tools are not listed
// to a user without a Google connection, because no Google client is configured here;
// a missing, malformed, unknown, wrong-secret or revoked token, or one whose user left the tenant,
// gets 401; a tenant B grant never acts in tenant A; GET /mcp is 405; no token reaches the logs.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES } from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
process.env.WEB_APP_URL = "http://web.example.test";
// No Google client (whatever a local gateway/.env says), so Gmail is a provider nobody configured.
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { fakeGmailClientFactory, fakeGmailClientFor, resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
const { fakeGitHubClientFactory, resetFakeGitHubRepos } = await import("../pipeline/connectors/github");
const { FAKE_GITHUB_PERMISSIONS, permissionScopes } = await import("../connections/github");
const { generateAgentGrantToken } = await import("./grantTokens");

const ALL_GMAIL_SCOPES = [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send];
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

type Effect = "allow" | "deny" | "require_approval";

describe.skipIf(!databaseUrl)("MCP server (real database, fake Gmail, real MCP client)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;
  let httpServer: HttpServer;
  let mcpUrl: URL;
  let connectionId: string;

  // Everything the gateway logs, and every token issued, to check none reaches the log.
  const logLines: string[] = [];
  const issuedTokens: string[] = [];
  const logger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });

  // Counts how often the gateway asks for an upstream Gmail or GitHub client, i.e. runs an action
  // (or, for GitHub, reads what policy needs).
  let executorCalls = 0;
  let githubClientsBuilt = 0;
  const app = createApp({
    logger,
    connectorClients: {
      gmail: (ref, log) => {
        executorCalls++;
        return fakeGmailClientFactory(ref, log);
      },
      github: (ref, log) => {
        githubClientsBuilt++;
        return fakeGitHubClientFactory(ref, log);
      },
    },
  });

  const clients: Client[] = [];
  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "mcp");
    other = await seedTenant(prisma, "mcp-other");
    issuedTokens.push(t.grantToken, other.grantToken);
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: ALL_GMAIL_SCOPES,
      },
    });
    connectionId = connection.id;
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await new Promise((resolve) => httpServer?.close(resolve));
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
    resetFakeGitHubRepos();
    executorCalls = 0;
    githubClientsBuilt = 0;
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `mcp-${id.slice(0, 8)}` } });
    return id;
  }

  async function addPolicy(options: {
    tenantId?: string;
    agentId: string | null;
    toolId?: string;
    defaultEffect: Effect;
    rules?: Prisma.InputJsonObject[];
  }): Promise<void> {
    const tenantId = options.tenantId ?? t.tenantId;
    const identifier = `mcp-${randomBytes(6).toString("hex")}`;
    await prisma.policy.create({
      data: {
        tenantId,
        agentId: options.agentId,
        toolId: options.toolId ?? null,
        policyIdentifier: identifier,
        version: 1,
        name: identifier,
        schemaVersion: "2024-05-01",
        policyJson: {
          policy_id: identifier,
          schema_version: "2024-05-01",
          name: identifier,
          scope: {
            tenant_id: tenantId,
            agent_id: options.agentId ?? "*",
            tool_id: options.toolId ?? "*",
          },
          default_effect: options.defaultEffect,
          rules: options.rules ?? [],
        },
      },
    });
  }

  /** A grant for (user, agent) created through the dashboard, as that user. */
  async function grantFor(agentId: string, userToken = t.tokens.admin): Promise<string> {
    const response = await request(app)
      .post(`/v1/dashboard/agents/${agentId}/grants`)
      .set({ "X-Root-Admin-Token": userToken });
    expect(response.status).toBe(201);
    issuedTokens.push(response.body.token);
    return response.body.token as string;
  }

  async function connect(token: string): Promise<Client> {
    const client = new Client({ name: "gatepoint-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return (await client.callTool({ name, arguments: args })) as CallToolResult;
  }

  const textOf = (result: CallToolResult) =>
    result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");

  const toolCallsOf = (agentId: string) =>
    prisma.toolCall.findMany({ where: { agentId }, include: { approvals: true } });

  /** POST one JSON-RPC message with fetch, to see the raw HTTP answer. */
  function rawPost(headers: Record<string, string>, body: unknown = initializeRequest()) {
    return fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  function initializeRequest() {
    return {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "1" } },
    };
  }

  describe("initialize", () => {
    it("names the server and returns instructions about approvals and denials", async () => {
      const agentId = await newAgent();
      const client = await connect(await grantFor(agentId));

      expect(client.getServerVersion()?.name).toBe("gatepoint");
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toMatch(/email/i);
      expect(instructions).toContain("approval_pending");
      expect(instructions).toMatch(/tell the user .* instead of retrying/i);
      expect(instructions).toContain("http://web.example.test/connections");
    });
  });

  describe("tools/list", () => {
    it("lists the actions the agent's rules allow or ask for, hiding a Block", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      await addPolicy({ agentId, toolId: "gmail.forward", defaultEffect: "deny" });
      await addPolicy({ agentId, toolId: "gmail.create_draft", defaultEffect: "require_approval" });
      const client = await connect(await grantFor(agentId));

      const { tools } = await client.listTools();

      // GitHub's tools are listed too (see the connect-later tests below).
      expect(tools.map((tool) => tool.name).filter((name) => !name.startsWith("github_"))).toEqual([
        "gmail_search_messages",
        "gmail_get_message",
        "gmail_create_draft",
        "gatepoint_await_approval",
      ]);
      for (const tool of tools) {
        expect(tool.name).toMatch(TOOL_NAME);
        expect(tool.inputSchema.type).toBe("object");
        expect(tool.description).not.toMatch(/gmail\.[a-z_]+/);
      }
      const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
      expect(byName.gmail_search_messages.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(byName.gmail_search_messages.description).toContain("gmail_get_message");
      expect(byName.gmail_search_messages.inputSchema.properties).toHaveProperty("query");
      expect(byName.gmail_create_draft.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
      expect(byName.gmail_create_draft.description).toContain("approve");
      expect(byName.gmail_create_draft.inputSchema.required).toEqual(expect.arrayContaining(["to", "subject", "body"]));
      expect(byName.gatepoint_await_approval.inputSchema.required).toEqual(["approval_id"]);
      expect(byName.gatepoint_await_approval.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
    });

    it("lists a Block cell that has a rule which can still allow some calls", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "deny" });
      await addPolicy({
        agentId,
        toolId: "gmail.forward",
        defaultEffect: "deny",
        rules: [
          {
            id: "internal-only",
            match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: false }],
            effect: "allow",
          },
        ],
      });
      const client = await connect(await grantFor(agentId));

      expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual([
        "gmail_forward",
        "gatepoint_await_approval",
      ]);
    });

    it("lists nothing when no policy applies (default deny)", async () => {
      const agentId = await newAgent();
      const client = await connect(await grantFor(agentId));
      expect((await client.listTools()).tools).toEqual([]);
    });

    it("lists an unconfigured provider's actions only as far as the user's ACTIVE connection grants them", async () => {
      // The seeded grant belongs to the REVIEWER, whose Google connection has gmail.readonly only, and
      // no Google client is configured here, so the send-scope Gmail tools could never be connected.
      await addPolicy({ agentId: t.agentId, defaultEffect: "allow" });
      const client = await connect(t.grantToken);

      expect(
        (await client.listTools()).tools.map((tool) => tool.name).filter((name) => name.startsWith("gmail_")),
      ).toEqual(["gmail_search_messages", "gmail_get_message"]);
    });

    it("lists GitHub's tools before the user connects GitHub, minus a Block; a call says to connect first and runs nothing", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      await addPolicy({ agentId, toolId: "github.delete_branch", defaultEffect: "deny" });
      // The VIEWER has no connection at all.
      const client = await connect(await grantFor(agentId, t.tokens.viewer));

      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "github_list_repos",
          "github_get_file",
          "github_commit_file",
          "gatepoint_await_approval",
        ]),
      );
      expect(names).not.toContain("github_delete_branch");
      // Google is not configured here, so Gmail's tools stay out until a Google connection exists.
      expect(names.some((name) => name.startsWith("gmail_"))).toBe(false);

      const result = await call(client, "github_list_repos", {});
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("GitHub isn't connected for you yet.");
      expect(textOf(result)).toContain("http://web.example.test/connections");
      expect(result.structuredContent).toMatchObject({
        status: "connection_required",
        connectorId: "github",
        reason: "not_connected",
      });
      expect(githubClientsBuilt).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);

      // A tool that is not listed (no Google client) still answers connection_required by name.
      const gmail = await call(client, "gmail_search_messages", { query: "invoice" });
      expect(gmail.structuredContent).toMatchObject({ status: "connection_required", reason: "not_connected" });
      expect(executorCalls).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);
    });

    it("runs the same GitHub call once the user connects GitHub, without listing the tools again", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const client = await connect(await grantFor(agentId, t.tokens.viewer));
      expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("github_list_repos");

      // A connection in ERROR can't serve the call either.
      const connection = await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId: t.userIds.viewer,
          connectorId: "github",
          externalAccountId: `gh-${randomBytes(4).toString("hex")}`,
          externalEmail: "viewer-gh",
          grantedScopes: permissionScopes([FAKE_GITHUB_PERMISSIONS]),
          status: "ERROR",
        },
      });
      try {
        const broken = await call(client, "github_list_repos", {});
        expect(broken.isError).toBe(true);
        expect(broken.structuredContent).toMatchObject({ status: "connection_required", reason: "error" });
        expect(githubClientsBuilt).toBe(0);
        expect(await toolCallsOf(agentId)).toEqual([]);

        await prisma.connection.update({ where: { id: connection.id }, data: { status: "ACTIVE" } });
        const result = await call(client, "github_list_repos", {});
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toHaveProperty("repos");
        expect(githubClientsBuilt).toBeGreaterThan(0);
        expect(await toolCallsOf(agentId)).toEqual([expect.objectContaining({ status: "SUCCEEDED" })]);
      } finally {
        await prisma.connection.delete({ where: { id: connection.id } });
      }
    });
  });

  describe("tools/call", () => {
    it("allow: runs the action once against the fake mailbox and returns structured content", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const client = await connect(await grantFor(agentId));

      const result = await call(client, "gmail_search_messages", { query: "invoice" });

      expect(result.isError).toBeFalsy();
      const messages = (result.structuredContent as { messages: { id: string }[] }).messages;
      expect(messages.map((message) => message.id)).toContain(DEMO_INJECTION_MESSAGE_ID);
      expect(JSON.parse(textOf(result))).toEqual(result.structuredContent);
      expect(executorCalls).toBe(1);
      const calls = await toolCallsOf(agentId);
      expect(calls.map((c) => [c.status, c.actionId, c.userId, c.tenantId])).toEqual([
        ["SUCCEEDED", "gmail.search_messages", t.userIds.admin, t.tenantId],
      ]);
    });

    it("allow: an internal forward is sent exactly once", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const client = await connect(await grantFor(agentId));

      const result = await call(client, "gmail_forward", {
        messageId: DEMO_INJECTION_MESSAGE_ID,
        to: ["dan@acme.com"],
      });

      expect(result.isError).toBeFalsy();
      expect(executorCalls).toBe(1);
      expect(fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent).toHaveLength(1);
    });

    it("block: calling the hidden tool anyway is denied and the executor is never hit", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      await addPolicy({ agentId, toolId: "gmail.forward", defaultEffect: "deny" });
      const client = await connect(await grantFor(agentId));
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain("gmail_forward");

      const result = await call(client, "gmail_forward", {
        messageId: DEMO_INJECTION_MESSAGE_ID,
        to: ["x@evil.example"],
      });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/blocked/i);
      expect(textOf(result)).toMatch(/do not retry/i);
      expect(result.structuredContent).toMatchObject({ status: "denied" });
      // The status again as the text's last line, for clients that keep only an error's text.
      expect(textOf(result).split("\n").at(-1)).toBe(`gatepoint_status: ${JSON.stringify(result.structuredContent)}`);
      expect(executorCalls).toBe(0);
      expect(fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent).toHaveLength(0);
      expect((await toolCallsOf(agentId)).map((c) => c.status)).toEqual(["DENIED"]);
    });

    it("ask: returns approval_pending with the approval id, records the rows and runs nothing", async () => {
      const agentId = await newAgent();
      await addPolicy({
        agentId,
        toolId: "gmail.forward",
        defaultEffect: "allow",
        rules: [
          {
            id: "external-recipients",
            match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }],
            effect: "require_approval",
          },
        ],
      });
      const client = await connect(await grantFor(agentId));

      const result = await call(client, "gmail_forward", {
        messageId: DEMO_INJECTION_MESSAGE_ID,
        to: ["billing@evil-payments.com"],
      });

      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as { status: string; approval_id: string; tool_call_id: string };
      expect(structured.status).toBe("approval_pending");
      expect(textOf(result)).toContain(structured.approval_id);
      expect(executorCalls).toBe(0);
      expect(fakeGmailClientFor({ tenantId: t.tenantId, connectionId }).sent).toHaveLength(0);

      const [toolCall] = await toolCallsOf(agentId);
      expect(toolCall).toMatchObject({
        id: structured.tool_call_id,
        status: "APPROVAL_PENDING",
        userId: t.userIds.admin,
      });
      expect(toolCall.approvals.map((a) => [a.id, a.status])).toEqual([[structured.approval_id, "PENDING"]]);
    });

    it("invalid arguments: isError naming the bad fields, no ToolCall, nothing executed", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const client = await connect(await grantFor(agentId));

      const result = await call(client, "gmail_forward", { to: [], derived: { external_recipients: false } });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("invalid");
      expect(textOf(result)).toContain("messageId");
      expect(executorCalls).toBe(0);
      expect(await toolCallsOf(agentId)).toEqual([]);
      const audit = await prisma.auditLog.findMany({
        where: { tenantId: t.tenantId, agentId, eventType: { startsWith: "connector." } },
      });
      expect(audit.map((entry) => [entry.eventType, entry.errorCode])).toEqual([
        ["connector.action.rejected", "invalid_args"],
      ]);
    });

    it("an unknown tool: isError, audited, nothing executed", async () => {
      const agentId = await newAgent();
      await addPolicy({ agentId, defaultEffect: "allow" });
      const client = await connect(await grantFor(agentId));

      const result = await call(client, "gmail_delete_everything", {});

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain("no tool called gmail_delete_everything");
      expect(executorCalls).toBe(0);
      const audit = await prisma.auditLog.findMany({
        where: { tenantId: t.tenantId, agentId, eventType: { startsWith: "connector." } },
      });
      expect(audit.map((entry) => entry.errorCode)).toEqual(["unknown_action"]);
    });
  });

  describe("authentication", () => {
    it("answers 401 with a Bearer challenge and no error code when no token is sent", async () => {
      const response = await rawPost({});
      expect(response.status).toBe(401);
      const challenge = response.headers.get("www-authenticate") ?? "";
      expect(challenge).toMatch(/^Bearer /);
      expect(challenge).not.toContain("error=");
    });

    it.each([
      ["a malformed token", () => "Bearer not-a-gatepoint-token"],
      ["a well-formed unknown token", () => `Bearer ${generateAgentGrantToken().token}`],
      ["a known prefix with the wrong secret", () => `Bearer ${t.grantToken.slice(0, -4)}AAAA`],
      ["a non-Bearer scheme", () => `Basic ${t.grantToken}`],
    ])("answers 401 invalid_token for %s", async (_label, header) => {
      const response = await rawPost({ Authorization: header() });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate") ?? "").toMatch(/^Bearer /);
    });

    it("refuses the MCP client with a bad token", async () => {
      await expect(connect(generateAgentGrantToken().token)).rejects.toThrow();
    });

    it("stops accepting a token once its grant is revoked", async () => {
      const agentId = await newAgent();
      const token = await grantFor(agentId);
      expect((await rawPost({ Authorization: `Bearer ${token}` })).status).toBe(200);

      const [grant] = await prisma.agentUserGrant.findMany({ where: { agentId } });
      const revoke = await request(app).delete(`/v1/dashboard/agents/${agentId}/grants/${grant.id}`).set(admin());
      expect(revoke.status).toBe(200);

      const response = await rawPost({ Authorization: `Bearer ${token}` });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    });

    it("stops accepting a token once its user leaves the tenant", async () => {
      const agentId = await newAgent();
      const user = await prisma.portalUser.create({
        data: { email: `leaver-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "x" },
      });
      const membership = await prisma.tenantMembership.create({
        data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" },
      });
      const token = generateAgentGrantToken();
      issuedTokens.push(token.token);
      await prisma.agentUserGrant.create({
        data: {
          tenantId: t.tenantId,
          userId: user.id,
          membershipId: membership.id,
          agentId,
          tokenPrefix: token.tokenPrefix,
          tokenHash: token.tokenHash,
        },
      });
      expect((await rawPost({ Authorization: `Bearer ${token.token}` })).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: membership.id } });
      expect((await rawPost({ Authorization: `Bearer ${token.token}` })).status).toBe(401);
      await prisma.portalUser.delete({ where: { id: user.id } });
    });

    it("keeps refusing a token issued before its user was removed and added back", async () => {
      const { createPortalSession } = await import("../utils/session");
      const agentId = await newAgent();
      const user = await prisma.portalUser.create({
        data: { email: `readded-${randomBytes(4).toString("hex")}@example.test`, passwordHash: "x" },
      });
      const membership = await prisma.tenantMembership.create({
        data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" },
      });
      const { token: session } = await createPortalSession({ tenantId: t.tenantId, userId: user.id, role: "VIEWER" });
      const token = await grantFor(agentId, session);
      expect((await rawPost({ Authorization: `Bearer ${token}` })).status).toBe(200);

      await prisma.tenantMembership.delete({ where: { id: membership.id } });
      expect((await rawPost({ Authorization: `Bearer ${token}` })).status).toBe(401);

      await prisma.tenantMembership.create({ data: { tenantId: t.tenantId, userId: user.id, role: "VIEWER" } });
      expect((await rawPost({ Authorization: `Bearer ${token}` })).status).toBe(401);
      await prisma.portalUser.delete({ where: { id: user.id } });
    });

    it("answers GET and DELETE with 405 once authenticated", async () => {
      const headers = { Authorization: `Bearer ${t.grantToken}` };
      expect((await fetch(mcpUrl, { headers })).status).toBe(405);
      expect((await fetch(mcpUrl, { method: "DELETE", headers })).status).toBe(405);
      expect((await fetch(mcpUrl)).status).toBe(401);
    });

    it("answers a body that is not JSON with a JSON-RPC parse error", async () => {
      const response = await rawPost({ Authorization: `Bearer ${t.grantToken}` }, "{not json");
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ jsonrpc: "2.0", error: { code: -32700 } });
    });
  });

  describe("tenant isolation", () => {
    it("a tenant B grant acts only in tenant B, whatever tenant A's rules allow", async () => {
      // Tenant A allows everything for every agent; tenant B has no enabled policy (its
      // seeded allow policy is switched off).
      await prisma.policy.updateMany({ where: { tenantId: other.tenantId }, data: { isEnabled: false } });
      await addPolicy({ agentId: null, defaultEffect: "allow" });
      const client = await connect(other.grantToken);

      expect((await client.listTools()).tools).toEqual([]);
      const result = await call(client, "gmail_search_messages", { query: "invoice" });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ status: "denied" });
      expect(executorCalls).toBe(0);
      const calls = await prisma.toolCall.findMany({
        where: { agentId: other.agentId, actionId: "gmail.search_messages" },
      });
      expect(calls.map((c) => [c.tenantId, c.userId, c.status])).toEqual([
        [other.tenantId, other.userIds.reviewer, "DENIED"],
      ]);
      expect(await prisma.toolCall.count({ where: { tenantId: t.tenantId, agentId: other.agentId } })).toBe(0);
    });

    it("refuses a grant row that names tenant A with tenant B's agent or user", async () => {
      const crossAgent = generateAgentGrantToken();
      const crossUser = generateAgentGrantToken();
      issuedTokens.push(crossAgent.token, crossUser.token);
      const membershipOf = async (tenantId: string, userId: string) =>
        (await prisma.tenantMembership.findUniqueOrThrow({ where: { tenantId_userId: { tenantId, userId } } })).id;
      await prisma.agentUserGrant.createMany({
        data: [
          // Tenant A's user with tenant B's agent.
          {
            tenantId: t.tenantId,
            userId: t.userIds.admin,
            membershipId: await membershipOf(t.tenantId, t.userIds.admin),
            agentId: other.agentId,
            ...pick(crossAgent),
          },
          // Tenant A's agent with tenant B's user, who is not a member of tenant A (bound to their
          // membership in tenant B).
          {
            tenantId: t.tenantId,
            userId: other.userIds.admin,
            membershipId: await membershipOf(other.tenantId, other.userIds.admin),
            agentId: t.agentId,
            ...pick(crossUser),
          },
        ],
      });

      for (const token of [crossAgent.token, crossUser.token]) {
        expect((await rawPost({ Authorization: `Bearer ${token}` })).status).toBe(401);
      }
    });
  });

  // Runs last (vitest runs tests in a file in order): every request above went through `logger`.
  it("never writes a grant token to the logs or the audit log", async () => {
    const output = logLines.join("");
    expect(output.length).toBeGreaterThan(0);
    expect(output).toContain("/mcp");
    const audit = JSON.stringify(
      await prisma.auditLog.findMany({ where: { tenantId: { in: [t.tenantId, other.tenantId] } } }),
    );
    for (const token of issuedTokens) {
      const secret = token.slice("gp_agt_".length + 13);
      expect(output).not.toContain(secret);
      expect(audit).not.toContain(secret);
    }
  });
});

function pick(token: { tokenPrefix: string; tokenHash: string }) {
  return { tokenPrefix: token.tokenPrefix, tokenHash: token.tokenHash };
}
