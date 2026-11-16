// Per-agent rate limits on MCP tool calls, so a looping agent (or a Code Mode script that calls
// tools in a loop) can't hammer Gmail or flood Gatepoint. The MCP tools/call handler asks
// checkToolCallRateLimit before executeAction; a refused call never reaches policy, the vault or
// the connector, and is not written to the hash-chained DecisionLog.
//
// Key: (tenantId, agentId, bucket). WRITE and DESTRUCTIVE actions use the "write" bucket, every
// other call the "read" bucket (config.ts, "Rate limits on MCP tool calls").
//
// Algorithm: GCRA, a token bucket stored as one timestamp. Each call moves the bucket's
// "full again at" time (fullAtMs) forward by one emission interval (60 s / perMinute); a call is
// allowed while that time stays within burst intervals of now. So an agent can make `burst`
// calls back to back, then one per interval, and a refused call costs nothing.
//
// Storage: Postgres, because the gateway is stateless and runs as several instances, so the
// limit must be shared. One row per key, changed by a single INSERT ... ON CONFLICT DO UPDATE
// ... WHERE, which is atomic under concurrency (the conflicting row is locked), and the clock is
// the database's, so instances with skewed clocks still agree. Rows whose fullAtMs has passed
// mean the same as no row and are swept now and then.
import type { RiskTier } from "@gatepoint/connectors";
import { Prisma } from "@prisma/client";

import type { ToolCallBucketLimit, ToolCallRateLimitsConfig } from "../config";
import type { Logger } from "../lib/logger";
import { CONNECTOR_MANIFESTS } from "../pipeline/executeAction";
import { prisma } from "../prisma";
import { logAuditEvent } from "../services/auditLog";

export type ToolCallBucket = "read" | "write";

/** At most one rate_limit.exceeded audit row per key in this window; the rest are counted. */
export const REFUSAL_AUDIT_WINDOW_MS = 60_000;
/** How often one gateway process sweeps old rows (the sweep is idempotent across instances). */
export const SWEEP_INTERVAL_MS = 10 * 60_000;

const WRITE_TIERS: ReadonlySet<RiskTier> = new Set<RiskTier>(["WRITE", "DESTRUCTIVE"]);

const RISK_TIER_BY_ACTION: ReadonlyMap<string, RiskTier> = new Map(
  CONNECTOR_MANIFESTS.flatMap((manifest) => manifest.actions.map((action) => [action.id, action.riskTier] as const)),
);

/** "write" for WRITE and DESTRUCTIVE actions; "read" for READ actions, unknown names and Gatepoint's own tools. */
export function bucketForAction(actionId: string): ToolCallBucket {
  const tier = RISK_TIER_BY_ACTION.get(actionId);
  return tier && WRITE_TIERS.has(tier) ? "write" : "read";
}

export interface RateLimitKey {
  tenantId: string;
  agentId: string;
  bucket: ToolCallBucket;
}

export type RateLimitDecision =
  | { allowed: true }
  | {
      allowed: false;
      /** Whole seconds until a call in this bucket would be allowed, at least 1. */
      retryAfterSeconds: number;
      /** This refusal should be written to the audit log (the first one in REFUSAL_AUDIT_WINDOW_MS). */
      auditDue: boolean;
      /** When auditDue: calls refused since the previous audit row for this key, this one included. */
      refusedCalls: number;
    };

/** The database clock in epoch ms, or `nowMs` when given (tests). Constant within one statement. */
function clockSql(nowMs: number | undefined): Prisma.Sql {
  return nowMs === undefined
    ? Prisma.sql`(EXTRACT(EPOCH FROM statement_timestamp()) * 1000)::bigint`
    : Prisma.sql`${BigInt(Math.floor(nowMs))}::bigint`;
}

/**
 * Takes one call from the key's bucket, or refuses it. `limit.perMinute` must be at least 1.
 * Two statements at most: the atomic upsert, and on refusal an update of the refusal counters.
 */
export async function takeToolCall(
  key: RateLimitKey,
  limit: ToolCallBucketLimit,
  nowMs?: number,
): Promise<RateLimitDecision> {
  const intervalMs = BigInt(Math.ceil(60_000 / limit.perMinute));
  const capacityMs = intervalMs * BigInt(Math.max(1, limit.burst));
  const now = clockSql(nowMs);

  const taken = await prisma.$queryRaw<{ fullAtMs: bigint }[]>`
    INSERT INTO "ToolCallRateLimit" ("tenantId", "agentId", "bucket", "fullAtMs")
    VALUES (${key.tenantId}, ${key.agentId}, ${key.bucket}, ${now} + ${intervalMs}::bigint)
    ON CONFLICT ("tenantId", "agentId", "bucket") DO UPDATE
      SET "fullAtMs" = GREATEST("ToolCallRateLimit"."fullAtMs", ${now}) + ${intervalMs}::bigint
      WHERE GREATEST("ToolCallRateLimit"."fullAtMs", ${now}) + ${intervalMs}::bigint - ${now} <= ${capacityMs}::bigint
    RETURNING "fullAtMs"`;
  if (taken.length > 0) return { allowed: true };

  // Refused. The row is locked FOR UPDATE so concurrent refusals count once each and only one of
  // them is due for an audit row.
  const refused = await prisma.$queryRaw<{ retryAfterMs: bigint; auditDue: boolean; refusedCalls: number }[]>`
    WITH previous AS (
      SELECT "fullAtMs", "refusedCalls", "refusalAuditedAtMs",
             ("refusalAuditedAtMs" IS NULL OR "refusalAuditedAtMs" <= ${now} - ${REFUSAL_AUDIT_WINDOW_MS}::bigint) AS "auditDue"
      FROM "ToolCallRateLimit"
      WHERE "tenantId" = ${key.tenantId} AND "agentId" = ${key.agentId} AND "bucket" = ${key.bucket}
      FOR UPDATE
    )
    UPDATE "ToolCallRateLimit" AS t
    SET "refusedCalls" = CASE WHEN previous."auditDue" THEN 0 ELSE previous."refusedCalls" + 1 END,
        "refusalAuditedAtMs" = CASE WHEN previous."auditDue" THEN ${now} ELSE previous."refusalAuditedAtMs" END
    FROM previous
    WHERE t."tenantId" = ${key.tenantId} AND t."agentId" = ${key.agentId} AND t."bucket" = ${key.bucket}
    RETURNING GREATEST(previous."fullAtMs", ${now}) + ${intervalMs}::bigint - ${now} - ${capacityMs}::bigint AS "retryAfterMs",
              previous."auditDue" AS "auditDue",
              previous."refusedCalls" + 1 AS "refusedCalls"`;

  // The row was swept between the two statements: the next call will be allowed.
  const row = refused[0] ?? { retryAfterMs: 0n, auditDue: true, refusedCalls: 1 };
  return {
    allowed: false,
    retryAfterSeconds: Math.max(1, Math.ceil(Number(row.retryAfterMs) / 1000)),
    auditDue: row.auditDue,
    refusedCalls: Number(row.refusedCalls),
  };
}

/** Deletes rows that are full again and past the audit window: they mean the same as no row. */
export async function sweepToolCallRateLimits(nowMs?: number): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM "ToolCallRateLimit"
    WHERE "fullAtMs" <= ${clockSql(nowMs)} - ${REFUSAL_AUDIT_WINDOW_MS}::bigint`;
}

let lastSweepAt = 0;

/** Sweeps at most once per SWEEP_INTERVAL_MS per process, in the background, on the calls' clock. */
function maybeSweep(log: Logger, nowMs: number | undefined): void {
  const now = Date.now();
  if (now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  void sweepToolCallRateLimits(nowMs).catch((error: unknown) =>
    log.warn({ err: error instanceof Error ? error.name : "unknown" }, "Could not sweep tool-call rate limits"),
  );
}

export interface ToolCallRateLimitOptions {
  /** Overrides RATE_LIMIT_{,WRITE_}TOOL_CALLS_* from config (tests). */
  limits?: ToolCallRateLimitsConfig;
  /** Epoch ms to use instead of the database clock (tests). */
  now?: () => number;
}

export interface RateLimitedCall {
  bucket: ToolCallBucket;
  retryAfterSeconds: number;
}

/**
 * Takes one call for this agent, or returns how long it must wait. A refusal is recorded in the
 * ops audit log as rate_limit.exceeded, at most once per REFUSAL_AUDIT_WINDOW_MS per key (with
 * how many calls were refused since the previous row). Throws when the database fails, which
 * the caller treats like any other internal error: the call does not run.
 */
export async function checkToolCallRateLimit(
  call: { tenantId: string; agentId: string; userId: string; actionId: string; toolName: string },
  limits: ToolCallRateLimitsConfig,
  options: { now?: () => number; log: Logger },
): Promise<RateLimitedCall | null> {
  const bucket = bucketForAction(call.actionId);
  const limit = limits[bucket];
  if (limit.perMinute === 0) return null;

  const nowMs = options.now?.();
  maybeSweep(options.log, nowMs);
  const decision = await takeToolCall({ tenantId: call.tenantId, agentId: call.agentId, bucket }, limit, nowMs);
  if (decision.allowed) return null;

  options.log.info(
    { bucket, actionId: call.actionId, retryAfterSeconds: decision.retryAfterSeconds },
    "MCP tool call rate limited",
  );
  if (decision.auditDue) {
    // Awaited so the row exists when the result is returned; logAuditEvent never throws.
    await logAuditEvent(
      "rate_limit.exceeded",
      {
        tenantId: call.tenantId,
        agentId: call.agentId,
        userId: call.userId,
        success: false,
        errorCode: "rate_limited",
        metadata: {
          scope: "mcp.tools_call",
          bucket,
          actionId: call.actionId,
          toolName: call.toolName,
          perMinute: limit.perMinute,
          burst: limit.burst,
          retryAfterSeconds: decision.retryAfterSeconds,
          refusedCalls: decision.refusedCalls,
        },
      },
      {},
    );
  }
  return { bucket, retryAfterSeconds: decision.retryAfterSeconds };
}
