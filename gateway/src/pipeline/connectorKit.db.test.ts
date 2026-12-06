// The connector kit end to end: Google Calendar's package (merged, not wired into the gateway) is
// added to the registry the way a wiring PR would, by listing its manifest, with no gateway code of
// its own. It then runs through the same pipeline as Gmail:
// - its "*" grid cells are seeded from its risk tiers, though it ships no presets (read Allow,
//   create/update Ask, delete Block), and the rules API shows the same defaults;
// - one Google connection serves Gmail and Calendar, whichever scopes it was granted, with a broader
//   scope (calendar.events) covering a narrower one (calendar.events.readonly);
// - its actions run on the manifest's own fake, one per connection.
//
// Negative cases: a delete on a connector with no presets is refused end to end (tools/list hides
// it, tools/call is denied, the event is still there), and a Google connection granted only Gmail
// does not serve Calendar.
import type { AddressInfo } from "net";
import type { Server as HttpServer } from "http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  CALENDAR_DEMO_BOARD_MEETING_ID,
  CALENDAR_SCOPES,
  GMAIL_SCOPES,
  type FakeCalendarClient,
} from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

// Every module that reads the registry sees Gmail, GitHub and Calendar, registered from CONNECTORS
// plus Calendar's manifest exactly as the gateway registers its own list.
vi.mock("./connectors", async (importOriginal) => {
  const original = await importOriginal<typeof import("./connectors")>();
  const { CONNECTORS, calendarConnector } = await import("@gatepoint/connectors");
  const { createConnectorRegistry } = await import("./connectorRegistry");
  return {
    ...original,
    connectorRegistry: createConnectorRegistry(original.registrationsFor([...CONNECTORS, calendarConnector])),
  };
});

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("./executeAction");
const { executeApprovedCall } = await import("../approvals/execute");
const { decide } = await import("../approvals/decide");
const { saveGridCell } = await import("../policies/gridCells");
const { existingKitFake, resetKitFakes } = await import("./connectors/kit");
const { listToolsFor } = await import("../mcp/tools");
const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");

const log = createLogger({ level: "silent" });

describe.skipIf(!databaseUrl)(
  "the connector kit: Calendar from its manifest alone (real database, fake Calendar)",
  () => {
    let prisma: PrismaClient;
    let t: SeededTenant;
    let httpServer: HttpServer;
    let mcpUrl: URL;
    const clients: Client[] = [];

    const grant = (scopes: string[]) =>
      prisma.connection.update({ where: { id: t.connectionId }, data: { grantedScopes: scopes } });
    const auth = () => ({
      tenantId: t.tenantId,
      agentId: t.agentId,
      userId: t.userIds.reviewer,
      credential: { kind: "agent_grant" as const, id: "test" },
    });
    const calendar = () =>
      existingKitFake("calendar", { tenantId: t.tenantId, connectionId: t.connectionId }) as
        FakeCalendarClient | undefined;

    beforeAll(async () => {
      ({ prisma } = await import("../prisma"));
      const { seedGridDefaults } = await import("../policies/gridCells");
      t = await seedTenant(prisma, "kit");
      // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
      await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
      await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));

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

    beforeEach(async () => {
      resetKitFakes();
      // The REVIEWER's one Google account: Gmail read, and Calendar's full events scope only.
      await grant([GMAIL_SCOPES.readonly, CALENDAR_SCOPES.events]);
    });

    afterEach(async () => {
      await Promise.all(clients.splice(0).map((client) => client.close()));
    });

    async function mcpClient(): Promise<Client> {
      const client = new Client({ name: "gatepoint-kit-test", version: "1.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(mcpUrl, {
          requestInit: { headers: { Authorization: `Bearer ${t.grantToken}` } },
        }),
      );
      clients.push(client);
      return client;
    }

    it("seeds Calendar's grid by risk tier (it ships no presets) and leaves Gmail's and GitHub's as they were", async () => {
      const cells = await prisma.ruleGridCell.findMany({
        where: { tenantId: t.tenantId, agentKey: "*" },
        select: { actionId: true, effect: true, updatedByUserId: true },
      });
      const effects = Object.fromEntries(cells.map((cell) => [cell.actionId, cell.effect]));
      expect(effects).toMatchObject({
        "calendar.list_events": "ALLOW",
        "calendar.get_event": "ALLOW",
        "calendar.create_event": "ASK",
        "calendar.update_event": "ASK",
        "calendar.delete_event": "BLOCK",
        "gmail.search_messages": "ALLOW",
        "gmail.forward": "ASK",
        "github.commit_file": "ASK",
        "github.delete_branch": "BLOCK",
      });
      expect(new Set(cells.map((cell) => cell.updatedByUserId))).toEqual(new Set(["system"]));

      // The permissions panel shows the same defaults.
      const rules = await request(httpServer).get("/v1/dashboard/rules").set("X-Root-Admin-Token", t.tokens.admin);
      expect(rules.status, JSON.stringify(rules.body)).toBe(200);
      const defaults = Object.fromEntries(
        rules.body.actions.map((action: { id: string; default_effect: string }) => [action.id, action.default_effect]),
      );
      for (const [actionId, effect] of Object.entries(effects)) expect(defaults[actionId], actionId).toBe(effect);
      expect(rules.body.connectors.find((c: { id: string }) => c.id === "calendar")).toMatchObject({
        name: "Google Calendar",
        icon: "calendar",
        connect: { provider: "google", path: "/v1/connections/google/start" },
      });
    });

    it("one Google connection serves Gmail and Calendar; calendar.events covers calendar.events.readonly", async () => {
      const names = (await listToolsFor(auth())).map((tool) => tool.name);
      expect(names).toEqual(
        expect.arrayContaining([
          "gmail_search_messages",
          "calendar_list_events",
          "calendar_get_event",
          "calendar_create_event",
        ]),
      );
      // Blocked by its default, so the client never sees it.
      expect(names).not.toContain("calendar_delete_event");

      const outcome = await executeAction(
        {
          tenantId: t.tenantId,
          agentId: t.agentId,
          userId: t.userIds.reviewer,
          actionId: "calendar.list_events",
          args: {},
        },
        { log },
      );
      expect(outcome).toMatchObject({ status: "succeeded" });
      expect((outcome as { result: { events: unknown[] } }).result.events.length).toBeGreaterThan(0);
      const [call] = await prisma.toolCall.findMany({
        where: { tenantId: t.tenantId, actionId: "calendar.list_events" },
        orderBy: { createdAt: "desc" },
        take: 1,
      });
      expect(call).toMatchObject({ status: "SUCCEEDED", connectionId: t.connectionId });
      // It ran on the manifest's fake for this connection.
      expect(calendar()?.event(CALENDAR_DEMO_BOARD_MEETING_ID)).toBeDefined();

      const connections = await request(httpServer)
        .get("/v1/dashboard/connections")
        .set("X-Root-Admin-Token", t.tokens.admin);
      expect(connections.body.connections.find((c: { id: string }) => c.id === t.connectionId)).toMatchObject({
        provider: "google",
        connector_ids: ["gmail", "calendar"],
      });
    });

    it("NEGATIVE: a delete on a connector with no presets is refused end to end, and the event stays", async () => {
      // A read first, so this connection's fake calendar exists and the delete could reach it.
      const read = await executeAction(
        {
          tenantId: t.tenantId,
          agentId: t.agentId,
          userId: t.userIds.reviewer,
          actionId: "calendar.get_event",
          args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID },
        },
        { log },
      );
      expect(read).toMatchObject({ status: "succeeded" });
      const fake = calendar()!;
      expect(fake.event(CALENDAR_DEMO_BOARD_MEETING_ID)).toBeDefined();

      const client = await mcpClient();
      expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain("calendar_delete_event");

      const result = (await client.callTool({
        name: "calendar_delete_event",
        arguments: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID },
      })) as CallToolResult;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ status: "denied" });

      const outcome = await executeAction(
        {
          tenantId: t.tenantId,
          agentId: t.agentId,
          userId: t.userIds.reviewer,
          actionId: "calendar.delete_event",
          args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID },
        },
        { log },
      );
      expect(outcome).toMatchObject({ status: "denied", code: "policy_denied" });

      const calls = await prisma.toolCall.findMany({
        where: { tenantId: t.tenantId, actionId: "calendar.delete_event" },
      });
      expect(calls.length).toBeGreaterThanOrEqual(2);
      for (const call of calls) expect(call.status).toBe("DENIED");
      // Nothing reached the calendar: the event is still there, and no write was made.
      expect(calendar()).toBe(fake);
      expect(fake.event(CALENDAR_DEMO_BOARD_MEETING_ID)).toBeDefined();
      expect(fake.writes).toEqual([]);
    });

    // The re-check before an approved call runs uses the same scope test as picking the connection:
    // a broader granted scope covers the narrower one the action names.
    it.each([
      {
        name: "calendar.events covers calendar.get_event's calendar.events.readonly",
        actionId: "calendar.get_event",
        args: { eventId: CALENDAR_DEMO_BOARD_MEETING_ID },
        key: "google",
        scopes: [CALENDAR_SCOPES.events],
      },
      {
        name: "contents:write covers github.get_file's contents:read",
        actionId: "github.get_file",
        args: { repo: "acme/web", path: "README.md" },
        key: "github",
        scopes: ["metadata:read", "contents:write"],
      },
    ])("runs an approved read under a covering scope: $name", async ({ actionId, args, key, scopes }) => {
      const userId = t.userIds.admin;
      await prisma.connection.deleteMany({ where: { tenantId: t.tenantId, userId } });
      const connection = await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId,
          connectorId: key,
          externalAccountId: `acct-${actionId}`,
          externalEmail: "admin@acme.example.test",
          grantedScopes: scopes,
        },
      });
      await prisma.$transaction((tx) =>
        saveGridCell(tx, { tenantId: t.tenantId, agentKey: "*", actionId, effect: "ASK", conditions: [] }, userId),
      );
      try {
        const outcome = await executeAction(
          { tenantId: t.tenantId, agentId: t.agentId, userId, actionId, args },
          { log },
        );
        expect(outcome.status).toBe("approval_pending");
        if (outcome.status !== "approval_pending") return;
        await decide({
          tenantId: t.tenantId,
          approvalId: outcome.approvalId,
          decision: "approved",
          reviewer: { role: "ADMIN", actor: { kind: "session", userId } },
          via: "dashboard",
        });
        const ran = await executeApprovedCall({ tenantId: t.tenantId, toolCallId: outcome.toolCallId }, { log });
        expect(ran).toMatchObject({ status: "succeeded" });
        const call = await prisma.toolCall.findUniqueOrThrow({ where: { id: outcome.toolCallId } });
        expect(call).toMatchObject({ status: "SUCCEEDED", connectionId: connection.id });
      } finally {
        await prisma.$transaction((tx) =>
          saveGridCell(tx, { tenantId: t.tenantId, agentKey: "*", actionId, effect: "ALLOW", conditions: [] }, userId),
        );
      }
    });

    it("NEGATIVE: a Google connection granted only Gmail does not serve Calendar", async () => {
      await grant([GMAIL_SCOPES.readonly]);
      expect(
        (await listToolsFor(auth())).map((tool) => tool.name).filter((name) => name.startsWith("calendar_")),
      ).toEqual([]);
      await expect(
        executeAction(
          {
            tenantId: t.tenantId,
            agentId: t.agentId,
            userId: t.userIds.reviewer,
            actionId: "calendar.list_events",
            args: {},
          },
          { log },
        ),
      ).rejects.toMatchObject({
        code: "connection_required",
        details: { connectorId: "calendar", reason: "missing_scopes", missingScopes: [CALENDAR_SCOPES.eventsReadonly] },
      });
      expect(calendar()).toBeUndefined();
    });
  },
);
