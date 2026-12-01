/**
 * Holding an MCP request while a reviewer decides: used by tools/call right after an Ask
 * decision, and by gatepoint_await_approval.
 *
 * The holder re-reads the approval and its call whenever it is woken (LISTEN, listener.ts) and
 * every APPROVAL_POLL_MS while LISTEN is unavailable, until the hold runs out:
 *   APPROVAL_PENDING  keep waiting; once expiresAt has passed, report it expired, as the
 *                     sweeper (sweeper.ts) will record it
 *   APPROVED          try to claim and run it (execute.ts); if someone else got the claim,
 *                     keep waiting for their outcome
 *   EXECUTING         keep waiting: someone else is running it
 *   anything final    report the stored outcome
 * A caller that went away (signal) stops waiting before it claims anything, never after: a
 * claimed call always runs to completion and records its outcome.
 */
import { ApprovalStatus, ToolCallStatus } from "@prisma/client";

import type { Logger } from "../lib/logger";
import type { ClientFactoryOverrides } from "../pipeline/connectorRegistry";
import { prisma } from "../prisma";
import { APPROVAL_EXPIRED } from "./decide";
import { executeApprovedCall, storedOutcome, type HeldOutcome } from "./execute";
import type { ApprovalWaker } from "./listener";

/** While LISTEN works, the holder still re-reads this often, in case a notification was lost. */
const LISTENING_REREAD_MS = 10_000;
/** The longest gap between progress notifications. */
const PROGRESS_INTERVAL_MS = 5_000;

export interface HoldOptions {
  holdMs: number;
  pollMs: number;
  waker: ApprovalWaker;
  /** Aborted when the caller is gone: stop waiting (but never abandon a claimed call). */
  signal?: AbortSignal;
  /** Called while waiting, with the time waited so far (MCP progress notifications). */
  onProgress?: (elapsedMs: number) => Promise<void> | void;
  /** Overrides the CONNECTOR_MODE client of these connectors, by connector id (tests). */
  clients?: ClientFactoryOverrides;
  log: Logger;
}

export interface HoldTarget {
  tenantId: string;
  approvalId: string;
}

/**
 * The call's final outcome, or, when the hold ran out first, whether it had already been approved
 * (APPROVED or EXECUTING: it may be running right now, so it must not be reported as "not run").
 */
export type HoldResult = { outcome: HeldOutcome } | { outcome: null; approved: boolean };

export async function holdForOutcome(target: HoldTarget, options: HoldOptions): Promise<HoldResult> {
  const startedAt = Date.now();
  const deadline = startedAt + options.holdMs;
  let woken: boolean;
  const seen = { approved: false };
  let wakeSleeper: (() => void) | null = null;
  const unsubscribe = options.waker.subscribe(target.approvalId, () => {
    woken = true;
    wakeSleeper?.();
  });

  try {
    for (;;) {
      woken = false;
      const outcome = await check(target, options, seen);
      if (outcome) return { outcome };

      const remaining = deadline - Date.now();
      if (remaining <= 0 || options.signal?.aborted) return { outcome: null, approved: seen.approved };
      if (!woken) {
        let interval = options.waker.listening ? Math.max(options.pollMs, LISTENING_REREAD_MS) : options.pollMs;
        if (options.onProgress) interval = Math.min(interval, PROGRESS_INTERVAL_MS);
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            options.signal?.removeEventListener("abort", done);
            wakeSleeper = null;
            resolve();
          };
          const timer = setTimeout(done, Math.min(remaining, interval));
          options.signal?.addEventListener("abort", done);
          wakeSleeper = done;
        });
      }
      if (options.signal?.aborted) return { outcome: null, approved: seen.approved };
      await options.onProgress?.(Date.now() - startedAt);
    }
  } finally {
    unsubscribe();
  }
}

async function check(
  target: HoldTarget,
  options: HoldOptions,
  seen: { approved: boolean },
): Promise<HeldOutcome | null> {
  const approval = await prisma.approval.findFirst({
    where: { id: target.approvalId, tenantId: target.tenantId },
    select: {
      status: true,
      expiresAt: true,
      toolCall: {
        select: {
          id: true,
          tenantId: true,
          toolId: true,
          actionId: true,
          status: true,
          response: true,
          errorCode: true,
          errorMessage: true,
        },
      },
    },
  });
  const call = approval?.toolCall;
  if (!approval || !call) {
    throw new Error("The approval being waited on is gone.");
  }

  if (call.status === ToolCallStatus.APPROVED || call.status === ToolCallStatus.EXECUTING) seen.approved = true;
  switch (call.status) {
    case ToolCallStatus.APPROVAL_PENDING: {
      const expired =
        approval.status === ApprovalStatus.PENDING && (!approval.expiresAt || approval.expiresAt <= new Date());
      if (!expired) return null;
      return {
        status: "expired",
        reason: APPROVAL_EXPIRED.message,
        toolCallId: call.id,
        actionId: call.actionId ?? call.toolId,
      };
    }
    case ToolCallStatus.APPROVED:
      if (options.signal?.aborted) return null;
      return executeApprovedCall(
        { tenantId: call.tenantId, toolCallId: call.id },
        { log: options.log, ...(options.clients ? { clients: options.clients } : {}) },
      );
    default:
      return storedOutcome(call);
  }
}
