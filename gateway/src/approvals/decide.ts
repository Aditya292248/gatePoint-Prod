/**
 * decide(): a reviewer approves or denies a pending approval. The one place this happens, for
 * every channel: the dashboard routes now, Slack next.
 *
 * In one transaction:
 *   1. REVIEWER or higher, checked here as well as by the route, because Slack has no route guard.
 *   2. Approval PENDING -> APPROVED | DENIED, guarded on status = PENDING and expiresAt > now.
 *      Two reviewers racing both run this UPDATE; Postgres serializes them on the row lock and
 *      the second sees 0 rows, so exactly one decision wins and the other gets 409. The sweeper
 *      (sweeper.ts) expires approvals with the same kind of guarded UPDATE, so a reviewer racing
 *      it also gets exactly one winner.
 *   3. ToolCall APPROVAL_PENDING -> APPROVED | DENIED, guarded the same way.
 *   4. approval.decided appended to the decision log.
 *   5. pg_notify on the approval channel, which Postgres delivers when (and only if) the
 *      transaction commits, waking the held MCP call.
 * Approving does not run the call: the held tools/call or gatepoint_await_approval claims and
 * runs it (approvals/execute.ts), so it runs at most once.
 */
import {
  ApprovalDecidedVia,
  ApprovalKind,
  ApprovalStatus,
  MembershipRole,
  ToolCallStatus,
  type Approval,
  type ToolCall,
} from "@prisma/client";

import { appendDecision, CHAIN_TX_OPTIONS } from "../audit/chain";
import { HttpError } from "../lib/errors";
import { hasTenantRole, type TenantActor } from "../middleware/requireTenantRole";
import { prisma } from "../prisma";
import { decidedByUserId } from "../utils/decision";
import { APPROVAL_CHANNEL } from "./listener";

export type ApprovalDecision = "approved" | "denied";
export type DecisionChannel = "dashboard" | "slack";

export interface DecideInput {
  tenantId: string;
  approvalId: string;
  decision: ApprovalDecision;
  /** The decider's role in this tenant (the root token counts as ADMIN) and who they are. */
  reviewer: { role: MembershipRole; actor: TenantActor };
  via: DecisionChannel;
}

export interface DecideResult {
  approval: Approval;
  toolCall: ToolCall;
}

const VIA: Record<DecisionChannel, ApprovalDecidedVia> = {
  dashboard: ApprovalDecidedVia.DASHBOARD,
  slack: ApprovalDecidedVia.SLACK,
};

export const DENIED_BY_REVIEWER = { code: "approval_denied", message: "The user denied this request in Gatepoint." };
export const APPROVAL_EXPIRED = {
  code: "approval_expired",
  message: "Nobody approved this request in time, so it expired and did not run.",
};

const notFound = () => new HttpError(404, "approval_not_found", "Approval not found for this tenant.");

export async function decide(input: DecideInput): Promise<DecideResult> {
  if (!hasTenantRole(input.reviewer.role, "REVIEWER")) {
    throw new HttpError(403, "insufficient_role", "This action requires the REVIEWER role or higher.");
  }
  const decidedBy = decidedByUserId(input.reviewer.actor);
  const approved = input.decision === "approved";

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const current = await tx.approval.findFirst({
      where: { id: input.approvalId, tenantId: input.tenantId },
      include: { toolCall: { select: { status: true, actionId: true } } },
    });
    if (!current) throw notFound();
    // Approvals from the removed /v1/call path (and post-execution ones) have nothing to run.
    if (current.kind !== ApprovalKind.PRE_EXECUTION || !current.toolCallId || !current.toolCall?.actionId) {
      throw new HttpError(409, "not_decidable", "This approval can no longer be decided.");
    }

    const { count } = await tx.approval.updateMany({
      where: {
        id: current.id,
        tenantId: input.tenantId,
        status: ApprovalStatus.PENDING,
        expiresAt: { gt: now },
      },
      data: {
        status: approved ? ApprovalStatus.APPROVED : ApprovalStatus.DENIED,
        decidedByUserId: decidedBy,
        decidedVia: VIA[input.via],
        decidedAt: now,
      },
    });
    if (count === 0) {
      // Re-read: the row may have been decided by the transaction this one waited for.
      const latest = await tx.approval.findFirst({ where: { id: current.id, tenantId: input.tenantId } });
      if (!latest) throw notFound();
      // The sweeper denies expired approvals (decidedVia SYSTEM): still "expired" to the reviewer.
      const expired = latest.status === ApprovalStatus.DENIED && latest.decidedVia === ApprovalDecidedVia.SYSTEM;
      if (latest.status !== ApprovalStatus.PENDING && !expired) {
        throw new HttpError(409, "already_decided", "This request has already been decided.", {
          status: latest.status,
        });
      }
      throw new HttpError(409, APPROVAL_EXPIRED.code, "This request expired before it was decided.");
    }

    const toolCall = await tx.toolCall.updateMany({
      where: { id: current.toolCallId, tenantId: input.tenantId, status: ToolCallStatus.APPROVAL_PENDING },
      data: approved
        ? { status: ToolCallStatus.APPROVED, readAt: now }
        : {
            status: ToolCallStatus.DENIED,
            errorCode: DENIED_BY_REVIEWER.code,
            errorMessage: DENIED_BY_REVIEWER.message,
            completedAt: now,
            readAt: now,
          },
    });
    if (toolCall.count === 0) {
      // The approval was pending but its call was not: never let a decision through then.
      throw new HttpError(409, "not_decidable", "This approval can no longer be decided.");
    }

    await appendDecision(tx, {
      tenantId: input.tenantId,
      kind: "approval.decided",
      payload: {
        toolCallId: current.toolCallId,
        approvalId: current.id,
        decision: input.decision,
        decidedVia: input.via,
        actorKind: input.reviewer.actor.kind,
        decidedByUserId: decidedBy,
        argsHash: current.argsHash,
      },
    });
    await tx.$executeRaw`SELECT pg_notify(${APPROVAL_CHANNEL}, ${current.id})`;

    return {
      approval: await tx.approval.findUniqueOrThrow({ where: { id: current.id } }),
      toolCall: await tx.toolCall.findUniqueOrThrow({ where: { id: current.toolCallId } }),
    };
  }, CHAIN_TX_OPTIONS);
}
