/**
 * The approval sweeper: a periodic job in every gateway instance that settles what nobody else will.
 *
 *   expiry  An Approval still PENDING after its expiresAt becomes DENIED with decidedVia SYSTEM
 *           ("expired" in the inbox), and its ToolCall APPROVAL_PENDING -> DENIED with errorCode
 *           approval_expired. The call never runs.
 *   stuck   A ToolCall still EXECUTING stuckAfterMs after it started is taken to have died with its
 *           gateway (execute.ts leaves the row EXECUTING if the process stops mid-call). It becomes
 *           OUTCOME_UNKNOWN and is never retried: Gmail send is not idempotent, so the email may or
 *           may not have gone out.
 *
 * Each change is one transaction: a status-conditioned UPDATE, the decision log entry
 * (approval.decided or call.outcome_unknown), and a pg_notify that wakes held calls once it commits.
 * The UPDATE is the same compare-and-set decide() and the execute claim use. Postgres serializes
 * writers on the row lock and re-checks the WHERE clause, so whoever changes the row first (a
 * reviewer, another instance's sweeper) wins, and everyone else sees 0 rows and writes nothing.
 * However many instances sweep at once, each change is made and logged exactly once.
 */
import { ApprovalDecidedVia, ApprovalKind, ApprovalStatus, ToolCallStatus, type Prisma } from "@prisma/client";

import { appendDecision, CHAIN_TX_OPTIONS } from "../audit/chain";
import type { Logger } from "../lib/logger";
import { prisma } from "../prisma";
import { APPROVAL_EXPIRED } from "./decide";
import { OUTCOME_UNKNOWN } from "./execute";
import { APPROVAL_CHANNEL } from "./listener";

/** Rows read per query; a sweep keeps going while batches come back full, up to MAX_BATCHES. */
const BATCH_SIZE = 100;
const MAX_BATCHES = 20;

export interface SweepOptions {
  /** A call EXECUTING for longer than this becomes OUTCOME_UNKNOWN (TOOL_CALL_STUCK_AFTER_MS). */
  stuckAfterMs: number;
  log: Logger;
  /** Only these tenants' rows. For tests, which share one database with other suites. */
  tenantIds?: readonly string[];
  batchSize?: number;
}

export interface SweepResult {
  /** Approvals this sweep expired. */
  expired: number;
  /** Calls this sweep marked OUTCOME_UNKNOWN. */
  outcomeUnknown: number;
}

const expiredApprovals = (now: Date) =>
  ({
    status: ApprovalStatus.PENDING,
    kind: ApprovalKind.PRE_EXECUTION,
    expiresAt: { lte: now },
  }) satisfies Prisma.ApprovalWhereInput;

// startedAt is set whenever a call goes EXECUTING; createdAt covers a row written without it.
const stuckCalls = (cutoff: Date) =>
  ({
    status: ToolCallStatus.EXECUTING,
    OR: [{ startedAt: { lte: cutoff } }, { startedAt: null, createdAt: { lte: cutoff } }],
  }) satisfies Prisma.ToolCallWhereInput;

/** One pass over expired approvals and stuck calls. Errors on one row are logged and skipped. */
export async function sweepOnce(options: SweepOptions): Promise<SweepResult> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - options.stuckAfterMs);
  const scope = options.tenantIds ? { tenantId: { in: [...options.tenantIds] } } : {};
  const batchSize = options.batchSize ?? BATCH_SIZE;

  const expired = await settle({
    batchSize,
    log: options.log,
    what: "approval",
    find: (skip) =>
      prisma.approval.findMany({
        where: { ...expiredApprovals(now), ...scope, id: { notIn: skip } },
        select: { id: true, tenantId: true },
        orderBy: { expiresAt: "asc" },
        take: batchSize,
      }),
    change: (row) => expireApproval(row, now),
  });
  const outcomeUnknown = await settle({
    batchSize,
    log: options.log,
    what: "tool call",
    find: (skip) =>
      prisma.toolCall.findMany({
        where: { ...stuckCalls(cutoff), ...scope, id: { notIn: skip } },
        select: { id: true, tenantId: true },
        orderBy: { createdAt: "asc" },
        take: batchSize,
      }),
    change: (row) => markOutcomeUnknown(row, now, cutoff, options.stuckAfterMs),
  });
  return { expired, outcomeUnknown };
}

interface Row {
  id: string;
  tenantId: string;
}

/** Runs `change` on every row `find` returns, batch by batch; returns how many it changed. */
async function settle(options: {
  batchSize: number;
  log: Logger;
  what: string;
  find: (skip: string[]) => Promise<Row[]>;
  change: (row: Row) => Promise<boolean>;
}): Promise<number> {
  let changed = 0;
  // Rows already tried in this sweep. A row someone else settled no longer matches anyway; this
  // keeps a row that keeps failing from being picked again in every batch.
  const tried: string[] = [];
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const rows = await options.find(tried);
    for (const row of rows) {
      tried.push(row.id);
      try {
        if (await options.change(row)) changed++;
      } catch (error) {
        options.log.error(
          { err: error instanceof Error ? error.name : "unknown", tenantId: row.tenantId, id: row.id },
          `Sweeping a ${options.what} failed; the next sweep retries it`,
        );
      }
    }
    if (rows.length < options.batchSize) break;
  }
  return changed;
}

/** PENDING past expiresAt -> DENIED (expired). False when someone else decided or expired it first. */
async function expireApproval(row: Row, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.approval.updateMany({
      where: { id: row.id, tenantId: row.tenantId, ...expiredApprovals(now) },
      data: { status: ApprovalStatus.DENIED, decidedVia: ApprovalDecidedVia.SYSTEM, decidedAt: now },
    });
    if (count === 0) return false;

    const approval = await tx.approval.findUniqueOrThrow({
      where: { id: row.id },
      select: { toolCallId: true, argsHash: true, expiresAt: true },
    });
    if (approval.toolCallId) {
      await tx.toolCall.updateMany({
        where: { id: approval.toolCallId, tenantId: row.tenantId, status: ToolCallStatus.APPROVAL_PENDING },
        data: {
          status: ToolCallStatus.DENIED,
          errorCode: APPROVAL_EXPIRED.code,
          errorMessage: APPROVAL_EXPIRED.message,
          completedAt: now,
        },
      });
    }
    await appendDecision(tx, {
      tenantId: row.tenantId,
      kind: "approval.decided",
      payload: {
        toolCallId: approval.toolCallId,
        approvalId: row.id,
        decision: "denied",
        reason: "expired",
        decidedVia: "system",
        actorKind: "system",
        decidedByUserId: null,
        argsHash: approval.argsHash,
        expiresAt: approval.expiresAt?.toISOString() ?? null,
      },
    });
    await tx.$executeRaw`SELECT pg_notify(${APPROVAL_CHANNEL}, ${row.id})`;
    return true;
  }, CHAIN_TX_OPTIONS);
}

/** EXECUTING since before `cutoff` -> OUTCOME_UNKNOWN. False when it finished (or was swept) first. */
async function markOutcomeUnknown(row: Row, now: Date, cutoff: Date, stuckAfterMs: number): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.toolCall.updateMany({
      where: { id: row.id, tenantId: row.tenantId, ...stuckCalls(cutoff) },
      data: {
        status: ToolCallStatus.OUTCOME_UNKNOWN,
        errorCode: OUTCOME_UNKNOWN.code,
        errorMessage: OUTCOME_UNKNOWN.message,
        completedAt: now,
      },
    });
    if (count === 0) return false;

    const call = await tx.toolCall.findUniqueOrThrow({
      where: { id: row.id },
      select: { actionId: true, toolId: true, startedAt: true, createdAt: true },
    });
    const approval = await tx.approval.findFirst({
      where: { toolCallId: row.id, tenantId: row.tenantId, kind: ApprovalKind.PRE_EXECUTION },
      select: { id: true },
    });
    await appendDecision(tx, {
      tenantId: row.tenantId,
      kind: "call.outcome_unknown",
      payload: {
        toolCallId: row.id,
        actionId: call.actionId ?? call.toolId,
        ...(approval ? { approvalId: approval.id } : {}),
        startedAt: (call.startedAt ?? call.createdAt).toISOString(),
        stuckAfterMs,
      },
    });
    // Whoever holds the call (tools/call, gatepoint_await_approval) waits on its approval.
    if (approval) await tx.$executeRaw`SELECT pg_notify(${APPROVAL_CHANNEL}, ${approval.id})`;
    return true;
  }, CHAIN_TX_OPTIONS);
}

export interface ApprovalSweeper {
  /** Stops scheduling sweeps and waits for one in progress to finish. */
  stop(): Promise<void>;
}

/**
 * Sweeps now and then every `intervalMs` after the previous sweep finished, so sweeps never
 * overlap within an instance. The timer does not keep the process alive.
 */
export function startApprovalSweeper(options: {
  intervalMs: number;
  stuckAfterMs: number;
  log: Logger;
}): ApprovalSweeper {
  const log = options.log.child({ component: "approval-sweeper" });
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;

  const schedule = (delayMs: number) => {
    timer = setTimeout(tick, delayMs);
    timer.unref();
  };
  function tick() {
    timer = null;
    running = sweepOnce({ stuckAfterMs: options.stuckAfterMs, log })
      .then(
        (result) => {
          if (result.expired > 0 || result.outcomeUnknown > 0) log.info(result, "Swept approvals and stuck calls");
        },
        (error: unknown) =>
          log.error({ err: error instanceof Error ? error.name : "unknown" }, "Approval sweep failed; retrying later"),
      )
      .finally(() => {
        running = null;
        if (!stopped) schedule(options.intervalMs);
      });
  }

  schedule(0);
  log.info({ intervalMs: options.intervalMs, stuckAfterMs: options.stuckAfterMs }, "Approval sweeper started");
  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      await running;
    },
  };
}
