// PATCH /v1/dashboard/rules/:agentKey against a real Postgres: several cells of one row saved or
// reset in one transaction. Each cell is compiled, versioned and logged as PUT and DELETE do, and
// either every change lands or none does. Negative cases: VIEWER, REVIEWER and the root token are
// refused, a cookie session needs the CSRF header, tenant B cannot touch tenant A's agents, one bad
// change (custom cell, invalid condition, unknown action, a reset of the "*" row) changes nothing,
// and a batch for one row never writes another row: an agent's batch leaves "*" alone and the other
// way round.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  cleanupTenants,
  seedTenant,
  useTestDatabase,
  writeHandWrittenPolicy,
  ROOT_TOKEN,
  type SeededTenant,
} from "../../test/db";

const databaseUrl = useTestDatabase();

const EXTERNAL_ASK = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };

describe.skipIf(!databaseUrl)("PATCH /v1/dashboard/rules/:agentKey (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const patch = (agentKey: string, token: string, changes: unknown[]) =>
    request(app).patch(`/v1/dashboard/rules/${agentKey}`).set(as(token)).send({ changes });

  /** Every grid cell and enabled grid policy of tenant A, so a test can show nothing changed. */
  const snapshot = async () => ({
    cells: await prisma.ruleGridCell.findMany({
      where: { tenantId: a.tenantId },
      orderBy: [{ agentKey: "asc" }, { actionId: "asc" }],
      select: { agentKey: true, actionId: true, effect: true, conditions: true, custom: true },
    }),
    policies: await prisma.policy.findMany({
      where: { tenantId: a.tenantId, policyIdentifier: { startsWith: "grid:" }, isEnabled: true },
      orderBy: [{ policyIdentifier: "asc" }],
      select: { policyIdentifier: true, version: true },
    }),
    decisions: await prisma.decisionLog.count({ where: { tenantId: a.tenantId, kind: "rule.changed" } }),
  });

  const cellRow = (agentKey: string, actionId: string) =>
    prisma.ruleGridCell.findUnique({
      where: {
        cellKey: { layer: "ADMIN", subjectType: "ORG", subjectId: "*", tenantId: a.tenantId, agentKey, actionId },
      },
    });

  async function newAgent(name: string): Promise<string> {
    const agentId = randomUUID();
    await prisma.agent.create({ data: { id: agentId, tenantId: a.tenantId, name } });
    return agentId;
  }

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    const { seedGridDefaults } = await import("../../policies/gridCells");
    a = await seedTenant(prisma, "batch-a");
    b = await seedTenant(prisma, "batch-b");
    for (const tenant of [a, b]) {
      await prisma.$transaction((tx) => seedGridDefaults(tx, tenant.tenantId));
    }
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("refuses a VIEWER, a REVIEWER and the root token, and changes nothing", async () => {
    const agentId = await newAgent("batch-roles");
    const before = await snapshot();

    for (const headers of [
      as(a.tokens.viewer),
      as(a.tokens.reviewer),
      { ...as(ROOT_TOKEN), "X-Gatepoint-Tenant": a.tenantId },
    ]) {
      const response = await request(app)
        .patch(`/v1/dashboard/rules/${agentId}`)
        .set(headers)
        .send({ changes: [{ action_id: "gmail.forward", effect: "ALLOW" }] });
      expect(response.status, JSON.stringify(response.body)).toBe(403);
    }

    expect(await snapshot()).toEqual(before);
  });

  it("needs the CSRF header on a cookie session", async () => {
    const agentId = await newAgent("batch-csrf");
    const body = { changes: [{ action_id: "gmail.forward", effect: "BLOCK" }] };

    const without = await request(app)
      .patch(`/v1/dashboard/rules/${agentId}`)
      .set({ Cookie: `gp_session=${a.tokens.admin}` })
      .send(body);
    expect(without.status).toBe(403);
    expect(without.body.error.code).toBe("csrf_failed");
    expect(await cellRow(agentId, "gmail.forward")).toBeNull();

    const csrf = "batch-test-csrf";
    const withHeader = await request(app)
      .patch(`/v1/dashboard/rules/${agentId}`)
      .set({ Cookie: `gp_session=${a.tokens.admin}; gp_csrf=${csrf}`, "X-CSRF-Token": csrf })
      .send(body);
    expect(withHeader.status, JSON.stringify(withHeader.body)).toBe(200);
    expect(await cellRow(agentId, "gmail.forward")).toMatchObject({ effect: "BLOCK" });
  });

  it("saves several cells of an agent at once, each compiled, versioned and logged", async () => {
    const agentId = await newAgent("batch-save");
    const decisionsBefore = await prisma.decisionLog.count({ where: { tenantId: a.tenantId, kind: "rule.changed" } });

    const response = await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.search_messages", effect: "ALLOW" },
      { action_id: "gmail.create_draft", effect: "ALLOW", conditions: [EXTERNAL_ASK] },
      { action_id: "gmail.forward", effect: "ASK" },
    ]);

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body).toMatchObject({ agent_key: agentId, reset: [], unchanged: [] });
    expect(
      response.body.saved.map((cell: { action_id: string; effect: string; policy_version: number }) => [
        cell.action_id,
        cell.effect,
        cell.policy_version,
      ]),
    ).toEqual([
      ["gmail.search_messages", "ALLOW", 1],
      ["gmail.create_draft", "ALLOW", 1],
      ["gmail.forward", "ASK", 1],
    ]);
    expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ effect: "ALLOW", conditions: [EXTERNAL_ASK] });

    // One rule.changed per cell, and an audit log row each that says it came in a batch.
    expect(await prisma.decisionLog.count({ where: { tenantId: a.tenantId, kind: "rule.changed" } })).toBe(
      decisionsBefore + 3,
    );
    const audit = await prisma.auditLog.findMany({
      where: { tenantId: a.tenantId, agentId, eventType: "POLICY_UPDATED" },
      select: { metadata: true },
    });
    expect(audit).toHaveLength(3);
    expect(audit.every((row) => (row.metadata as { batch_size?: number }).batch_size === 3)).toBe(true);

    // The grid reads them back as the agent's own cells.
    const grid = await request(app).get("/v1/dashboard/rules").set(as(a.tokens.viewer));
    const own = grid.body.cells.filter(
      (cell: { agent_key: string; source: string }) => cell.agent_key === agentId && cell.source === "cell",
    );
    expect(own.map((cell: { action_id: string }) => cell.action_id).sort()).toEqual([
      "gmail.create_draft",
      "gmail.forward",
      "gmail.search_messages",
    ]);
  });

  it("resets an agent's own cells, and lists a reset of a cell it never had as unchanged", async () => {
    const agentId = await newAgent("batch-reset");
    await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.forward", effect: "ALLOW" },
      { action_id: "gmail.create_draft", effect: "BLOCK" },
    ]).expect(200);

    const response = await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.forward", reset: true },
      { action_id: "gmail.create_draft", effect: "ASK" },
      { action_id: "gmail.get_message", reset: true },
    ]);

    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.reset).toEqual([
      {
        agent_key: agentId,
        action_id: "gmail.forward",
        policy_id: `grid:${agentId}:gmail.forward`,
        disabled_version: 1,
      },
    ]);
    expect(response.body.unchanged).toEqual(["gmail.get_message"]);
    expect(await cellRow(agentId, "gmail.forward")).toBeNull();
    expect(await cellRow(agentId, "gmail.create_draft")).toMatchObject({ effect: "ASK" });
  });

  it("changes nothing when one cell of the batch is custom (409), even after earlier cells were saved", async () => {
    const agentId = await newAgent("batch-custom");
    await patch(agentId, a.tokens.admin, [{ action_id: "gmail.create_draft", effect: "ASK" }]).expect(200);
    const current = await prisma.policy.findFirstOrThrow({
      where: { tenantId: a.tenantId, policyIdentifier: `grid:${agentId}:gmail.create_draft`, isEnabled: true },
    });
    await writeHandWrittenPolicy(prisma, a.tenantId, {
      ...(current.policyJson as Record<string, unknown>),
      default_effect: "deny",
    });
    const before = await snapshot();

    // gmail.search_messages comes first and would be saved before the custom cell refuses.
    const response = await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.search_messages", effect: "BLOCK" },
      { action_id: "gmail.create_draft", effect: "ALLOW" },
    ]);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("custom_policy");
    expect(await snapshot()).toEqual(before);
    expect(await cellRow(agentId, "gmail.search_messages")).toBeNull();
  });

  it("validates every change before writing: an invalid condition or an unknown action changes nothing", async () => {
    const agentId = await newAgent("batch-validate");
    const before = await snapshot();

    const badCondition = await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.forward", effect: "BLOCK" },
      {
        action_id: "gmail.create_draft",
        effect: "ALLOW",
        conditions: [{ field: "args.subject", operator: "any_domain_in", value: ["acme.com"], effect: "ASK" }],
      },
    ]);
    expect(badCondition.status).toBe(400);
    expect(badCondition.body.error.code).toBe("invalid_condition");
    expect(badCondition.body.error.message).toMatch(/^gmail\.create_draft: /);

    const unknown = await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.forward", effect: "BLOCK" },
      { action_id: "gmail.burn_everything", effect: "ALLOW" },
    ]);
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("unknown_action");

    expect(await snapshot()).toEqual(before);
  });

  it("refuses an empty batch, a repeated action and unknown fields", async () => {
    const agentId = await newAgent("batch-shape");
    const before = await snapshot();

    for (const changes of [
      [],
      [
        { action_id: "gmail.forward", effect: "ALLOW" },
        { action_id: "gmail.forward", effect: "BLOCK" },
      ],
      [{ action_id: "gmail.forward", effect: "ALLOW", agent_key: "*" }],
      [{ action_id: "gmail.forward", reset: true, effect: "ALLOW" }],
    ]) {
      const response = await patch(agentId, a.tokens.admin, changes);
      expect(response.status, JSON.stringify(changes)).toBe(400);
    }

    expect(await snapshot()).toEqual(before);
  });

  it("saves the * row, and refuses to reset it without changing anything", async () => {
    const saved = await patch("*", a.tokens.admin, [
      { action_id: "gmail.create_draft", effect: "ASK" },
      { action_id: "gmail.forward", effect: "ASK", conditions: [] },
    ]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);

    const before = await snapshot();
    const reset = await patch("*", a.tokens.admin, [
      { action_id: "gmail.create_draft", effect: "BLOCK" },
      { action_id: "gmail.forward", reset: true },
    ]);
    expect(reset.status).toBe(400);
    expect(reset.body.error.code).toBe("cannot_clear_default");
    expect(await snapshot()).toEqual(before);
  });

  it("an agent's batch never writes the * row, and a * batch never writes an agent's cells", async () => {
    const agentId = await newAgent("batch-scope");
    const starBefore = await prisma.ruleGridCell.findMany({
      where: { tenantId: a.tenantId, agentKey: "*" },
      orderBy: { actionId: "asc" },
    });

    await patch(agentId, a.tokens.admin, [
      { action_id: "gmail.search_messages", effect: "BLOCK" },
      { action_id: "gmail.forward", effect: "ALLOW" },
    ]).expect(200);
    expect(
      await prisma.ruleGridCell.findMany({
        where: { tenantId: a.tenantId, agentKey: "*" },
        orderBy: { actionId: "asc" },
      }),
    ).toEqual(starBefore);

    const agentCells = await prisma.ruleGridCell.findMany({
      where: { tenantId: a.tenantId, agentKey: agentId },
      orderBy: { actionId: "asc" },
    });
    await patch("*", a.tokens.admin, [
      { action_id: "gmail.search_messages", effect: "ALLOW" },
      { action_id: "gmail.get_message", effect: "ALLOW" },
    ]).expect(200);
    expect(
      await prisma.ruleGridCell.findMany({
        where: { tenantId: a.tenantId, agentKey: agentId },
        orderBy: { actionId: "asc" },
      }),
    ).toEqual(agentCells);
    // The * batch added no cell for any agent that had none.
    expect(await cellRow(agentId, "gmail.get_message")).toBeNull();
  });

  it("does not let tenant B write tenant A's agent, and changes nothing", async () => {
    const agentId = await newAgent("batch-tenant");
    const before = await snapshot();

    const response = await patch(agentId, b.tokens.admin, [{ action_id: "gmail.forward", effect: "ALLOW" }]);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("agent_not_found");
    expect(await snapshot()).toEqual(before);
  });
});
