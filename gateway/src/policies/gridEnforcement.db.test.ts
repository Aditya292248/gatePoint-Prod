// Grid cells decide real connector calls: cells saved through PUT /v1/dashboard/rules compile into
// policies that executeAction (the MCP tool path) evaluates. Real Postgres, CONNECTOR_MODE=fake.
//
// Negative cases: a WRITE action is held for approval by the seeded default, a "*" Block denies
// every agent without its own cell (and never reaches the mailbox), and a "*" condition that
// blocks external recipients still denies an agent whose own cell is Allow.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import { DEMO_INJECTION_MESSAGE_ID, GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../pipeline/executeAction");
const { resetFakeMailboxes } = await import("../pipeline/connectors/gmail");

const EXTERNAL = "billing@evil-payments.com";
const INTERNAL = "finance@acme.com";

describe.skipIf(!databaseUrl)("grid cells govern executeAction (real database, fake Gmail)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "grid-exec");
    await prisma.tenant.update({ where: { id: t.tenantId }, data: { verifiedDomains: ["acme.com"] } });
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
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

  beforeEach(() => {
    resetFakeMailboxes();
  });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `grid-exec-${id.slice(0, 8)}` } });
    return id;
  }

  async function saveCell(agentKey: string, actionId: string, body: object): Promise<void> {
    const response = await request(app).put(`/v1/dashboard/rules/${agentKey}/${actionId}`).set(admin()).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  }

  const call = (agentId: string, actionId: string, args: object) =>
    executeAction({ tenantId: t.tenantId, agentId, userId: t.userIds.admin, actionId, args });
  const forward = (agentId: string, to: string) =>
    call(agentId, "gmail.forward", { messageId: DEMO_INJECTION_MESSAGE_ID, to: [to] });

  it("applies the seeded risk-tier defaults: READ runs, WRITE waits for approval", async () => {
    const agentId = await newAgent();

    expect(await call(agentId, "gmail.search_messages", { query: "invoice" })).toMatchObject({ status: "succeeded" });
    expect(await forward(agentId, INTERNAL)).toMatchObject({ status: "approval_pending" });
  });

  it("a * Block denies every agent; an agent's own Allow overrides it", async () => {
    const blocked = await newAgent();
    const allowed = await newAgent();
    await saveCell("*", "gmail.forward", { effect: "BLOCK" });
    await saveCell(allowed, "gmail.forward", { effect: "ALLOW" });

    const denied = await forward(blocked, INTERNAL);
    expect(denied).toMatchObject({ status: "denied", phase: "request" });
    const deniedCall = await prisma.toolCall.findUniqueOrThrow({ where: { id: denied.toolCallId } });
    expect(deniedCall.status).not.toBe("SUCCEEDED");

    expect(await forward(allowed, INTERNAL)).toMatchObject({ status: "succeeded" });
  });

  it("a * condition still denies an agent whose own cell is Allow", async () => {
    const agentId = await newAgent();
    await saveCell("*", "gmail.forward", {
      effect: "ASK",
      conditions: [{ field: "derived.external_recipients", operator: "equals", value: true, effect: "BLOCK" }],
    });
    await saveCell(agentId, "gmail.forward", { effect: "ALLOW" });

    expect(await forward(agentId, EXTERNAL)).toMatchObject({ status: "denied" });
    expect(await forward(agentId, INTERNAL)).toMatchObject({ status: "succeeded" });
  });
});
