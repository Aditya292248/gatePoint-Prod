// The per-agent tool-call rate limit against a real Postgres, with an injected clock: the GCRA
// arithmetic, the keys (agent, tenant, bucket), concurrency across "instances", the audit
// dedupe and the sweep. The MCP-level behaviour (the refused call never reaches executeAction)
// is in mcp/rateLimit.db.test.ts.
import { randomBytes } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";

const databaseUrl = useTestDatabase();

const { bucketForAction, checkToolCallRateLimit, REFUSAL_AUDIT_WINDOW_MS, sweepToolCallRateLimits, takeToolCall } =
  await import("./rateLimit");
const { createLogger } = await import("../lib/logger");

const T0 = Date.UTC(2026, 10, 15, 12, 0, 0);
// 60 per minute: one call per second, three back to back.
const LIMIT = { perMinute: 60, burst: 3 };

describe.skipIf(!databaseUrl)("tool-call rate limit (real database)", () => {
  let prisma: PrismaClient;
  const tenantIds: string[] = [];
  const log = createLogger({ level: "silent" });

  /** A fresh tenant id: no rows in ToolCallRateLimit or AuditLog yet. */
  const newTenant = () => {
    const id = `rl-${randomBytes(6).toString("hex")}`;
    tenantIds.push(id);
    return id;
  };

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.toolCallRateLimit.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.auditLog.deleteMany({ where: { tenantId: { in: tenantIds } } });
    await prisma.$disconnect();
  });

  it("puts WRITE and DESTRUCTIVE actions in the write bucket and everything else in the read bucket", () => {
    expect(bucketForAction("gmail.forward")).toBe("write");
    expect(bucketForAction("gmail.create_draft")).toBe("write");
    expect(bucketForAction("gmail.search_messages")).toBe("read");
    expect(bucketForAction("gmail.get_message")).toBe("read");
    expect(bucketForAction("gatepoint_await_approval")).toBe("read");
    expect(bucketForAction("no_such_tool")).toBe("read");
  });

  it("allows the burst, refuses the next call with the wait until one is allowed, and does not count the refusal", async () => {
    const key = { tenantId: newTenant(), agentId: "agent-a", bucket: "read" as const };

    for (let i = 0; i < LIMIT.burst; i++) {
      expect(await takeToolCall(key, LIMIT, T0), `call ${i + 1}`).toEqual({ allowed: true });
    }
    expect(await takeToolCall(key, LIMIT, T0)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });
    // Refusals do not push the wait further out.
    expect(await takeToolCall(key, LIMIT, T0 + 10)).toMatchObject({ allowed: false, retryAfterSeconds: 1 });

    const row = await prisma.toolCallRateLimit.findUniqueOrThrow({
      where: { tenantId_agentId_bucket: key },
    });
    expect(row.fullAtMs).toBe(BigInt(T0 + 3 * 1000));
  });

  it("refills: one call per interval after the burst, and the whole burst after a quiet period", async () => {
    const key = { tenantId: newTenant(), agentId: "agent-a", bucket: "read" as const };
    for (let i = 0; i < LIMIT.burst; i++) await takeToolCall(key, LIMIT, T0);
    expect((await takeToolCall(key, LIMIT, T0)).allowed).toBe(false);

    // One interval later, exactly one more call.
    expect(await takeToolCall(key, LIMIT, T0 + 1000)).toEqual({ allowed: true });
    expect((await takeToolCall(key, LIMIT, T0 + 1000)).allowed).toBe(false);

    // Long enough to be full again: the whole burst once more.
    const later = T0 + 60_000;
    for (let i = 0; i < LIMIT.burst; i++) {
      expect(await takeToolCall(key, LIMIT, later), `call ${i + 1} after the reset`).toEqual({ allowed: true });
    }
    expect((await takeToolCall(key, LIMIT, later)).allowed).toBe(false);
  });

  it("reports retry_after in whole seconds, rounded up, for slow buckets", async () => {
    const key = { tenantId: newTenant(), agentId: "agent-a", bucket: "write" as const };
    const slow = { perMinute: 10, burst: 1 }; // one call every 6 seconds
    expect((await takeToolCall(key, slow, T0)).allowed).toBe(true);
    expect(await takeToolCall(key, slow, T0 + 1500)).toMatchObject({ allowed: false, retryAfterSeconds: 5 });
    expect((await takeToolCall(key, slow, T0 + 6000)).allowed).toBe(true);
  });

  it("keeps separate limits per agent, per tenant and per bucket", async () => {
    const tenantA = newTenant();
    const tenantB = newTenant();
    const exhaust = async (key: { tenantId: string; agentId: string; bucket: "read" | "write" }) => {
      for (let i = 0; i < LIMIT.burst; i++) expect((await takeToolCall(key, LIMIT, T0)).allowed).toBe(true);
      expect((await takeToolCall(key, LIMIT, T0)).allowed).toBe(false);
    };

    await exhaust({ tenantId: tenantA, agentId: "agent-a", bucket: "read" });

    // Another agent of the same tenant, the same agent id in another tenant, and the same
    // agent's write bucket all still have their whole burst.
    await exhaust({ tenantId: tenantA, agentId: "agent-b", bucket: "read" });
    await exhaust({ tenantId: tenantB, agentId: "agent-a", bucket: "read" });
    await exhaust({ tenantId: tenantA, agentId: "agent-a", bucket: "write" });
  });

  it("is atomic under concurrency: parallel calls from many connections get exactly the burst", async () => {
    const key = { tenantId: newTenant(), agentId: "agent-a", bucket: "read" as const };
    const burst = { perMinute: 60, burst: 5 };

    const results = await Promise.all(Array.from({ length: 25 }, () => takeToolCall(key, burst, T0)));

    expect(results.filter((result) => result.allowed)).toHaveLength(5);
  });

  it("audits the first refusal per key and window, with how many were refused since the last row", async () => {
    const tenantId = newTenant();
    const limits = { read: { perMinute: 60, burst: 1 }, write: { perMinute: 60, burst: 1 } };
    let now = T0;
    const call = () =>
      checkToolCallRateLimit(
        {
          tenantId,
          agentId: "agent-a",
          userId: "user-1",
          actionId: "gmail.search_messages",
          toolName: "gmail_search_messages",
        },
        limits,
        { now: () => now, log },
      );

    expect(await call()).toBeNull();
    for (let i = 0; i < 5; i++) {
      expect(await call()).toEqual({ bucket: "read", retryAfterSeconds: 1 });
    }
    const audits = () =>
      prisma.auditLog.findMany({
        where: { tenantId, eventType: "rate_limit.exceeded" },
        orderBy: { timestamp: "asc" },
      });
    let rows = await audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agentId: "agent-a", userId: "user-1", success: false, errorCode: "rate_limited" });
    expect(rows[0].metadata).toMatchObject({
      scope: "mcp.tools_call",
      bucket: "read",
      actionId: "gmail.search_messages",
      perMinute: 60,
      burst: 1,
      retryAfterSeconds: 1,
      refusedCalls: 1,
    });

    // After the audit window, the next refusal writes a row counting the four that were not audited.
    now = T0 + REFUSAL_AUDIT_WINDOW_MS + 100;
    expect(await call()).toBeNull();
    expect(await call()).not.toBeNull();
    rows = await audits();
    expect(rows).toHaveLength(2);
    expect(rows[1].metadata).toMatchObject({ refusedCalls: 5 });
  });

  it("does nothing for a bucket whose perMinute is 0", async () => {
    const tenantId = newTenant();
    const limits = { read: { perMinute: 0, burst: 1 }, write: { perMinute: 1, burst: 1 } };
    for (let i = 0; i < 5; i++) {
      const result = await checkToolCallRateLimit(
        {
          tenantId,
          agentId: "agent-a",
          userId: "user-1",
          actionId: "gmail.get_message",
          toolName: "gmail_get_message",
        },
        limits,
        { now: () => T0, log },
      );
      expect(result).toBeNull();
    }
    expect(await prisma.toolCallRateLimit.count({ where: { tenantId } })).toBe(0);
  });

  it("sweeps rows that are full again and past the audit window, and keeps the others", async () => {
    const tenantId = newTenant();
    await takeToolCall({ tenantId, agentId: "old", bucket: "read" }, LIMIT, T0);
    await takeToolCall({ tenantId, agentId: "recent", bucket: "read" }, LIMIT, T0 + 2 * 60_000);

    await sweepToolCallRateLimits(T0 + 2 * 60_000);

    const left = await prisma.toolCallRateLimit.findMany({ where: { tenantId }, select: { agentId: true } });
    expect(left).toEqual([{ agentId: "recent" }]);
  });
});
