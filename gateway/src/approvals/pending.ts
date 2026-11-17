// Which approvals are "waiting": the approvals inbox lists them and the approval cap
// (pipeline/approvalCap.ts) counts them, so both agree on one definition.
import { ApprovalKind, ApprovalStatus, type Prisma } from "@prisma/client";

/** Approvals that hold a connector call: the removed /v1/call path left rows without one. */
export const inboxApprovalsWhere = (tenantId: string): Prisma.ApprovalWhereInput => ({
  tenantId,
  kind: ApprovalKind.PRE_EXECUTION,
  toolCall: { is: { actionId: { not: null } } },
});

/**
 * Approvals a reviewer can still decide: PENDING and not yet expired. One that expired
 * unanswered stays PENDING in the table but can no longer be approved, so it is not waiting.
 */
export const pendingApprovalsWhere = (tenantId: string, now: Date, agentId?: string): Prisma.ApprovalWhereInput => ({
  ...inboxApprovalsWhere(tenantId),
  ...(agentId ? { agentId } : {}),
  status: ApprovalStatus.PENDING,
  expiresAt: { gt: now },
});
