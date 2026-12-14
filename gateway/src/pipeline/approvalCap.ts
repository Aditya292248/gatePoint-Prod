/**
 * The approval cap: how many approvals may wait for a reviewer at once, per agent and per
 * tenant (APPROVAL_CAP_PER_AGENT, APPROVAL_CAP_PER_TENANT). A looping or prompt-injected agent
 * could otherwise put hundreds of "Ask me" requests in the inbox (and in Slack), burying the
 * one that matters. Past a cap the call is denied, never approved: failing closed costs the
 * agent a retry later, failing open would run an action nobody looked at.
 *
 * Counting and inserting must not race: two calls that both count cap - 1 would both insert.
 * checkApprovalCap therefore takes the tenant's decision-log lock (a transaction-scoped
 * advisory lock, audit/chain.ts) before it counts, in the transaction that then creates the
 * approval. Every approval is created in such a transaction, and that transaction appends to
 * the chain, so it would hold the same lock until commit anyway: taking it a few statements
 * earlier adds no new lock, no lock ordering to get wrong, and serializes every "count, then
 * insert" of the tenant. Under READ COMMITTED each statement sees what committed before it
 * started, so a count made after the lock sees every approval created before it.
 * (SERIALIZABLE, a Tenant row lock or a unique index would not work: see the chain's READ
 * COMMITTED requirement, foreign-key KEY SHARE locks, and "at most N".)
 */
import { PermissionLayer, type Prisma } from "@prisma/client";

import { pendingApprovalsWhere } from "../approvals/pending";
import { lockTenantChain } from "../audit/chain";
import type { ApprovalCapConfig } from "../config";

export const TOO_MANY_PENDING_APPROVALS = Object.freeze({
  code: "too_many_pending_approvals",
  message: "Too many requests are already waiting for approval; ask the user to review them in Gatepoint.",
});

/** Which cap a call hit, and how many approvals were already waiting under it. */
export interface ApprovalCapBreach {
  limit: "agent" | "tenant";
  cap: number;
  pending: number;
}

type CapReader = Pick<Prisma.TransactionClient, "$executeRaw" | "approval">;

/**
 * Locks the tenant's approvals and returns the cap a new approval for `agentId` would exceed,
 * or null when there is room. Call it inside the transaction that creates the approval (opened
 * with CHAIN_TX_OPTIONS, READ COMMITTED), before creating it; the lock is held until commit.
 */
export async function checkApprovalCap(
  tx: CapReader,
  scope: { tenantId: string; agentId: string },
  cap: ApprovalCapConfig,
  now: Date = new Date(),
): Promise<ApprovalCapBreach | null> {
  await lockTenantChain(tx, scope.tenantId);

  const forAgent = await tx.approval.count({ where: pendingApprovalsWhere(scope.tenantId, now, scope.agentId) });
  if (forAgent >= cap.perAgent) return { limit: "agent", cap: cap.perAgent, pending: forAgent };

  // Asks a member imposed on themselves stay within their agent's cap above, but never use up the
  // workspace's: one member setting Ask on everything must not crowd out other people's reviews.
  const forTenant = await tx.approval.count({
    where: { ...pendingApprovalsWhere(scope.tenantId, now), imposedBy: PermissionLayer.ADMIN },
  });
  if (forTenant >= cap.perTenant) return { limit: "tenant", cap: cap.perTenant, pending: forTenant };

  return null;
}
