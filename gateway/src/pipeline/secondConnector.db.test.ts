// A second connector next to Gmail: the test-only "notes" connector (test/fakeNotesConnector.ts,
// an in-memory notebook per connection) is added to the connector registry, and runs through the
// same pipeline as Gmail with no change to it: MCP tools/list, executeAction with policy, the
// approval executor, and the connector's own upstream error mapping.
//
// Negative cases: a Block never builds the notes client; an Ask does not until it is approved; an
// unknown action id is refused with no ToolCall; a user with no notes connection, a REVOKED one,
// or one missing a scope is refused connection_required, and the action does not run.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { randomBytes, randomUUID } from "crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MembershipRole, type PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";
import { NOTES_SCOPES, NotesTimeoutError, notesState } from "../test/fakeNotesConnector";

// Every module that reads the registry sees Gmail and notes.
vi.mock("./connectors", async (importOriginal) => {
  const original = await importOriginal<typeof import("./connectors")>();
  const { createConnectorRegistry } = await import("./connectorRegistry");
  const { notesRegistration } = await import("../test/fakeNotesConnector");
  return {
    ...original,
    connectorRegistry: createConnectorRegistry([...original.connectorRegistry.connectors, notesRegistration]),
  };
});

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction, ExecuteActionError } = await import("./executeAction");
const { executeApprovedCall } = await import("../approvals/execute");
const { decide } = await import("../approvals/decide");
const { listToolsFor } = await import("../mcp/tools");
const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");

const log = createLogger({ level: "silent" });
const ALL_NOTES_SCOPES = [NOTES_SCOPES.read, NOTES_SCOPES.write];

describe.skipIf(!databaseUrl)("a second connector (real database, in-memory notes)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let notesConnectionId: string;
  let httpServer: HttpServer;
  let mcpUrl: URL;
  const clients: Client[] = [];

  // The REVIEWER has seedTenant's Gmail connection (gmail.readonly) and a notes connection with
  // every notes scope. The ADMIN and the VIEWER start with no connection.
  const connected = () => t.userIds.reviewer;

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "notes");
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: connected(),
        connectorId: "notes",
        externalAccountId: `notes-${randomBytes(4).toString("hex")}`,
        externalEmail: "reviewer@notes.example.test",
        grantedScopes: ALL_NOTES_SCOPES,
      },
    });
    notesConnectionId = connection.id;

    const app = createApp({ logger: log });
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
    notesState.reset();
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  /** A fresh agent whose only policy has this default effect for every action. */
  async function agentWith(defaultEffect: "allow" | "deny" | "require_approval"): Promise<string> {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: t.tenantId, name: `notes-${agentId.slice(0, 8)}` } });
    const identifier = `notes-${randomBytes(6).toString("hex")}`;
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

  const toolCallsOf = (agentId: string) => prisma.toolCall.findMany({ where: { tenantId: t.tenantId, agentId } });
  const notebook = () => notesState.notebookFor({ tenantId: t.tenantId, connectionId: notesConnectionId });
  const auth = (agentId: string, userId: string) => ({
    tenantId: t.tenantId,
    agentId,
    userId,
    credential: { kind: "agent_grant" as const, id: "test" },
  });

  describe("tools/list", () => {
    it("lists the notes tools next to Gmail's over MCP for a user connected to both", async () => {
      const client = new Client({ name: "gatepoint-test", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(mcpUrl, {
          requestInit: { headers: { Authorization: `Bearer ${t.grantToken}` } },
        }),
      );
      clients.push(client);

      const names = (await client.listTools()).tools.map((tool) => tool.name);
      expect(names).toEqual(expect.arrayContaining(["notes_list", "notes_delete", "gmail_search_messages"]));
      // Gmail's send-scope actions stay hidden: the Gmail connection has gmail.readonly only, and no
      // Google client is configured here to connect more.
      expect(names).not.toContain("gmail_forward");
      expect(notesState.clientsBuilt).toBe(0);
    });

    it("shows only the notes tools a notes connection has every scope for", async () => {
      const agentId = await agentWith("allow");
      const connection = await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId: t.userIds.admin,
          connectorId: "notes",
          externalAccountId: `notes-${randomBytes(4).toString("hex")}`,
          externalEmail: "admin@notes.example.test",
          grantedScopes: [NOTES_SCOPES.read],
        },
      });
      try {
        const tools = await listToolsFor(auth(agentId, t.userIds.admin));
        const notesTools = (listed: { name: string }[]) =>
          listed.map((tool) => tool.name).filter((name) => name.startsWith("notes_"));
        expect(notesTools(tools)).toEqual(["notes_list"]);
        // The notes connector has no connect flow, so a user without a notes connection sees none of it.
        expect(notesTools(await listToolsFor(auth(agentId, t.userIds.viewer)))).toEqual([]);
      } finally {
        await prisma.connection.delete({ where: { id: connection.id } });
      }
    });
  });

  describe("executeAction", () => {
    it("runs a notes action through the notes client under an allow policy", async () => {
      const agentId = await agentWith("allow");

      const outcome = await executeAction(
        { tenantId: t.tenantId, agentId, userId: connected(), actionId: "notes.list", args: {} },
        { log },
      );

      expect(outcome).toMatchObject({
        status: "succeeded",
        result: {
          notes: [
            { id: "n1", title: "Groceries" },
            { id: "n2", title: "Board meeting" },
          ],
        },
      });
      expect(notesState.clientsBuilt).toBe(1);
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "SUCCEEDED", actionId: "notes.list", connectionId: notesConnectionId });
    });

    it("enforces policy: a Block on a notes action never builds the notes client", async () => {
      const agentId = await agentWith("deny");

      const outcome = await executeAction(
        { tenantId: t.tenantId, agentId, userId: connected(), actionId: "notes.delete", args: { noteId: "n1" } },
        { log },
      );

      expect(outcome).toMatchObject({ status: "denied", phase: "request", code: "policy_denied" });
      expect(notesState.clientsBuilt).toBe(0);
      expect(notebook().notes.map((note) => note.id)).toEqual(["n1", "n2"]);
      const [call] = await toolCallsOf(agentId);
      expect(call).toMatchObject({ status: "DENIED", errorCode: "policy_denied" });
      // Derived facts come from the notes action's own derive().
      expect(call.evaluatedPayload).toMatchObject({ connector_id: "notes", derived: { note_id: "n1" } });
    });

    it("holds an Ask, then runs the approved call through the notes client exactly once", async () => {
      const agentId = await agentWith("require_approval");

      const outcome = await executeAction(
        { tenantId: t.tenantId, agentId, userId: connected(), actionId: "notes.delete", args: { noteId: "n1" } },
        { log },
      );
      expect(outcome.status).toBe("approval_pending");
      if (outcome.status !== "approval_pending") return;
      expect(notesState.clientsBuilt).toBe(0);

      await decide({
        tenantId: t.tenantId,
        approvalId: outcome.approvalId,
        decision: "approved",
        reviewer: { role: MembershipRole.ADMIN, actor: { kind: "session", userId: t.userIds.admin } },
        via: "dashboard",
      });
      const ran = await executeApprovedCall({ tenantId: t.tenantId, toolCallId: outcome.toolCallId }, { log });

      expect(ran).toMatchObject({ status: "succeeded", result: { deleted: "n1" } });
      expect(notebook().notes.map((note) => note.id)).toEqual(["n2"]);
      expect(await executeApprovedCall({ tenantId: t.tenantId, toolCallId: outcome.toolCallId }, { log })).toBeNull();
      expect(notesState.clientsBuilt).toBe(1);
    });

    it("maps the notes client's errors with the notes connector's own mapping", async () => {
      const agentId = await agentWith("allow");
      const run = () =>
        executeAction(
          { tenantId: t.tenantId, agentId, userId: connected(), actionId: "notes.list", args: {} },
          { log },
        );

      notebook().failWith = new NotesTimeoutError();
      expect(await run()).toMatchObject({ status: "failed", code: "upstream_timeout" });

      notebook().failWith = new Error("something unexpected");
      expect(await run()).toMatchObject({ status: "failed", code: "internal_error" });
    });

    it("refuses an unknown action id with no ToolCall and nothing run", async () => {
      const agentId = await agentWith("allow");

      const attempt = executeAction(
        { tenantId: t.tenantId, agentId, userId: connected(), actionId: "notes.archive", args: {} },
        { log },
      );

      await expect(attempt).rejects.toBeInstanceOf(ExecuteActionError);
      await expect(attempt).rejects.toMatchObject({ code: "unknown_action" });
      expect(await toolCallsOf(agentId)).toHaveLength(0);
      expect(notesState.clientsBuilt).toBe(0);
    });
  });

  describe("without an ACTIVE notes connection", () => {
    async function refusal(userId: string, actionId = "notes.list", args: object = {}) {
      const agentId = await agentWith("allow");
      const error = await executeAction({ tenantId: t.tenantId, agentId, userId, actionId, args }, { log }).then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(await toolCallsOf(agentId)).toHaveLength(0);
      expect(notesState.clientsBuilt).toBe(0);
      return error;
    }

    it("refuses a user with no notes connection, though an allow policy applies", async () => {
      expect(await refusal(t.userIds.viewer)).toMatchObject({
        code: "connection_required",
        details: { connectorId: "notes", reason: "not_connected" },
      });
    });

    it("refuses a user whose Gmail connection is ACTIVE but whose notes connection is REVOKED", async () => {
      // An ACTIVE connection of another connector, even one listing the notes scopes, does not count.
      const userId = t.userIds.admin;
      await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId,
          connectorId: "google",
          externalAccountId: `google-${randomBytes(4).toString("hex")}`,
          externalEmail: "admin@gmail.example.test",
          grantedScopes: ALL_NOTES_SCOPES,
        },
      });
      await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId,
          connectorId: "notes",
          externalAccountId: `notes-${randomBytes(4).toString("hex")}`,
          externalEmail: "admin@notes.example.test",
          grantedScopes: ALL_NOTES_SCOPES,
          status: "REVOKED",
        },
      });
      try {
        expect(await refusal(userId, "notes.delete", { noteId: "n1" })).toMatchObject({
          code: "connection_required",
          details: { connectorId: "notes", reason: "revoked" },
        });
      } finally {
        await prisma.connection.deleteMany({ where: { tenantId: t.tenantId, userId } });
      }
    });

    it("refuses a notes connection that lacks a scope the action needs", async () => {
      const userId = t.userIds.admin;
      await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId,
          connectorId: "notes",
          externalAccountId: `notes-${randomBytes(4).toString("hex")}`,
          externalEmail: "admin@notes.example.test",
          grantedScopes: [NOTES_SCOPES.read],
        },
      });
      try {
        expect(await refusal(userId, "notes.delete", { noteId: "n1" })).toMatchObject({
          code: "connection_required",
          details: { connectorId: "notes", reason: "missing_scopes", missingScopes: [NOTES_SCOPES.write] },
        });
      } finally {
        await prisma.connection.deleteMany({ where: { tenantId: t.tenantId, userId } });
      }
    });
  });
});
