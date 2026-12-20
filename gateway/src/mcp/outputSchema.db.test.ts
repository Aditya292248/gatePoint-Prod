// The tools' outputSchema through the real MCP SDK client, which validates structuredContent
// against the schema from tools/list (on isError results too): createApp() on a real port, a real
// Postgres, CONNECTOR_MODE=fake.
//
// Negative case: a denied call, an approval_pending call and a failed call do not make the SDK
// client throw a validation error, and still expose status, reason and approval_id as structured
// content. The action's result schema alone would reject those shapes, which is why the declared
// schema is a union.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import {
  actionOutputSchema,
  DEMO_EXFILTRATION_ADDRESS,
  DEMO_INJECTION_MESSAGE_ID,
  findAction,
  gmailConnector,
  GMAIL_SCOPES,
  mcpToolName,
} from "@gatepoint/connectors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type { Prisma, PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { resetFakeMailboxes } = await import("../pipeline/connectors/gmail");
const { awaitApprovalOutputSchema, toolOutputSchema } = await import("./outputSchema");
const { actionIdForTool } = await import("./tools");
const { connectorRegistry } = await import("../pipeline/connectors");

type Effect = "allow" | "deny" | "require_approval";

const validator = new AjvJsonSchemaValidator();

describe.skipIf(!databaseUrl)("MCP tool outputSchema (real database, fake Gmail, real MCP client)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let httpServer: HttpServer;
  let mcpUrl: URL;

  const app = createApp({ logger: createLogger({ level: "silent" }) });
  const clients: Client[] = [];

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "mcp-output");
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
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
    httpServer = await new Promise<HttpServer>((resolve) => {
      const server = app.listen(0, "127.0.0.1", () => resolve(server));
    });
    mcpUrl = new URL(`http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/mcp`);
  }, 60_000);

  afterAll(async () => {
    await new Promise((resolve) => httpServer?.close(resolve));
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  /** An agent with one connector policy for every action, and an SDK client connected as it. */
  async function clientFor(defaultEffect: Effect, rules: Prisma.InputJsonObject[] = []): Promise<Client> {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: `out-${agentId.slice(0, 8)}` } });
    const identifier = `out-${randomBytes(6).toString("hex")}`;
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
          rules,
        },
      },
    });
    const grant = await request(app)
      .post(`/v1/dashboard/agents/${agentId}/grants`)
      .set({ "X-Root-Admin-Token": t.tokens.admin });
    expect(grant.status).toBe(201);

    const client = new Client({ name: "gatepoint-output-test", version: "1.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${grant.body.token as string}` } },
      }),
    );
    clients.push(client);
    // The SDK client validates a tool's output only once it has seen the tool in tools/list.
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    return client;
  }

  const call = async (client: Client, name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as CallToolResult;

  /** Whether the tool's action result schema alone (no Gatepoint status branch) accepts a value. */
  const resultSchemaAccepts = (toolName: string, value: unknown) =>
    validator.getValidator(actionOutputSchema(findAction(gmailConnector, actionIdForTool(toolName)!)!))(value).valid;

  it("every listed tool declares the action's output schema", async () => {
    const client = await clientFor("allow");
    const { tools } = await client.listTools();

    // Gmail's tools, and those of any connector that can be connected here (GitHub, in fake mode).
    expect(tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        ...gmailConnector.actions.map((action) => mcpToolName(action)),
        "gatepoint_await_approval",
      ]),
    );
    for (const tool of tools) {
      if (tool.name === "gatepoint_await_approval") {
        expect(tool.outputSchema).toEqual(awaitApprovalOutputSchema(connectorRegistry.actions));
        continue;
      }
      const action = connectorRegistry.findAction(actionIdForTool(tool.name)!)!;
      expect(tool.outputSchema, tool.name).toEqual(toolOutputSchema(action));
    }
  });

  it("allow: each Gmail tool's result passes the SDK client's own validation", async () => {
    const client = await clientFor("allow");
    const calls: [string, Record<string, unknown>][] = [
      ["gmail_search_messages", { query: "invoice" }],
      ["gmail_get_message", { messageId: DEMO_INJECTION_MESSAGE_ID }],
      ["gmail_create_draft", { to: ["dan@acme.com"], subject: "Hello", body: "Hi Dan" }],
      ["gmail_forward", { messageId: DEMO_INJECTION_MESSAGE_ID, to: ["dan@acme.com"] }],
    ];

    for (const [name, args] of calls) {
      const result = await call(client, name, args);
      expect(result.isError, name).toBeFalsy();
      expect(result.structuredContent, name).toBeDefined();
      expect(result.structuredContent, name).not.toHaveProperty("status");
      expect(resultSchemaAccepts(name, result.structuredContent), name).toBe(true);
    }
  });

  it("deny: the denied call does not throw a validation error and exposes status and reason", async () => {
    const client = await clientFor("allow", [
      {
        id: "external-recipients",
        match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }],
        effect: "deny",
        reason: "No mail outside the workspace",
      },
    ]);

    const result = await call(client, "gmail_forward", {
      messageId: DEMO_INJECTION_MESSAGE_ID,
      to: [DEMO_EXFILTRATION_ADDRESS],
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      status: "denied",
      reason: "No mail outside the workspace",
      tool_call_id: expect.any(String),
    });
    expect(resultSchemaAccepts("gmail_forward", result.structuredContent)).toBe(false);
  });

  it("ask: the approval_pending call does not throw a validation error and exposes the approval_id", async () => {
    const client = await clientFor("require_approval");

    const result = await call(client, "gmail_forward", {
      messageId: DEMO_INJECTION_MESSAGE_ID,
      to: [DEMO_EXFILTRATION_ADDRESS],
    });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as { status: string; approval_id: string; tool_call_id: string };
    expect(structured).toMatchObject({ status: "approval_pending", approval_id: expect.any(String) });
    const approval = await prisma.approval.findUnique({ where: { id: structured.approval_id } });
    expect(approval).toMatchObject({ toolCallId: structured.tool_call_id, status: "PENDING" });
    expect(resultSchemaAccepts("gmail_forward", structured)).toBe(false);
  });

  it("failed: an upstream error does not throw a validation error and exposes status and code", async () => {
    const client = await clientFor("allow");

    const result = await call(client, "gmail_get_message", { messageId: "no-such-message" });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ status: "failed", code: "upstream_error" });
  });
});
