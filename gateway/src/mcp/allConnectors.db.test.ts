// tools/list with every connector registered. The list does not wait for the user's connections (MCP
// clients such as claude.ai fetch it once, when the connector is added): an agent sees the tools of
// every connector whose provider this gateway can connect, connected or not, and of any connector the
// user already holds an ACTIVE connection for. Here Notion is configured and nothing else is; the
// seeded user has one Google connection granted Gmail's read scope.
//
// Negative cases: no tool of an unconfigured provider (Linear, Outlook, ...) without a connection; a
// REVOKED Linear connection still means none; Notion's hard-blocked archive_page is never listed;
// calling a Notion tool before connecting Notion answers connection_required with no ToolCall and no
// Notion client built; a Microsoft connection granted mail only shows Outlook Mail's tools, not
// Outlook Calendar's.
import { randomBytes } from "crypto";
import { CONNECTORS, mcpToolName } from "@gatepoint/connectors";
import { ConnectionStatus, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROVIDER_SETUPS } from "../providers/setup";
import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

// Only Notion is configured, whatever a local gateway/.env says: every provider's variables are
// blanked, then Notion's client and a vault key (connecting stores a credential) are set.
process.env.CONNECTOR_MODE = "real";
for (const spec of Object.values(PROVIDER_SETUPS)) for (const field of spec.fields) process.env[field.env] = "";
process.env.NOTION_CLIENT_ID = "test-notion-client";
process.env.NOTION_CLIENT_SECRET = "test-notion-secret";
process.env.VAULT_KEK_V1 = randomBytes(32).toString("base64");
const databaseUrl = useTestDatabase();

const { listToolsFor } = await import("./tools");
const { seedGridDefaults } = await import("../policies/gridCells");
const { executeAction, ExecuteActionError } = await import("../pipeline/executeAction");

const toolsOf = (connectorId: string) =>
  CONNECTORS.find((manifest) => manifest.id === connectorId)!.actions.map((action) => mcpToolName(action));

describe.skipIf(!databaseUrl)("tools/list across every connector (real database)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;

  const auth = () => ({
    tenantId: t.tenantId,
    // The seed's spare agent has no policy of its own, so the workspace defaults decide for it.
    agentId: t.spareAgentId,
    userId: t.userIds.reviewer,
    credential: { kind: "agent_grant" as const, id: "test" },
  });
  const names = async () => (await listToolsFor(auth())).map((tool) => tool.name);

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    t = await seedTenant(prisma, "all-connectors");
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("lists a configured provider's tools before the user connects it, and no unconfigured one's", async () => {
    expect(await prisma.connection.count({ where: { tenantId: t.tenantId, connectorId: "notion" } })).toBe(0);
    const listed = await names();

    expect(listed).toEqual(expect.arrayContaining(["notion_search", "notion_get_page", "notion_create_page"]));
    // Its destructive tool starts blocked, so the client never sees it, connected or not.
    expect(listed).not.toContain("notion_archive_page");
    // Gmail: Google is not configured, so only what the user's connection grants.
    expect(listed).toContain("gmail_search_messages");
    expect(listed).not.toContain("gmail_forward");
    for (const manifest of CONNECTORS.filter((m) => m.id !== "gmail" && m.id !== "notion")) {
      for (const tool of toolsOf(manifest.id)) expect(listed, `${tool} without a connection`).not.toContain(tool);
    }
  });

  it("refuses a Notion call before Notion is connected: connection_required, no ToolCall, no Notion client", async () => {
    let clientsBuilt = 0;
    const attempt = executeAction(
      {
        tenantId: t.tenantId,
        agentId: t.spareAgentId,
        userId: t.userIds.reviewer,
        actionId: "notion.search",
        args: { query: "roadmap" },
      },
      {
        clients: {
          notion: () => {
            clientsBuilt++;
            throw new Error("no Notion client should be built");
          },
        },
      },
    );
    await expect(attempt).rejects.toBeInstanceOf(ExecuteActionError);
    await expect(attempt).rejects.toMatchObject({
      code: "connection_required",
      message: "Notion isn't connected for you yet.",
      details: { connectorId: "notion", reason: "not_connected" },
    });
    expect(clientsBuilt).toBe(0);
    expect(await prisma.toolCall.count({ where: { tenantId: t.tenantId, actionId: "notion.search" } })).toBe(0);
  });

  it("lists an unconfigured provider's tools only once the user holds an ACTIVE connection for it", async () => {
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "linear",
        externalAccountId: "linear-user-1",
        externalEmail: "priya@acme.com",
        grantedScopes: ["read"],
        status: ConnectionStatus.REVOKED,
      },
    });
    expect((await names()).some((name) => name.startsWith("linear_"))).toBe(false);

    await prisma.connection.update({ where: { id: connection.id }, data: { status: ConnectionStatus.ACTIVE } });
    const listed = await names();
    expect(listed).toEqual(expect.arrayContaining(["linear_search_issues", "linear_get_issue"]));
    // Granted read only, and Linear can't be connected here, so its write tools stay out.
    expect(listed).not.toContain("linear_create_issue");
  });

  it("serves only the Microsoft connector whose permissions the connection was granted", async () => {
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "microsoft",
        externalAccountId: "ms-user-1",
        externalEmail: "priya@acme.com",
        grantedScopes: ["offline_access", "User.Read", "Mail.Read"],
      },
    });
    const listed = await names();
    expect(listed).toContain("outlook_mail_search_messages");
    expect(listed.some((name) => name.startsWith("outlook_calendar_"))).toBe(false);
  });
});
