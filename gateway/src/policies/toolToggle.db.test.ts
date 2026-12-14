// The tick on a tool's row in the web app (Tools → a tool's page) against a real Postgres. It adds
// no storage of its own: unticking saves that action's All agents cell as Block through PATCH
// /v1/dashboard/rules/* (the grid's save, compiled, versioned and logged), and ticking saves its
// tier default back. So an unticked tool is gone from an agent's MCP tools/list and a call to it is
// denied, and a re-ticked one is listed again with its default.
//
// Also: two tools of the same verb keep different rules, each decided on its own; a member who is
// not a workspace admin cannot change a tick (negative case).
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import { GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

describe.skipIf(!databaseUrl)("a tool's tick is its All agents grid cell (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let availableActionsFor: typeof import("../mcp/tools").availableActionsFor;
  let executeAction: typeof import("../pipeline/executeAction").executeAction;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const patch = (token: string, changes: unknown[]) =>
    request(app).patch("/v1/dashboard/rules/*").set(as(token)).send({ changes });

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    ({ availableActionsFor } = await import("../mcp/tools"));
    ({ executeAction } = await import("../pipeline/executeAction"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "tool-tick");
    // The grid must be all that applies: drop seedTenant's allow-everything policy.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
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
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `tick-${id.slice(0, 8)}` } });
    return id;
  }

  /** The action ids the agent's MCP tools/list shows, with each one's default effect. */
  async function listed(agentId: string): Promise<Record<string, string>> {
    const actions = await availableActionsFor({ tenantId: t.tenantId, agentId, userId: t.userIds.admin });
    return Object.fromEntries(
      actions.filter(({ connected }) => connected).map(({ action, policy }) => [action.id, policy.defaultEffect]),
    );
  }

  const effectOf = async (actionId: string) =>
    (
      await prisma.ruleGridCell.findUnique({
        where: {
          cellKey: {
            layer: "ADMIN",
            subjectType: "ORG",
            subjectId: "*",
            tenantId: t.tenantId,
            agentKey: "*",
            actionId,
          },
        },
      })
    )?.effect;

  it("unticking hides the tool from tools/list and denies a call; ticking brings back its tier default", async () => {
    const agentId = await newAgent();
    // Seeded: Forward is a WRITE, so it starts as Ask.
    expect((await listed(agentId))["gmail.forward"]).toBe("require_approval");

    const off = await patch(t.tokens.admin, [{ action_id: "gmail.forward", effect: "BLOCK", conditions: [] }]);
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(await effectOf("gmail.forward")).toBe("BLOCK");
    const after = await listed(agentId);
    expect(after).not.toHaveProperty("gmail.forward");
    // Only that tool: the other Gmail tools are still listed.
    expect(after).toHaveProperty("gmail.search_messages");
    expect(after).toHaveProperty("gmail.create_draft");
    const call = await executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "gmail.forward",
      args: { messageId: "m-1", to: ["finance@acme.com"] },
    });
    expect(call.status).toBe("denied");
    // The change is in the decision log, as any grid save is.
    expect(await prisma.decisionLog.count({ where: { tenantId: t.tenantId, kind: "rule.changed" } })).toBeGreaterThan(
      0,
    );

    const on = await patch(t.tokens.admin, [{ action_id: "gmail.forward", effect: "ASK", conditions: [] }]);
    expect(on.status).toBe(200);
    expect(await effectOf("gmail.forward")).toBe("ASK");
    expect((await listed(agentId))["gmail.forward"]).toBe("require_approval");
  });

  it("leaves an agent with its own rule alone: unticking the workspace default doesn't hide the tool from it", async () => {
    const withOwnRule = await newAgent();
    const followsDefault = await newAgent();
    const own = await request(app)
      .patch(`/v1/dashboard/rules/${withOwnRule}`)
      .set(as(t.tokens.admin))
      .send({ changes: [{ action_id: "gmail.create_draft", effect: "ALLOW", conditions: [] }] });
    expect(own.status, JSON.stringify(own.body)).toBe(200);

    const off = await patch(t.tokens.admin, [{ action_id: "gmail.create_draft", effect: "BLOCK", conditions: [] }]);
    expect(off.status).toBe(200);

    expect(await listed(followsDefault)).not.toHaveProperty("gmail.create_draft");
    expect((await listed(withOwnRule))["gmail.create_draft"]).toBe("allow");
  });

  it("keeps two tools of the same verb on different rules, and decides each on its own", async () => {
    const agentId = await newAgent();
    const saved = await patch(t.tokens.admin, [
      { action_id: "gmail.search_messages", effect: "ASK", conditions: [] },
      { action_id: "gmail.get_message", effect: "ALLOW", conditions: [] },
    ]);
    expect(saved.status).toBe(200);

    expect(await effectOf("gmail.search_messages")).toBe("ASK");
    expect(await effectOf("gmail.get_message")).toBe("ALLOW");
    const tools = await listed(agentId);
    expect(tools["gmail.search_messages"]).toBe("require_approval");
    expect(tools["gmail.get_message"]).toBe("allow");

    const search = await executeAction({
      tenantId: t.tenantId,
      agentId,
      userId: t.userIds.admin,
      actionId: "gmail.search_messages",
      args: { query: "invoice" },
    });
    expect(search.status).toBe("approval_pending");
  });

  it("refuses a member who is not a workspace admin, and changes nothing (negative case)", async () => {
    const before = await effectOf("gmail.create_draft");
    for (const token of [t.tokens.reviewer, t.tokens.viewer]) {
      const refused = await patch(token, [{ action_id: "gmail.create_draft", effect: "BLOCK", conditions: [] }]);
      expect(refused.status).toBe(403);
    }
    expect(await effectOf("gmail.create_draft")).toBe(before);
  });
});
