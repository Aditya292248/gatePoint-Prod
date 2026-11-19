// GET /v1/dashboard/home against a real Postgres: the 24-hour Allow / Ask / Block counts come from the
// decision log's policy.decided entries, and the agent list from the tenant's agents and tool calls.
//
// Negative cases: an entry older than 24 hours is not counted (nor is a call.requested entry, nor
// an unknown effect); another tenant's entries and agents never show up, and a tenant with no activity
// gets zeros and agents with no last activity; an unauthenticated request gets 401.
import { randomUUID } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";

const databaseUrl = useTestDatabase();

const { createApp } = await import("../../app");
const { createLogger } = await import("../../lib/logger");
const { appendDecisionNow } = await import("../../audit/chain");

const HOUR = 60 * 60 * 1000;

describe.skipIf(!databaseUrl)("GET /v1/dashboard/home (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const home = (token: string) => request(app).get("/v1/dashboard/home").set(as(token));

  const decided = (tenantId: string, effect: string) =>
    appendDecisionNow({
      tenantId,
      kind: "policy.decided",
      payload: { toolCallId: randomUUID(), phase: "request", effect },
    });

  /** Appends an entry as if it had been written `ago` ms ago (the chain stamps entries with the clock). */
  async function decidedAgo(tenantId: string, effect: string, ago: number) {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - ago });
    try {
      await decided(tenantId, effect);
    } finally {
      vi.useRealTimers();
    }
  }

  const callBy = (tenantId: string, agentId: string, createdAt: Date) =>
    prisma.toolCall.create({
      data: {
        tenantId,
        agentId,
        toolId: "gmail.search_messages",
        actionId: "gmail.search_messages",
        intent: "connector_action",
        args: {},
        argsHash: "0".repeat(64),
        status: "SUCCEEDED",
        createdAt,
      },
    });

  beforeAll(async () => {
    ({ prisma } = await import("../../prisma"));
    // No pending approvals in either tenant: only the rows each test adds.
    a = await seedTenant(prisma, "home-a", 0);
    b = await seedTenant(prisma, "home-b", 0);
  }, 60_000);

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("answers zeros and agents with no activity for a workspace nobody has used", async () => {
    const response = await home(a.tokens.viewer);

    expect(response.status).toBe(200);
    expect(response.body.last24h).toEqual({ allowed: 0, asked: 0, blocked: 0 });
    expect(response.body.agent_count).toBe(2);
    expect(response.body.agents).toEqual([
      { id: expect.any(String), name: a.agentName, last_active_at: null, requests_24h: 0 },
      { id: expect.any(String), name: expect.stringContaining("spare-home-a"), last_active_at: null, requests_24h: 0 },
    ]);
  });

  it("counts the last 24 hours of rule decisions by effect and nothing older", async () => {
    await Promise.all([
      decided(a.tenantId, "allow"),
      decided(a.tenantId, "allow"),
      decided(a.tenantId, "require_approval"),
      decided(a.tenantId, "deny"),
    ]);
    await decidedAgo(a.tenantId, "allow", 25 * HOUR);
    await decidedAgo(a.tenantId, "deny", 3 * 24 * HOUR);
    // Not a decision, and an effect the page does not know: neither is counted.
    await appendDecisionNow({ tenantId: a.tenantId, kind: "call.requested", payload: { toolCallId: randomUUID() } });
    await decided(a.tenantId, "something_new");

    const response = await home(a.tokens.viewer);

    expect(response.status).toBe(200);
    expect(response.body.last24h).toEqual({ allowed: 2, asked: 1, blocked: 1 });
  });

  it("never counts another workspace's decisions or shows its agents", async () => {
    await decided(b.tenantId, "deny");

    const response = await home(b.tokens.viewer);

    expect(response.status).toBe(200);
    expect(response.body.last24h).toEqual({ allowed: 0, asked: 0, blocked: 1 });
    const text = JSON.stringify(response.body);
    expect(text).not.toContain(a.agentId);
    expect(text).not.toContain(a.agentName);
  });

  it("lists agents by latest tool call with their calls of the last 24 hours, and never-active ones last", async () => {
    const now = Date.now();
    // The seeded agent: two calls today and one two days ago. The spare one: one call, an hour ago.
    await callBy(a.tenantId, a.agentId, new Date(now - 10 * 60 * 1000));
    await callBy(a.tenantId, a.agentId, new Date(now - 5 * HOUR));
    await callBy(a.tenantId, a.agentId, new Date(now - 48 * HOUR));
    await callBy(a.tenantId, a.spareAgentId, new Date(now - HOUR));
    const quiet = await prisma.agent.create({ data: { id: randomUUID(), tenantId: a.tenantId, name: null } });
    // Another workspace's calls never count for these agents.
    await callBy(b.tenantId, b.agentId, new Date(now - 60 * 1000));

    const response = await home(a.tokens.viewer);

    expect(response.status).toBe(200);
    const agents = response.body.agents as Array<{
      id: string;
      name: string;
      last_active_at: string | null;
      requests_24h: number;
    }>;
    expect(agents.map((agent) => agent.id)).toEqual([a.agentId, a.spareAgentId, quiet.id]);
    expect(agents[0].requests_24h).toBe(2);
    expect(new Date(agents[0].last_active_at as string).getTime()).toBeGreaterThan(now - 11 * 60 * 1000);
    expect(agents[1].requests_24h).toBe(1);
    expect(agents[2]).toMatchObject({ name: "Unnamed agent", last_active_at: null, requests_24h: 0 });
  });

  it("returns at most five agents and says how many there are", async () => {
    await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        prisma.agent.create({ data: { id: randomUUID(), tenantId: b.tenantId, name: `extra-${i}` } }),
      ),
    );

    const response = await home(b.tokens.viewer);

    expect(response.status).toBe(200);
    expect(response.body.agent_count).toBe(7);
    expect(response.body.agents).toHaveLength(5);
    // The one with a call comes first.
    expect(response.body.agents[0].id).toBe(b.agentId);
  });

  it("answers 401 without credentials", async () => {
    const response = await request(app).get("/v1/dashboard/home");

    expect(response.status).toBe(401);
  });
});
