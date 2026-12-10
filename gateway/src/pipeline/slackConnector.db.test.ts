// Slack through the gateway from its manifest alone (the connector kit): its "*" grid cells are
// seeded from its risk tiers, a Slack connection serves its tools, the rules API lists it with its
// connect flow, and its actions run on the manifest's fake, one per connection.
//
// Negative case: with "Only these channels" (#general) on slack.post_message, a post to #leadership,
// to the same channel by id, or to a DM is denied by policy and never reaches Slack; a post to
// #general goes through.
import { SLACK_DEMO_IDS, type FakeSlackClient } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("./executeAction");
const { saveGridCell } = await import("../policies/gridCells");
const { existingKitFake, resetKitFakes } = await import("./connectors/kit");
const { listToolsFor } = await import("../mcp/tools");
const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { presetCondition, slackConnector, findAction } = await import("@gatepoint/connectors");

const log = createLogger({ level: "silent" });

const SLACK_SCOPES = [
  "channels:history",
  "channels:read",
  "chat:write",
  "groups:history",
  "groups:read",
  "im:history",
  "im:read",
  "mpim:history",
  "mpim:read",
  "reactions:write",
  "search:read",
  "users:read",
];

describe.skipIf(!databaseUrl)("Slack from its manifest alone (real database, fake Slack)", () => {
  let prisma: PrismaClient;
  let t: SeededTenant;
  let slackConnectionId: string;

  const slack = () =>
    existingKitFake("slack", { tenantId: t.tenantId, connectionId: slackConnectionId }) as FakeSlackClient | undefined;
  const run = (actionId: string, args: Record<string, unknown>) =>
    executeAction({ tenantId: t.tenantId, agentId: t.agentId, userId: t.userIds.reviewer, actionId, args }, { log });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("../policies/gridCells");
    t = await seedTenant(prisma, "slack-kit");
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.reviewer,
        connectorId: "slack",
        externalAccountId: `${SLACK_DEMO_IDS.team}:${SLACK_DEMO_IDS.viewer}`,
        externalEmail: "Acme (Slack)",
        grantedScopes: SLACK_SCOPES,
      },
    });
    slackConnectionId = connection.id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => resetKitFakes());

  it("seeds Slack's grid by risk tier and lists it in the rules API with its connect flow", async () => {
    const cells = await prisma.ruleGridCell.findMany({
      where: { tenantId: t.tenantId, agentKey: "*", actionId: { startsWith: "slack." } },
      select: { actionId: true, effect: true },
    });
    expect(Object.fromEntries(cells.map((cell) => [cell.actionId, cell.effect]))).toEqual({
      "slack.list_channels": "ALLOW",
      "slack.read_history": "ALLOW",
      "slack.search_messages": "ALLOW",
      "slack.post_message": "ASK",
      "slack.reply_in_thread": "ASK",
      "slack.add_reaction": "ASK",
    });

    const app = createApp({ logger: log });
    const rules = await request(app).get("/v1/dashboard/rules").set("X-Root-Admin-Token", t.tokens.admin);
    expect(rules.status, JSON.stringify(rules.body)).toBe(200);
    expect(rules.body.connectors.find((c: { id: string }) => c.id === "slack")).toMatchObject({
      name: "Slack",
      connect: { provider: "slack", path: "/v1/connections/slack/start" },
    });
  });

  it("serves Slack's tools from a Slack connection and reads on the manifest's fake", async () => {
    const auth = {
      tenantId: t.tenantId,
      agentId: t.agentId,
      userId: t.userIds.reviewer,
      credential: { kind: "agent_grant" as const, id: "test" },
    };
    expect((await listToolsFor(auth)).map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["slack_list_channels", "slack_read_history", "slack_post_message"]),
    );

    const outcome = await run("slack.read_history", { channel: "#general" });
    expect(outcome).toMatchObject({ status: "succeeded" });
    const [call] = await prisma.toolCall.findMany({
      where: { tenantId: t.tenantId, actionId: "slack.read_history" },
      orderBy: { createdAt: "desc" },
      take: 1,
    });
    expect(call).toMatchObject({ status: "SUCCEEDED", connectionId: slackConnectionId });
    expect(slack()).toBeDefined();
  });

  it("NEGATIVE: Only these channels denies a post anywhere but #general, and nothing reaches Slack", async () => {
    const postMessage = findAction(slackConnector, "slack.post_message")!;
    const onlyGeneral = presetCondition(postMessage, "only_channels", { values: ["general"] });
    await prisma.$transaction((tx) =>
      saveGridCell(
        tx,
        {
          tenantId: t.tenantId,
          agentKey: "*",
          actionId: "slack.post_message",
          effect: "ALLOW",
          conditions: [onlyGeneral],
        },
        t.userIds.admin,
      ),
    );

    for (const channel of ["#leadership", SLACK_DEMO_IDS.leadership, SLACK_DEMO_IDS.vendorDm, "#acme-buildhelper"]) {
      const outcome = await run("slack.post_message", { channel, text: "Draft Q1 plan" });
      expect(outcome, channel).toMatchObject({ status: "denied", code: "policy_denied" });
    }
    // Denied before execute: no write on this connection's fake (it may not even exist yet).
    expect(slack()?.writes ?? []).toEqual([]);

    const allowed = await run("slack.post_message", { channel: "General", text: "Lunch is here" });
    expect(allowed).toMatchObject({ status: "succeeded" });
    expect(slack()!.writes).toEqual([
      expect.objectContaining({ kind: "post", channel: SLACK_DEMO_IDS.general, text: "Lunch is here" }),
    ]);

    const denied = await prisma.toolCall.findMany({
      where: { tenantId: t.tenantId, actionId: "slack.post_message", status: "DENIED" },
    });
    expect(denied).toHaveLength(4);
  });
});
