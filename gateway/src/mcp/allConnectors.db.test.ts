// tools/list with every connector listed: an agent sees the tools of the connectors its user connected,
// and nothing of the others. The seeded tenant's user has one Google connection granted Gmail's read
// scope, so Notion, Linear, Outlook and the rest stay out of the list until their own connection exists.
//
// Negative cases: no Notion connection means no notion_* tool; a REVOKED Notion connection still means
// none; a Microsoft connection granted mail only shows Outlook Mail's tools, not Outlook Calendar's.
import { CONNECTORS, mcpToolName } from "@gatepoint/connectors";
import { ConnectionStatus, type PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const databaseUrl = useTestDatabase();

const { listToolsFor } = await import("./tools");
const { seedGridDefaults } = await import("../policies/gridCells");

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

  it("lists only the connected connector's tools: no Notion tools without a Notion connection", async () => {
    const listed = await names();
    expect(listed).toContain("gmail_search_messages");
    expect(listed.some((name) => name.startsWith("notion_"))).toBe(false);
    for (const manifest of CONNECTORS.filter((m) => m.id !== "gmail")) {
      for (const tool of toolsOf(manifest.id)) expect(listed, `${tool} without a connection`).not.toContain(tool);
    }
  });

  it("does not list Notion tools for a revoked Notion connection, and lists them once one is active", async () => {
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "notion",
        externalAccountId: "workspace-1:user-1",
        externalEmail: "priya@acme.com",
        grantedScopes: ["read_content", "insert_content", "update_content"],
        status: ConnectionStatus.REVOKED,
      },
    });
    expect((await names()).some((name) => name.startsWith("notion_"))).toBe(false);

    await prisma.connection.update({ where: { id: connection.id }, data: { status: ConnectionStatus.ACTIVE } });
    const listed = await names();
    expect(listed).toEqual(expect.arrayContaining(["notion_search", "notion_get_page", "notion_create_page"]));
    // Its destructive tool starts blocked, so the client never sees it.
    expect(listed).not.toContain("notion_archive_page");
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
