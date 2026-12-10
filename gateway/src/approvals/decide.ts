/**
 * decide(): a reviewer approves or denies a pending approval. The one place this happens, for
 * every channel.
 *
 * Who decides depends on the layer that asked (Approval.imposedBy):
 *   - ADMIN (the workspace's rules): a REVIEWER or higher, and not the person whose call it is.
 *     The one exception is an ADMIN when nobody else in the workspace could review (a one-person
 *     workspace would otherwise never approve anything); the decision log marks it selfApproved.
 *   - SELF (the person's own "confirm before it runs"): only that person, whatever their role.
 * Checked here, not only by the route, because Slack has no route guard.
 *
 * In one transaction:
 *   1. The decider may decide this approval (above).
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
  PermissionLayer,
  ToolCallStatus,
  type Approval,
  type Prisma,
  type ToolCall,
} from "@prisma/client";

import { appendDecision, CHAIN_TX_OPTIONS } from "../audit/chain";
import { HttpError } from "../lib/errors";
import { hasTenantRole, type TenantActor } from "../middleware/requireTenantRole";
import { prisma } from "../prisma";
import { decidedByUserId } from "../utils/decision";
import { notifyApproval } from "./listener";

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

/**
 * Why `decider` may not decide an approval imposed by `imposedBy` on `requesterUserId`'s call, or
 * null when they may. Shared with the inbox, which shows each approval's Approve button by it.
 * `anotherReviewer`: whether a REVIEWER or ADMIN other than the decider is in the workspace.
 */
export function decisionRefusal(
  approval: { imposedBy: PermissionLayer; requesterUserId: string | null },
  decider: { role: MembershipRole; userId: string | null },
  anotherReviewer: boolean,
): HttpError | null {
  if (approval.imposedBy === PermissionLayer.SELF) {
    if (decider.userId === null || decider.userId !== approval.requesterUserId) {
      return new HttpError(
        403,
        "self_confirmation_only",
        "This call asked its own person to confirm it (their own setting), so only they can decide it.",
      );
    }
    return null;
  }
  if (!hasTenantRole(decider.role, "REVIEWER")) {
    return new HttpError(403, "insufficient_role", "This action requires the REVIEWER role or higher.");
  }
  // Someone else reviews an admin-imposed Ask. Only an ADMIN with nobody else to review may decide
  // their own: otherwise a one-person workspace could never approve anything.
  const ownCall = decider.userId !== null && decider.userId === approval.requesterUserId;
  if (ownCall && !(decider.role === MembershipRole.ADMIN && !anotherReviewer)) {
    return new HttpError(
      403,
      "own_request",
      "You cannot approve or deny your own request when your admin asked for review; another reviewer decides it.",
    );
  }
  return null;
}

/** Whether a REVIEWER or ADMIN other than `userId` is in the workspace. */
export async function hasAnotherReviewer(
  db: Pick<Prisma.TransactionClient, "tenantMembership">,
  tenantId: string,
  userId: string | null,
): Promise<boolean> {
  const count = await db.tenantMembership.count({
    where: {
      tenantId,
      role: { in: [MembershipRole.REVIEWER, MembershipRole.ADMIN] },
      ...(userId ? { NOT: { userId } } : {}),
    },
  });
  return count > 0;
}

export async function decide(input: DecideInput): Promise<DecideResult> {
  const decidedBy = decidedByUserId(input.reviewer.actor);
  const approved = input.decision === "approved";

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const current = await tx.approval.findFirst({
      where: { id: input.approvalId, tenantId: input.tenantId },
      include: { toolCall: { select: { status: true, actionId: true, userId: true } } },
    });
    // Without REVIEWER, only the person of a self-imposed approval may see whether it exists.
    if (!current) {
      if (!hasTenantRole(input.reviewer.role, "REVIEWER")) {
        throw new HttpError(403, "insufficient_role", "This action requires the REVIEWER role or higher.");
      }
      throw notFound();
    }
    const requesterUserId = current.toolCall?.userId ?? null;
    const selfApproved = decidedBy !== null && decidedBy === requesterUserId;
    const refusal = decisionRefusal(
      { imposedBy: current.imposedBy, requesterUserId },
      { role: input.reviewer.role, userId: decidedBy },
      selfApproved && current.imposedBy === PermissionLayer.ADMIN
        ? await hasAnotherReviewer(tx, input.tenantId, decidedBy)
        : true,
    );
    if (refusal) throw refusal;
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
        imposedBy: current.imposedBy === PermissionLayer.SELF ? "self" : "admin",
        // The person whose call it was decided it (their own self-imposed Ask, or a lone admin's).
        ...(selfApproved ? { selfApproved: true } : {}),
        argsHash: current.argsHash,
      },
    });
    await notifyApproval(tx, current.id);

    return {
      approval: await tx.approval.findUniqueOrThrow({ where: { id: current.id } }),
      toolCall: await tx.toolCall.findUniqueOrThrow({ where: { id: current.toolCallId } }),
    };
  }, CHAIN_TX_OPTIONS);
}
