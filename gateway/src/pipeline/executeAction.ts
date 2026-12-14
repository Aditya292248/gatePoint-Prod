/**
 * executeAction: runs one connector action (gmail.forward, ...) for a user, through an agent,
 * with the gateway as the enforcement point. Transport-agnostic: the MCP `tools/call` handler
 * calls it with the caller's resolved identity; nothing here knows about HTTP.
 *
 *   1. find the action in the connector registry           (unknown_action)
 *   2. validate the arguments with its zod schema           (invalid_args; nothing recorded but audit)
 *   3. pick the user's ACTIVE connection with the scopes    (connection_required)
 *   4. derive policy facts server-side, from validated args and, for an action with a `lookup`,
 *      upstream state read through the connection (a repository's real default branch)
 *                                                           (upstream_failed when that read fails;
 *                                                            skipped when no rule could allow the call)
 *      From the same read, an action with a `target` resolves what it acts on (the branch an omitted
 *      one stands for). It is recorded beside the args (evaluatedPayload.target, call.requested) and
 *      execute writes to it, so the call runs on what policy decided on, not on a second read.
 *   5. evaluate the tenant's policies (request phase)
 *        deny             -> ToolCall DENIED, nothing executed
 *        require_approval -> ToolCall APPROVAL_PENDING + Approval PENDING, nothing executed;
 *                            DENIED too_many_pending_approvals past the approval cap (approvalCap.ts)
 *        allow            -> ToolCall EXECUTING, then call the upstream API
 *   6. response phase: apply matched redactions, validate with the result schema
 *   7. ToolCall SUCCEEDED/FAILED with the (redacted) result, Connection.lastUsedAt, audit entry
 *
 * Decision log (audit/chain.ts): call.requested + policy.decided (+ approval.requested) commit
 * in the same transaction as the ToolCall row, before anything runs, so a call cannot run
 * unrecorded. call.executed is appended after the outcome is saved, best effort: the upstream
 * action has already happened, so a log failure must not roll back or hide its result.
 *
 * ToolCall.status records the upstream outcome: SUCCEEDED means the upstream call completed,
 * even when the result was then withheld (errorCode response_withheld / result_invalid).
 *
 * An approved call is executed later by approvals/execute.ts, which claims the APPROVED row
 * (so it runs at most once), checks the stored args against argsHash and its facts and target
 * against upstream, then calls runUpstream() and recordOutcome() like an allowed call does here.
 */
import { createHash } from "crypto";
import {
  grantsAction,
  missingScopes,
  derivePolicyInputs,
  type ActionTarget,
  type AnyActionDefinition,
  type DerivedFacts,
} from "@gatepoint/connectors";
import {
  applyRedactionsToPayload,
  evaluatePolicies,
  summarizeRequestPolicies,
  type EvaluationResult,
  type LoadedPolicy,
} from "@gatepoint/policy";
import {
  ApprovalKind,
  ApprovalStatus,
  ConnectionStatus,
  PermissionLayer,
  Prisma,
  ToolCallStatus,
  type Connection,
  type PrismaClient,
} from "@prisma/client";
import { canonicalize } from "json-canonicalize";

import { notifyApproval } from "../approvals/listener";
import { appendDecision, appendDecisionBestEffort, CHAIN_TX_OPTIONS } from "../audit/chain";
import { connectionKeysOf } from "../connections/keys";
import { connectionKeyOf } from "../connections/match";
import { checkApprovalCap, TOO_MANY_PENDING_APPROVALS, type ApprovalCapBreach } from "./approvalCap";
import { getConfig } from "../config";
import { logger as defaultLogger, type Logger } from "../lib/logger";
import { loadActivePolicies } from "../policies/load";
import { prisma } from "../prisma";
import { logAuditEvent, type AuditEventType } from "../services/auditLog";
import {
  clientFactoryFor,
  type ClientFactoryOverrides,
  type UpstreamFailure,
  type UpstreamFailureCode,
} from "./connectorRegistry";
import { connectorRegistry } from "./connectors";

export interface ExecuteActionInput {
  tenantId: string;
  agentId: string;
  /** The PortalUser the agent acts for; their connection is used. */
  userId: string;
  /** e.g. "gmail.forward". */
  actionId: string;
  /** The agent's raw arguments. Validated here; nothing else from the agent is trusted. */
  args: unknown;
}

export interface ExecuteActionDeps {
  /** Overrides the CONNECTOR_MODE client of these connectors, by connector id (tests). */
  clients?: ClientFactoryOverrides;
  /** Overrides the client the after-the-fact call.executed entry is written with (tests). */
  decisionLogClient?: Pick<PrismaClient, "$transaction">;
  log?: Logger;
}

/**
 * upstream_failed: reading the upstream state a fact depends on (the action's `lookup`, such as a
 * repository's default branch) failed, so there were no facts to decide with and nothing ran.
 */
export type ExecuteActionErrorCode =
  "unknown_action" | "unknown_agent" | "invalid_args" | "connection_required" | "upstream_failed";

/**
 * The call was refused before policy evaluation, so no ToolCall was recorded (an audit
 * entry was). `details` is safe to show the agent: zod issues, why no connection fits, or the
 * upstream failure ({ code, message }) that kept the facts from being derived.
 */
export class ExecuteActionError extends Error {
  constructor(
    readonly code: ExecuteActionErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ExecuteActionError";
  }
}

export type ExecutionFailureCode =
  /**
   * What the connector made of an upstream error (connectorRegistry.ts): connection_required,
   * upstream_unavailable, upstream_error or upstream_timeout.
   */
  | UpstreamFailureCode
  /** The action ran, but its result did not match the result schema (after redaction). */
  | "result_invalid"
  /** An approved call's stored args no longer match what the reviewer approved; it did not run. */
  | "args_mismatch"
  /**
   * An approved call's facts, read from upstream again just before it ran, differ from the ones the
   * reviewer saw (the repository's default branch changed, say); it did not run.
   */
  | "facts_changed"
  /** The gateway stopped while the call was running: it may or may not have happened. */
  | "outcome_unknown"
  | "internal_error";

interface Recorded {
  toolCallId: string;
  actionId: string;
}

/**
 * Who refused a denied call, as the ToolCall errorCode records it: a Block rule (policy_denied), a
 * response rule after the action ran (response_withheld), a reviewer (approval_denied), or the
 * approval cap before anyone was asked (too_many_pending_approvals). refused: a stored denial whose
 * errorCode is none of these, so who refused it is not known.
 */
export type DenialCode =
  "policy_denied" | "response_withheld" | "approval_denied" | "too_many_pending_approvals" | "refused";

export type ExecuteActionResult =
  | (Recorded & { status: "succeeded"; result: unknown })
  /**
   * phase "approval": a reviewer denied the call, nobody decided before the approval expired, or
   * too many approvals were already waiting for one to be created (too_many_pending_approvals).
   */
  | (Recorded & { status: "denied"; phase: "request" | "response" | "approval"; code: DenialCode; reason: string })
  | (Recorded & { status: "approval_pending"; approvalId: string; reason: string })
  | (Recorded & { status: "failed"; code: ExecutionFailureCode; message: string });

/** sha256 (hex) of the RFC 8785 canonical JSON of the validated arguments. */
export function hashArgs(args: unknown): string {
  return createHash("sha256").update(canonicalize(args)).digest("hex");
}

// Longest string kept in evaluatedPayload, the reviewer's view of the args and stored args of
// calls that will not run later (attachments can be megabytes of base64).
const MAX_STORED_STRING = 8 * 1024;

/** A copy of `value` with strings over MAX_STORED_STRING replaced by a length and hash marker. */
export function boundForStorage(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length <= MAX_STORED_STRING) return value;
    const digest = createHash("sha256").update(value).digest("hex").slice(0, 16);
    return `[omitted: ${value.length} characters, sha256 ${digest}]`;
  }
  if (Array.isArray(value)) return value.map(boundForStorage);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, boundForStorage(entry)]));
  }
  return value;
}

const asJson = (value: unknown) => value as Prisma.InputJsonValue;

function decisionMetadata(evaluation: EvaluationResult) {
  const { decision } = evaluation;
  return {
    effect: decision.effect,
    reason: decision.reason ?? null,
    policyIdentifier: decision.policy?.identifier ?? null,
    policyVersion: decision.policy?.version ?? null,
    ruleId: decision.rule?.id ?? null,
    // Which layer decided: the workspace default, the person's row, the agent's row, or the
    // person's own (self) setting. Null when no policy applied.
    layer: decision.layer ?? null,
  };
}

async function audit(
  eventType: AuditEventType,
  input: ExecuteActionInput,
  success: boolean,
  metadata: Record<string, unknown>,
  errorCode?: string,
): Promise<void> {
  // logAuditEvent never throws; awaited so the entry exists when executeAction returns.
  await logAuditEvent(
    eventType,
    { tenantId: input.tenantId, agentId: input.agentId, userId: input.userId, success, errorCode, metadata },
    {},
  );
}

async function reject(
  input: ExecuteActionInput,
  code: ExecuteActionErrorCode,
  message: string,
  details?: unknown,
): Promise<never> {
  await audit("connector.action.rejected", input, false, { actionId: input.actionId, details: details ?? null }, code);
  throw new ExecuteActionError(code, message, details);
}

/**
 * The newest ACTIVE connection of the user, of the action's provider, that grants every scope the
 * action needs (a broader scope covers a narrower one). Users can untick scopes on Google's consent
 * screen, and one Google connection may have been granted Gmail but not Calendar, so ACTIVE alone is
 * not enough.
 */
async function selectConnection(input: ExecuteActionInput, action: AnyActionDefinition): Promise<Connection> {
  const key = connectionKeyOf(action.connectorId);
  const connections = key
    ? await prisma.connection.findMany({
        where: { tenantId: input.tenantId, userId: input.userId, connectorId: { in: connectionKeysOf(key) } },
        orderBy: { createdAt: "desc" },
      })
    : [];
  const active = connections.filter((connection) => connection.status === ConnectionStatus.ACTIVE);
  const usable = active.find((connection) => grantsAction(connection.grantedScopes, action));
  if (usable) return usable;

  // tools/list shows the actions of every provider the user could connect, so this is how a model
  // that called one too early learns to send the user to Connections (mcp/results.ts adds the link).
  const name = connectorRegistry.connector(action.connectorId)?.manifest.name ?? action.connectorId;

  if (active.length > 0) {
    const missing = missingScopes(active[0].grantedScopes, action.scopes);
    return reject(
      input,
      "connection_required",
      `Your ${name} connection does not grant everything ${action.id} needs; reconnect it and allow all permissions.`,
      { connectorId: action.connectorId, reason: "missing_scopes", missingScopes: missing },
    );
  }
  const inactive = connections[0];
  return reject(
    input,
    "connection_required",
    inactive
      ? `Your ${name} connection is ${inactive.status.toLowerCase()}; reconnect it to use ${action.id}.`
      : `${name} isn't connected for you yet.`,
    { connectorId: action.connectorId, reason: inactive ? inactive.status.toLowerCase() : "not_connected" },
  );
}

const INTERNAL_FAILURE = { code: "internal_error", message: "The action failed inside the gateway." } as const;

export type DerivedFactsResult =
  | { ok: true; derived: DerivedFacts; target?: ActionTarget }
  | { ok: false; failure: UpstreamFailure | typeof INTERNAL_FAILURE };

/**
 * The facts policy sees for validated args, and for an action with a `target`, the concrete target
 * they describe (derivePolicyInputs: both from one upstream read). An action without a `lookup`
 * derives from its args and tenant settings alone, with no client built. One with a lookup reads
 * upstream through the connection's client first; an error there is mapped by the connector
 * (connectorRegistry.ts), or is internal_error.
 */
export async function derivePolicyFacts(options: {
  action: AnyActionDefinition;
  args: unknown;
  connection: Pick<Connection, "id" | "tenantId">;
  tenantVerifiedDomains: readonly string[];
  clients?: ClientFactoryOverrides;
  log: Logger;
}): Promise<DerivedFactsResult> {
  const { action, args, connection, tenantVerifiedDomains, log } = options;
  if (!action.lookup) {
    const ctx = { tenantVerifiedDomains };
    const derived = action.derive(args, ctx);
    return action.target ? { ok: true, derived, target: action.target(args, ctx) } : { ok: true, derived };
  }
  const connector = connectorRegistry.connector(action.connectorId);
  if (!connector) {
    log.error({ connectorId: action.connectorId }, "Connector action has no registered connector");
    return { ok: false, failure: INTERNAL_FAILURE };
  }
  try {
    const client = clientFactoryFor(connector, options.clients)(
      { tenantId: connection.tenantId, connectionId: connection.id },
      log,
    );
    const { facts, target } = await derivePolicyInputs(action, args, { client, tenantVerifiedDomains });
    return target ? { ok: true, derived: facts, target } : { ok: true, derived: facts };
  } catch (error) {
    const failure = connector.upstreamFailure(error);
    if (!failure) {
      log.error(
        { err: error instanceof Error ? error.name : "unknown" },
        "Deriving facts for a connector action threw",
      );
    }
    return { ok: false, failure: failure ?? INTERNAL_FAILURE };
  }
}

export async function executeAction(
  input: ExecuteActionInput,
  deps: ExecuteActionDeps = {},
): Promise<ExecuteActionResult> {
  const log = (deps.log ?? defaultLogger).child({
    component: "execute-action",
    tenantId: input.tenantId,
    agentId: input.agentId,
    actionId: input.actionId,
  });

  const action = connectorRegistry.findAction(input.actionId);
  if (!action) {
    return reject(input, "unknown_action", `There is no action called ${input.actionId}.`);
  }

  const agent = await prisma.agent.findFirst({
    where: { id: input.agentId, tenantId: input.tenantId },
    select: { id: true },
  });
  if (!agent) {
    return reject(input, "unknown_agent", "The agent does not exist in this tenant.");
  }

  // .strict() schemas: an agent cannot slip extra fields (such as its own "derived" facts) in.
  const parsedArgs = action.args.safeParse(input.args);
  if (!parsedArgs.success) {
    return reject(input, "invalid_args", `The arguments for ${action.id} are invalid.`, parsedArgs.error.issues);
  }
  const args: unknown = parsedArgs.data;

  const connection = await selectConnection(input, action);

  const tenant = await prisma.tenant.findUnique({ where: { id: input.tenantId }, select: { verifiedDomains: true } });
  const tenantVerifiedDomains = tenant?.verifiedDomains ?? [];
  const policies = await loadActivePolicies(input.tenantId, input.agentId, action.id, input.userId);

  // Facts come from the validated args, tenant settings and (through the action's lookup) the
  // upstream API, never from the agent. A call no rule could let through is denied whatever the
  // facts, so it does not cost an upstream read (or fail on one).
  const hardBlocked =
    action.lookup !== undefined &&
    summarizeRequestPolicies(policies, {
      tenantId: input.tenantId,
      agentId: input.agentId,
      userId: input.userId,
      toolId: action.id,
    }).hardBlocked;
  let derived: DerivedFacts = {};
  // The concrete target those facts describe (the branch an omitted one resolved to), for an action
  // that has one. Recorded with the decision and handed to execute, which resolves nothing again.
  let target: ActionTarget | undefined;
  if (!hardBlocked) {
    const facts = await derivePolicyFacts({
      action,
      args,
      connection,
      tenantVerifiedDomains,
      clients: deps.clients,
      log,
    });
    if (!facts.ok) {
      const { failure } = facts;
      if (failure.code === "connection_required") {
        return reject(input, "connection_required", `${failure.message} Reconnect ${action.connectorId}.`, {
          connectorId: action.connectorId,
          reason: "connection_broken",
        });
      }
      return reject(input, "upstream_failed", failure.message, { code: failure.code, message: failure.message });
    }
    derived = facts.derived;
    target = facts.target;
  }

  // argsHash stays the hash of the agent's validated args; the resolved target sits beside them.
  const requestPayload = {
    tenant_id: input.tenantId,
    agent_id: input.agentId,
    user_id: input.userId,
    connector_id: action.connectorId,
    action_id: action.id,
    args,
    derived,
    ...(target ? { target } : {}),
  };

  const evaluation = evaluatePolicies(policies, {
    tenantId: input.tenantId,
    agentId: input.agentId,
    userId: input.userId,
    toolId: action.id,
    phase: "request",
    payload: requestPayload,
  });
  const decision = decisionMetadata(evaluation);
  const reason = evaluation.decision.reason ?? `Decided by policy: ${evaluation.decision.effect}`;

  const base = {
    tenantId: input.tenantId,
    agentId: input.agentId,
    userId: input.userId,
    toolId: action.id,
    actionId: action.id,
    connectionId: connection.id,
    intent: "connector_action",
    argsHash: hashArgs(args),
    evaluatedPayload: asJson(boundForStorage(requestPayload)),
    meta: asJson({ decision }),
  };
  const auditBase = {
    actionId: action.id,
    connectionId: connection.id,
    derived,
    ...(target ? { target } : {}),
    decision,
  };

  // The decision log gets ids, the args hash and derived facts, never the args themselves.
  const recordRequest = async (
    tx: Prisma.TransactionClient,
    toolCallId: string,
    decided: Record<string, unknown> = decision,
  ) => {
    await appendDecision(tx, {
      tenantId: input.tenantId,
      kind: "call.requested",
      payload: {
        toolCallId,
        agentId: input.agentId,
        userId: input.userId,
        connectorId: action.connectorId,
        actionId: action.id,
        connectionId: connection.id,
        argsHash: base.argsHash,
        derived,
        ...(target ? { target } : {}),
      },
    });
    await appendDecision(tx, {
      tenantId: input.tenantId,
      kind: "policy.decided",
      payload: { toolCallId, phase: "request", ...decided },
    });
  };

  if (evaluation.decision.effect === "deny") {
    const toolCall = await prisma.$transaction(async (tx) => {
      const created = await tx.toolCall.create({
        data: {
          ...base,
          args: asJson(boundForStorage(args)),
          status: ToolCallStatus.DENIED,
          errorCode: "policy_denied",
          errorMessage: reason,
          completedAt: new Date(),
        },
      });
      await recordRequest(tx, created.id);
      return created;
    }, CHAIN_TX_OPTIONS);
    await audit("connector.action.denied", input, true, { toolCallId: toolCall.id, ...auditBase });
    log.info(
      { toolCallId: toolCall.id, policy: decision.policyIdentifier, rule: decision.ruleId },
      "Connector action denied",
    );
    return {
      status: "denied",
      phase: "request",
      code: "policy_denied",
      reason,
      toolCallId: toolCall.id,
      actionId: action.id,
    };
  }

  if (evaluation.decision.effect === "require_approval") {
    // The full args are kept: an approved call runs later from exactly these (see argsHash).
    // The MCP handler then holds the caller while a reviewer decides (approvals/hold.ts).
    const held = await prisma.$transaction(async (tx) => {
      // Locks the tenant's approvals until commit, so the count and the insert below cannot race.
      const breach = await checkApprovalCap(tx, input, getConfig().approvalCap);
      if (breach) {
        const denied = await tx.toolCall.create({
          data: {
            ...base,
            args: asJson(boundForStorage(args)),
            meta: asJson({ decision, approvalCap: breach }),
            status: ToolCallStatus.DENIED,
            errorCode: TOO_MANY_PENDING_APPROVALS.code,
            errorMessage: TOO_MANY_PENDING_APPROVALS.message,
            completedAt: new Date(),
          },
        });
        // The policy asked; the gateway denied because of the cap. Both go in the entry.
        await recordRequest(tx, denied.id, {
          ...decision,
          effect: "deny",
          reason: TOO_MANY_PENDING_APPROVALS.code,
          policyEffect: decision.effect,
          approvalCap: breach,
        });
        return { kind: "capped" as const, toolCall: denied, breach };
      }

      const created = await tx.toolCall.create({
        data: {
          ...base,
          args: asJson(args),
          status: ToolCallStatus.APPROVAL_PENDING,
          approvals: {
            create: {
              tenantId: input.tenantId,
              agentId: input.agentId,
              toolId: action.id,
              kind: ApprovalKind.PRE_EXECUTION,
              status: ApprovalStatus.PENDING,
              argsRedacted: asJson(boundForStorage(args)),
              argsHash: base.argsHash,
              expiresAt: new Date(Date.now() + getConfig().approvals.expiryMs),
              reason,
              // A self-imposed Ask (the person's own setting) is theirs to confirm; any other goes to a reviewer.
              imposedBy: evaluation.decision.layer === "self" ? PermissionLayer.SELF : PermissionLayer.ADMIN,
            },
          },
        },
        include: { approvals: { select: { id: true } } },
      });
      await recordRequest(tx, created.id);
      await appendDecision(tx, {
        tenantId: input.tenantId,
        kind: "approval.requested",
        payload: {
          toolCallId: created.id,
          approvalId: created.approvals[0].id,
          approvalKind: ApprovalKind.PRE_EXECUTION,
          actionId: action.id,
          argsHash: base.argsHash,
          imposedBy: evaluation.decision.layer === "self" ? "self" : "admin",
        },
      });
      return { kind: "held" as const, toolCall: created };
    }, CHAIN_TX_OPTIONS);
    if (held.kind === "capped") {
      return deniedByApprovalCap(input, held.toolCall.id, action.id, held.breach, auditBase, log);
    }
    const { toolCall } = held;
    const approvalId = toolCall.approvals[0].id;
    await audit("connector.action.approval_requested", input, true, {
      toolCallId: toolCall.id,
      approvalId,
      ...auditBase,
    });
    log.info(
      { toolCallId: toolCall.id, approvalId, policy: decision.policyIdentifier },
      "Connector action needs approval",
    );
    return { status: "approval_pending", approvalId, reason, toolCallId: toolCall.id, actionId: action.id };
  }

  const toolCall = await prisma.$transaction(async (tx) => {
    const created = await tx.toolCall.create({
      data: { ...base, args: asJson(boundForStorage(args)), status: ToolCallStatus.EXECUTING, startedAt: new Date() },
    });
    await recordRequest(tx, created.id);
    return created;
  }, CHAIN_TX_OPTIONS);
  const outcome = await runUpstream({
    action,
    args,
    target,
    connection,
    tenantVerifiedDomains,
    requestPayload,
    policies,
    clients: deps.clients,
    log,
  });

  return recordOutcome({
    toolCallId: toolCall.id,
    input,
    actionId: action.id,
    connectionId: connection.id,
    outcome,
    auditBase,
    log,
    decisionLogClient: deps.decisionLogClient,
  });
}

async function deniedByApprovalCap(
  input: ExecuteActionInput,
  toolCallId: string,
  actionId: string,
  breach: ApprovalCapBreach,
  auditBase: Record<string, unknown>,
  log: Logger,
): Promise<ExecuteActionResult> {
  await audit(
    "connector.action.denied",
    input,
    true,
    { toolCallId, ...auditBase, approvalCap: breach },
    TOO_MANY_PENDING_APPROVALS.code,
  );
  log.warn({ toolCallId, ...breach }, "Connector action denied: too many approvals are pending");
  return {
    status: "denied",
    phase: "approval",
    code: TOO_MANY_PENDING_APPROVALS.code,
    reason: TOO_MANY_PENDING_APPROVALS.message,
    toolCallId,
    actionId,
  };
}

/**
 * Saves the outcome of a call that went upstream (or was stopped just before), then appends
 * call.executed and the ops audit entry, and maps it to the result the caller gets. For an
 * approved call, `approvalId` wakes whoever waits on it (approvals/hold.ts) once the outcome
 * has committed.
 */
export async function recordOutcome(options: {
  toolCallId: string;
  input: Pick<ExecuteActionInput, "tenantId" | "agentId" | "userId">;
  actionId: string;
  connectionId: string;
  outcome: UpstreamOutcome;
  auditBase: Record<string, unknown>;
  log: Logger;
  decisionLogClient?: Pick<PrismaClient, "$transaction">;
  approvalId?: string;
}): Promise<ExecuteActionResult> {
  const { toolCallId, input, actionId, connectionId, outcome, log } = options;
  const recorded = { toolCallId, actionId };
  await prisma.$transaction([
    prisma.toolCall.update({
      where: { id: toolCallId },
      data: {
        status: outcome.upstreamCompleted ? ToolCallStatus.SUCCEEDED : ToolCallStatus.FAILED,
        response: outcome.kind === "succeeded" ? asJson(outcome.result) : Prisma.DbNull,
        errorCode: outcome.kind === "succeeded" ? null : outcome.code,
        errorMessage: outcome.kind === "succeeded" ? null : outcome.message,
        durationMs: outcome.durationMs,
        completedAt: new Date(),
      },
    }),
    prisma.connection.updateMany({
      where: { id: connectionId, tenantId: input.tenantId },
      data: { lastUsedAt: new Date() },
    }),
    ...(options.approvalId ? [notifyApproval(prisma, options.approvalId)] : []),
  ]);
  // After the outcome is saved, and never fatal: the action already ran.
  await appendDecisionBestEffort(
    {
      tenantId: input.tenantId,
      kind: "call.executed",
      payload: {
        toolCallId,
        actionId,
        ...(options.approvalId ? { approvalId: options.approvalId } : {}),
        outcome: outcome.kind,
        upstreamCompleted: outcome.upstreamCompleted,
        errorCode: outcome.kind === "succeeded" ? null : outcome.code,
        durationMs: outcome.durationMs,
        redactionCount: outcome.kind === "succeeded" ? outcome.redactionCount : null,
      },
    },
    { client: options.decisionLogClient, log },
  );

  const auditInput = { ...input, actionId, args: undefined };
  const outcomeAudit = { toolCallId, ...options.auditBase, durationMs: outcome.durationMs };
  if (outcome.kind === "succeeded") {
    await audit("connector.action.succeeded", auditInput, true, {
      ...outcomeAudit,
      redactionCount: outcome.redactionCount,
    });
    log.info({ toolCallId, durationMs: outcome.durationMs }, "Connector action succeeded");
    return { status: "succeeded", result: outcome.result, ...recorded };
  }

  await audit("connector.action.failed", auditInput, false, outcomeAudit, outcome.code);
  log.warn(
    { toolCallId, code: outcome.code, upstreamCompleted: outcome.upstreamCompleted },
    "Connector action did not return a result",
  );
  if (outcome.kind === "withheld") {
    return { status: "denied", phase: "response", code: outcome.code, reason: outcome.message, ...recorded };
  }
  return { status: "failed", code: outcome.code, message: outcome.message, ...recorded };
}

export type UpstreamOutcome = { durationMs: number; upstreamCompleted: boolean } & (
  | { kind: "succeeded"; result: unknown; redactionCount: number }
  | { kind: "withheld"; code: "response_withheld"; message: string }
  | { kind: "failed"; code: ExecutionFailureCode; message: string }
);

/**
 * Calls the upstream API for an allowed (or approved) call, then runs the response
 * phase: the result is parsed with the action's schema (dropping anything unexpected), matched
 * redact rules are applied, and the redacted result must still match the schema.
 */
export async function runUpstream(options: {
  action: AnyActionDefinition;
  args: unknown;
  /** The target resolved when policy decided, for an action that has one; execute writes there. */
  target?: ActionTarget;
  connection: Pick<Connection, "id" | "tenantId">;
  tenantVerifiedDomains: readonly string[];
  requestPayload: Record<string, unknown> & { agent_id: string; user_id?: string | null };
  /** The policies the request phase was evaluated with; their response rules apply now. */
  policies: LoadedPolicy[];
  /** Overrides the CONNECTOR_MODE client of these connectors, by connector id (tests). */
  clients?: ClientFactoryOverrides;
  log: Logger;
}): Promise<UpstreamOutcome> {
  const { action, connection, log } = options;
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;

  // The action came from the registry, so its connector is registered; fail closed if not.
  const connector = connectorRegistry.connector(action.connectorId);
  if (!connector) {
    log.error({ connectorId: action.connectorId }, "Connector action has no registered connector");
    return { kind: "failed", ...INTERNAL_FAILURE, upstreamCompleted: false, durationMs: elapsed() };
  }
  // An action with a target runs only on the one policy decided on; without it, nothing is called.
  if (action.target && !options.target) {
    log.error("A connector action with a target was about to run without the one policy decided on");
    return { kind: "failed", ...INTERNAL_FAILURE, upstreamCompleted: false, durationMs: elapsed() };
  }

  let raw: unknown;
  try {
    const client = clientFactoryFor(connector, options.clients)(
      { tenantId: connection.tenantId, connectionId: connection.id },
      log,
    );
    const ctx = { client, tenantVerifiedDomains: options.tenantVerifiedDomains };
    raw = await action.execute(options.target ? { ...ctx, target: options.target } : ctx, options.args);
  } catch (error) {
    const failure = connector.upstreamFailure(error);
    if (!failure) {
      log.error({ err: error instanceof Error ? error.name : "unknown" }, "Connector action threw");
    }
    return { kind: "failed", ...(failure ?? INTERNAL_FAILURE), upstreamCompleted: false, durationMs: elapsed() };
  }

  const resultInvalid = (stage: string): UpstreamOutcome => ({
    kind: "failed",
    code: "result_invalid",
    message: `The action ran, but its result ${stage} did not match the ${action.id} result schema, so it is not returned.`,
    upstreamCompleted: true,
    durationMs: elapsed(),
  });

  const parsed = action.result.safeParse(raw);
  if (!parsed.success) {
    return resultInvalid("from the upstream API");
  }

  const responsePayload: Record<string, unknown> = { ...options.requestPayload, result: structuredClone(parsed.data) };
  const evaluation = evaluatePolicies(options.policies, {
    tenantId: connection.tenantId,
    agentId: options.requestPayload.agent_id,
    userId: options.requestPayload.user_id ?? undefined,
    toolId: action.id,
    phase: "response",
    payload: responsePayload,
  });
  if (evaluation.decision.effect !== "allow") {
    // A response rule that denies (or asks) withholds the result; asking after the fact is not supported.
    return {
      kind: "withheld",
      code: "response_withheld",
      message: evaluation.decision.reason ?? "A response policy withheld the result.",
      upstreamCompleted: true,
      durationMs: elapsed(),
    };
  }

  applyRedactionsToPayload(responsePayload, evaluation.redactions);
  const redacted = action.result.safeParse(responsePayload.result);
  if (!redacted.success) {
    return resultInvalid("after redaction");
  }
  return {
    kind: "succeeded",
    result: redacted.data,
    redactionCount: evaluation.redactions.length,
    upstreamCompleted: true,
    durationMs: elapsed(),
  };
}
