/**
 * decideRun(): one answer for several approvals of one run ("Approve all" / "Deny all" on a run's
 * group card in the inbox). A run is what an MCP client labeled with the request _meta
 * "dev.gatepoint/execution_id" (ToolCall.executionId), such as one Code Mode script that asked to
 * forward twelve emails.
 *
 * The approvals must all be in the caller's tenant (else 404, and nothing is decided) and be one
 * group: the same action, by the same agent, for the same person, with the same run id (else 400
 * not_one_run). The run id is client-chosen, so the agent and person are part of the group: another
 * agent cannot slip a call into someone's "Approve all" by reusing their run id.
 *
 * Each approval then goes through decide() on its own, one after another, so every guard of a
 * single decision holds for each: the reviewer's role and the self/admin rules (decisionRefusal),
 * the tenant, the PENDING-and-not-expired compare-and-set, the approval.decided decision log entry
 * and the pg_notify that wakes the held call. One that cannot be decided (already decided,
 * expired, not this reviewer's to decide) is skipped and reported with decide()'s error, and the
 * rest go on. If every one is refused for the same reason (a VIEWER), that refusal is thrown. Not one transaction: decide() commits each decision in its own chained transaction,
 * the decisions are independent (one expiring must not undo the others), and each held call is
 * woken as soon as its own decision commits. Approving runs nothing here: each call still runs at
 * most once, through the claim in execute.ts.
 */
import type { MembershipRole } from "@prisma/client";

import { HttpError } from "../lib/errors";
import type { Logger } from "../lib/logger";
import type { TenantActor } from "../middleware/requireTenantRole";
import { prisma } from "../prisma";
import { decide, type ApprovalDecision, type DecideResult, type DecisionChannel } from "./decide";
import { inboxApprovalsWhere } from "./pending";

/** The most approvals one request may decide. */
export const MAX_RUN_APPROVALS = 100;

export interface DecideRunInput {
  tenantId: string;
  approvalIds: readonly string[];
  decision: ApprovalDecision;
  reviewer: { role: MembershipRole; actor: TenantActor };
  via: DecisionChannel;
}

export type RunDecisionResult = { approvalId: string; toolCallId: string } & (
  { outcome: ApprovalDecision } | { outcome: "skipped"; error: { code: string; message: string } }
);

export interface DecideRunOptions {
  /** Called after each decision commits (the dashboard sends its webhook from here). */
  onDecided?: (decided: DecideResult) => void;
  log: Logger;
}

const notOneRun = () =>
  new HttpError(
    400,
    "not_one_run",
    "These approvals are not one run: they must all be the same action, by the same agent, for the same person, with the same run id.",
  );

export async function decideRun(input: DecideRunInput, options: DecideRunOptions): Promise<RunDecisionResult[]> {
  // The route's schema allows 1 to MAX_RUN_APPROVALS ids.
  const ids = [...new Set(input.approvalIds)];

  const rows = await prisma.approval.findMany({
    where: { ...inboxApprovalsWhere(input.tenantId), id: { in: ids } },
    select: {
      id: true,
      toolCallId: true,
      createdAt: true,
      toolCall: { select: { agentId: true, userId: true, actionId: true, executionId: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  // Another tenant's id reads as an unknown one, and nothing is decided.
  if (rows.length !== ids.length) {
    throw new HttpError(404, "approval_not_found", "One or more of these approvals were not found in this workspace.");
  }

  const [first] = rows;
  const run = first.toolCall;
  if (!run?.executionId) throw notOneRun();
  for (const row of rows) {
    const call = row.toolCall;
    if (
      !call ||
      call.executionId !== run.executionId ||
      call.actionId !== run.actionId ||
      call.agentId !== run.agentId ||
      call.userId !== run.userId
    ) {
      throw notOneRun();
    }
  }

  // One by one, oldest first: see the header for why not one transaction.
  const results: RunDecisionResult[] = [];
  const refusals: HttpError[] = [];
  for (const row of rows) {
    const toolCallId = row.toolCallId ?? "";
    try {
      const decided = await decide({
        tenantId: input.tenantId,
        approvalId: row.id,
        decision: input.decision,
        reviewer: input.reviewer,
        via: input.via,
      });
      results.push({ approvalId: row.id, toolCallId, outcome: input.decision });
      options.onDecided?.(decided);
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 403) refusals.push(error);
        results.push({
          approvalId: row.id,
          toolCallId,
          outcome: "skipped",
          error: { code: error.code, message: error.message },
        });
        continue;
      }
      // Earlier decisions have committed; report this one and go on rather than hide them.
      options.log.error(
        { err: error instanceof Error ? error.name : "unknown", approvalId: row.id },
        "Deciding an approval of a run failed",
      );
      results.push({
        approvalId: row.id,
        toolCallId,
        outcome: "skipped",
        error: { code: "internal_error", message: "This decision could not be saved." },
      });
    }
  }
  // Refused every one for the same reason (a VIEWER, say): answer as a single refused decision does.
  const [refusal] = refusals;
  if (refusal && refusals.length === rows.length && refusals.every((error) => error.code === refusal.code)) {
    throw refusal;
  }
  return results;
}
