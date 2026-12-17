/**
 * Runs an approved call, at most once: a Gmail send is not idempotent, and several requests may race
 * for the same call (the held tools/call, gatepoint_await_approval, a second instance).
 *
 * The claim is a compare-and-set: UPDATE ToolCall SET status = EXECUTING WHERE status = APPROVED.
 * Postgres serializes claimers on the row lock, so exactly one sees 1 row; the others wait for its
 * outcome. The claimer runs the call only as approved: the stored args must still hash to the
 * approved argsHash (else args_mismatch), and for an action whose facts are read upstream, the facts
 * and resolved target read again must equal the ones the reviewer saw (else facts_changed). The call
 * then writes to that approved target without resolving it again, so a change upstream after this
 * check cannot move the write. If the tenant's rules now block the call, it is denied (policy_denied).
 *
 * If the process dies between the claim and the recorded outcome, the row stays EXECUTING and is
 * never retried: the sweeper (sweeper.ts) marks it OUTCOME_UNKNOWN.
 */
import {
  factDriftExplained,
  grantsAction,
  type ActionTarget,
  type AnyActionDefinition,
  type DerivedFacts,
  type FactDeclaration,
} from "@gatepoint/connectors";
import { canonicalize } from "json-canonicalize";
import { evaluatePolicies, type EvaluationResult, type LoadedPolicy } from "@gatepoint/policy";
import { ApprovalKind, ApprovalStatus, ConnectionStatus, ToolCallStatus, type ToolCall } from "@prisma/client";

import { appendDecision, CHAIN_TX_OPTIONS } from "../audit/chain";
import type { Logger } from "../lib/logger";
import { APPROVAL_EXPIRED, DENIED_BY_REVIEWER } from "./decide";
import { notifyApproval } from "./listener";
import { storedDerivedFacts, storedTarget } from "./summary";
import { loadActivePolicies } from "../policies/load";
import { prisma } from "../prisma";
import { AUDIT_EVENTS, logAuditEvent } from "../services/auditLog";
import type { ClientFactoryOverrides } from "../pipeline/connectorRegistry";
import { connectorRegistry } from "../pipeline/connectors";
import { TOO_MANY_PENDING_APPROVALS } from "../pipeline/approvalCap";
import {
  decisionMetadata,
  derivePolicyFacts,
  hashArgs,
  INTERNAL_FAILURE,
  recordOutcome,
  requestPayloadFor,
  runUpstream,
  type ExecuteActionResult,
  type ExecutionFailureCode,
  type RequestPayload,
  type UpstreamOutcome,
} from "../pipeline/executeAction";

/** How a call left EXECUTING by a gateway that stopped mid-call is recorded (sweeper.ts). */
export const OUTCOME_UNKNOWN = {
  code: "outcome_unknown",
  message: "Gatepoint stopped while running this call, so it may or may not have happened. It will not be retried.",
} as const;

export interface ExecuteApprovedDeps {
  /** Overrides the CONNECTOR_MODE client of these connectors, by connector id (tests). */
  clients?: ClientFactoryOverrides;
  log: Logger;
}

type Claimed = ToolCall & { userId: string; actionId: string; connectionId: string; argsHash: string };

/**
 * The names of the facts that differ between what the reviewer saw (`approved`, from
 * ToolCall.evaluatedPayload) and `current`. No stored facts at all counts as every fact changed.
 * A fact the action declares as counting down with time (countsDownEveryMs, e.g. Calendar's
 * starts_within_hours) may have drifted by exactly what `elapsedMs` since the request explains;
 * any other difference counts.
 */
function changedFacts(
  approved: DerivedFacts | null,
  current: DerivedFacts,
  declarations: Readonly<Record<string, FactDeclaration>>,
  elapsedMs: number,
): string[] {
  if (!approved) return Object.keys(current).length > 0 ? Object.keys(current).sort() : ["(no stored facts)"];
  const names = new Set([...Object.keys(approved), ...Object.keys(current)]);
  return [...names]
    .filter((name) => canonicalize(approved[name] ?? null) !== canonicalize(current[name] ?? null))
    .filter((name) => {
      const declaration = Object.prototype.hasOwnProperty.call(declarations, name) ? declarations[name] : undefined;
      return !(declaration && factDriftExplained(declaration, approved[name], current[name], elapsedMs));
    })
    .sort();
}

/** Whether the approved target and the one read again are the same. A missing one never matches. */
function sameTarget(approved: ActionTarget | null, current: ActionTarget | undefined): boolean {
  return approved !== null && current !== undefined && canonicalize(approved) === canonicalize(current);
}

function stopped(code: ExecutionFailureCode, message: string): UpstreamOutcome {
  return { kind: "failed", code, message, upstreamCompleted: false, durationMs: 0 };
}

/**
 * Claims the APPROVED call and runs it. Returns its outcome, or null when this caller did not
 * get the claim (it was not APPROVED: someone else is running or ran it, or it was never approved).
 */
export async function executeApprovedCall(
  target: { tenantId: string; toolCallId: string },
  deps: ExecuteApprovedDeps,
): Promise<ExecuteActionResult | null> {
  const claim = await prisma.toolCall.updateMany({
    where: { id: target.toolCallId, tenantId: target.tenantId, status: ToolCallStatus.APPROVED },
    data: { status: ToolCallStatus.EXECUTING, startedAt: new Date() },
  });
  if (claim.count === 0) return null;

  const log = deps.log.child({
    component: "execute-approved",
    tenantId: target.tenantId,
    toolCallId: target.toolCallId,
  });
  // From here on this caller owns the call. Anything that fails before upstream is reached is
  // recorded as FAILED (nothing was sent), so the row does not sit in EXECUTING.
  let prepared: Prepared;
  try {
    prepared = await prepare(target, deps.clients, log);
  } catch (error) {
    log.error({ err: error instanceof Error ? error.name : "unknown" }, "Preparing an approved call failed");
    prepared = {
      ok: false,
      call: null,
      approvalId: null,
      outcome: stopped(INTERNAL_FAILURE.code, INTERNAL_FAILURE.message),
    };
  }

  if (!prepared.ok) {
    const call = prepared.call ?? (await prisma.toolCall.findUniqueOrThrow({ where: { id: target.toolCallId } }));
    if (prepared.outcome.kind === "failed" && prepared.outcome.code === "args_mismatch") {
      log.error("An approved call's stored args do not match what was approved; it was not run");
    }
    // Wake the other waiters on this call's approval, even when prepare() threw before finding it.
    const approvalId =
      prepared.approvalId ??
      (
        await prisma.approval.findFirst({
          where: { toolCallId: call.id, tenantId: call.tenantId, kind: ApprovalKind.PRE_EXECUTION },
          select: { id: true },
        })
      )?.id;
    return recordOutcome({
      toolCallId: call.id,
      input: { tenantId: call.tenantId, agentId: call.agentId, userId: call.userId ?? "" },
      actionId: call.actionId ?? call.toolId,
      connectionId: call.connectionId ?? "",
      outcome: prepared.outcome,
      auditBase: { actionId: call.actionId ?? call.toolId, approved: true },
      log,
      ...(approvalId ? { approvalId } : {}),
    });
  }

  // Only runUpstream itself is past the point of no return: a throw there leaves the row in
  // EXECUTING (the outcome is unknown), which the sweeper turns into OUTCOME_UNKNOWN.
  const {
    call,
    action,
    args,
    actionTarget,
    approvalId,
    tenantVerifiedDomains,
    connectionId,
    derived,
    requestPayload,
    policies,
  } = prepared;
  // The rules may have changed while the call waited: a call they now block does not run.
  const evaluation = evaluatePolicies(policies, {
    tenantId: call.tenantId,
    agentId: call.agentId,
    userId: call.userId,
    toolId: action.id,
    phase: "request",
    payload: requestPayload,
  });
  if (evaluation.decision.effect === "deny") {
    return denyApprovedCall(call, action.id, approvalId, evaluation, log);
  }
  const outcome = await runUpstream({
    action,
    args,
    target: actionTarget,
    connection: { id: connectionId, tenantId: call.tenantId },
    tenantVerifiedDomains,
    requestPayload,
    policies,
    clients: deps.clients,
    log,
  });
  return recordOutcome({
    toolCallId: call.id,
    input: { tenantId: call.tenantId, agentId: call.agentId, userId: call.userId },
    actionId: action.id,
    connectionId,
    outcome,
    auditBase: {
      actionId: action.id,
      connectionId,
      derived,
      ...(actionTarget ? { target: actionTarget } : {}),
      approvalId,
      approved: true,
    },
    log,
    approvalId,
  });
}

async function denyApprovedCall(
  call: Claimed,
  actionId: string,
  approvalId: string,
  evaluation: EvaluationResult,
  log: Logger,
): Promise<ExecuteActionResult> {
  const decision = decisionMetadata(evaluation);
  const reason = evaluation.decision.reason ?? `Decided by policy: ${evaluation.decision.effect}`;
  await prisma.$transaction(async (tx) => {
    await tx.toolCall.update({
      where: { id: call.id },
      data: {
        status: ToolCallStatus.DENIED,
        errorCode: "policy_denied",
        errorMessage: reason,
        completedAt: new Date(),
      },
    });
    await appendDecision(tx, {
      tenantId: call.tenantId,
      kind: "policy.decided",
      payload: { toolCallId: call.id, approvalId, phase: "request", ...decision },
    });
    await notifyApproval(tx, approvalId);
  }, CHAIN_TX_OPTIONS);
  await logAuditEvent(
    AUDIT_EVENTS.CONNECTOR_ACTION_DENIED,
    {
      tenantId: call.tenantId,
      agentId: call.agentId,
      userId: call.userId,
      success: true,
      metadata: { toolCallId: call.id, actionId, approvalId, decision },
    },
    {},
  );
  log.info({ policy: decision.policyIdentifier, rule: decision.ruleId }, "Approved call denied by a current rule");
  return { status: "denied", phase: "request", code: "policy_denied", reason, toolCallId: call.id, actionId };
}

type Prepared =
  | {
      ok: true;
      call: Claimed;
      action: AnyActionDefinition;
      args: unknown;
      actionTarget: ActionTarget | undefined;
      approvalId: string;
      tenantVerifiedDomains: readonly string[];
      connectionId: string;
      derived: DerivedFacts;
      requestPayload: RequestPayload;
      policies: LoadedPolicy[];
    }
  | { ok: false; call: ToolCall | null; approvalId: string | null; outcome: UpstreamOutcome };

/** Loads the claimed call and checks that it may run exactly as approved. */
async function prepare(
  target: { tenantId: string; toolCallId: string },
  clients: ClientFactoryOverrides | undefined,
  log: Logger,
): Promise<Prepared> {
  const call = await prisma.toolCall.findFirstOrThrow({
    where: { id: target.toolCallId, tenantId: target.tenantId },
    include: {
      approvals: {
        where: { kind: ApprovalKind.PRE_EXECUTION, status: ApprovalStatus.APPROVED },
        select: { id: true, argsHash: true },
      },
    },
  });
  const approval = call.approvals.length === 1 ? call.approvals[0] : null;
  const fail = (code: ExecutionFailureCode, message: string): Prepared => ({
    ok: false,
    call,
    approvalId: approval?.id ?? null,
    outcome: stopped(code, message),
  });

  const action = call.actionId ? connectorRegistry.findAction(call.actionId) : undefined;
  if (!action || !call.userId || !call.connectionId || !call.argsHash) {
    return fail("internal_error", "This call cannot be run: it is not a connector action.");
  }

  // The args the reviewer approved are the ones that run, or nothing runs.
  const mismatch = "The stored arguments no longer match what was approved, so the call was not run.";
  if (!approval || approval.argsHash !== call.argsHash || hashArgs(call.args) !== call.argsHash) {
    return fail("args_mismatch", mismatch);
  }
  const parsed = action.args.safeParse(call.args);
  if (!parsed.success || hashArgs(parsed.data) !== call.argsHash) {
    return fail("args_mismatch", mismatch);
  }

  // The connection the call was evaluated against, if it is still usable.
  const connection = await prisma.connection.findFirst({
    where: { id: call.connectionId, tenantId: call.tenantId, userId: call.userId },
    select: { id: true, status: true, grantedScopes: true },
  });
  // The same scope test as selecting a connection: a broader granted scope (calendar.events,
  // contents:write) covers the narrower one an action names (calendar.events.readonly, contents:read).
  if (!connection || connection.status !== ConnectionStatus.ACTIVE || !grantsAction(connection.grantedScopes, action)) {
    return fail(
      "connection_required",
      `The ${action.connectorId} connection this call was approved for is no longer usable.`,
    );
  }

  const tenant = await prisma.tenant.findUnique({ where: { id: call.tenantId }, select: { verifiedDomains: true } });
  const tenantVerifiedDomains = tenant?.verifiedDomains ?? [];
  const args: unknown = parsed.data;
  const facts = await derivePolicyFacts({
    action,
    args,
    connection: { id: connection.id, tenantId: call.tenantId },
    tenantVerifiedDomains,
    clients,
    log,
  });
  if (!facts.ok) {
    // Only the read before the action failed, so the action itself certainly did not run: a timeout
    // here is not the "may or may not have happened" kind.
    const { code, message } = facts.failure;
    return fail(
      code === "upstream_timeout" ? "upstream_error" : code,
      `Gatepoint could not check this call again before running it, so it did not run: ${message}`,
    );
  }
  const { derived } = facts;
  // Facts read from upstream can change while a call waits (a repository's default branch, say). The
  // reviewer approved the call as it looked then, so it runs only if it still looks the same.
  const changed = action.lookup
    ? changedFacts(
        storedDerivedFacts(call.evaluatedPayload),
        derived,
        action.facts,
        Date.now() - call.createdAt.getTime(),
      )
    : [];
  // The same goes for the target (the branch an omitted one resolved to).
  const approvedTarget = storedTarget(call.evaluatedPayload);
  if (action.target && !sameTarget(approvedTarget, facts.target)) changed.push("target");
  if (changed.length > 0) {
    return fail(
      "facts_changed",
      `What this call acts on changed after it was approved (${changed.join(", ")}), so it was not run. Calling it again asks for a new approval.`,
    );
  }
  const actionTarget = action.target ? (approvedTarget ?? undefined) : undefined;
  return {
    ok: true,
    call: call as Claimed,
    action,
    args,
    actionTarget,
    approvalId: approval.id,
    tenantVerifiedDomains,
    connectionId: connection.id,
    derived,
    requestPayload: requestPayloadFor(
      { tenantId: call.tenantId, agentId: call.agentId, userId: call.userId },
      action,
      args,
      derived,
      actionTarget,
    ),
    // The response phase uses the tenant's policies as they are now.
    policies: await loadActivePolicies(call.tenantId, call.agentId, action.id, call.userId),
  };
}

/**
 * What a waiter (a held tools/call or gatepoint_await_approval) reports: an outcome of the call, or
 * that nobody decided before its approval expired, so it never ran.
 */
export type HeldOutcome =
  ExecuteActionResult | { status: "expired"; reason: string; toolCallId: string; actionId: string };

/**
 * The result a waiter reports for a call that is finished, or null while it is not. Rebuilt
 * from the stored row, so whoever did not run the call reports the same outcome as whoever did.
 */
export function storedOutcome(
  call: Pick<ToolCall, "id" | "toolId" | "actionId" | "status" | "response" | "errorCode" | "errorMessage">,
): HeldOutcome | null {
  const recorded = { toolCallId: call.id, actionId: call.actionId ?? call.toolId };
  const message = call.errorMessage ?? "The action did not complete.";
  switch (call.status) {
    case ToolCallStatus.SUCCEEDED:
      if (!call.errorCode) return { status: "succeeded", result: call.response, ...recorded };
      if (call.errorCode === "response_withheld")
        return { status: "denied", phase: "response", code: "response_withheld", reason: message, ...recorded };
      return { status: "failed", code: call.errorCode as ExecutionFailureCode, message, ...recorded };
    case ToolCallStatus.FAILED:
      return {
        status: "failed",
        code: (call.errorCode ?? "internal_error") as ExecutionFailureCode,
        message,
        ...recorded,
      };
    case ToolCallStatus.DENIED: {
      // The sweeper (sweeper.ts) denies calls whose approval expired with this code.
      if (call.errorCode === APPROVAL_EXPIRED.code) {
        return { status: "expired", reason: call.errorMessage ?? APPROVAL_EXPIRED.message, ...recorded };
      }
      // A reviewer denied it, the approval cap refused it before anyone was asked, or a Block
      // rule refused it. Any other code says nothing about who refused, so it reads neutrally.
      const byPerson = call.errorCode === DENIED_BY_REVIEWER.code;
      if (byPerson || call.errorCode === TOO_MANY_PENDING_APPROVALS.code) {
        return {
          status: "denied",
          phase: "approval",
          code: byPerson ? "approval_denied" : "too_many_pending_approvals",
          reason: call.errorMessage ?? "The call was denied.",
          ...recorded,
        };
      }
      return {
        status: "denied",
        phase: "request",
        code: call.errorCode === "policy_denied" ? "policy_denied" : "refused",
        reason: call.errorMessage ?? "The call was denied.",
        ...recorded,
      };
    }
    case ToolCallStatus.OUTCOME_UNKNOWN:
      return { status: "failed", code: OUTCOME_UNKNOWN.code, message: OUTCOME_UNKNOWN.message, ...recorded };
    default:
      return null;
  }
}
