// Rule preview: how the recent calls for one action would have been decided if a grid cell were
// saved as edited. Read-only: nothing here writes a policy, a cell or a log entry.
//
// The candidate policy set is the tenant's enabled policies, minus the cell's current compiled
// policy, plus the candidate compiled with the real compileGridCell. Each call is evaluated by the
// real evaluatePolicies on the payload the engine saw when the call was made (ToolCall.evaluatedPayload).
import type { Policy, PrismaClient, ToolCall } from "@prisma/client";
import { Prisma } from "@prisma/client";
import {
  GRID_ANY_AGENT,
  evaluatePolicies,
  toLoadedPolicies,
  type GridEffect,
  type LoadedPolicy,
  type StoredPolicyRow,
} from "@gatepoint/policy";

import { displayText } from "../approvals/summary";
import { HttpError } from "../lib/errors";
import { compileGridCell, gridPolicyIdentifier, type GridCell } from "./compileGrid";
import { isCustomCell, POLICY_TO_GRID_EFFECT } from "./gridCells";

/** How many of an action's most recent calls a preview looks at. */
export const PREVIEW_CALL_LIMIT = 50;

/**
 * What a preview cannot tell, sent with every response so the page never has to guess. Words, not
 * codes: the page shows them as they are.
 */
export const PREVIEW_LIMITS = [
  "Long text is shortened when a request is stored, so a condition on a very long field (such as a message body) may decide differently than it would have.",
  "Requests from before previews existed have no stored copy and are skipped.",
  "A preview shows what your rules would decide. It does not show what happened upstream (a request the rules allowed can still have failed) or how many approvals were waiting at the time.",
] as const;

export interface PreviewCall {
  id: string;
  agent: { id: string; name: string };
  at: string;
  /** One safe line: recipient domains and derived facts, never message text or addresses. */
  summary: string;
  /** What the rules decided then (from the decision stored with the call). */
  then: GridEffect;
  /** What the candidate rules decide now. */
  now: GridEffect;
  changed: boolean;
}

export interface PreviewResult {
  action_id: string;
  agent_key: string;
  /** The most recent calls looked at, at most. */
  window: number;
  /** Calls evaluated (those with a stored copy). */
  evaluated: number;
  /** Calls in the same window with no stored copy, which were left out. */
  skipped_without_snapshot: number;
  counts: {
    changed: number;
    unchanged: number;
    /** One entry per kind of change, e.g. ALLOW -> ASK, most frequent first. */
    changes: Array<{ from: GridEffect; to: GridEffect; count: number }>;
  };
  calls: PreviewCall[];
  limits: readonly string[];
}

type CallRow = Pick<ToolCall, "id" | "agentId" | "createdAt" | "status" | "meta" | "evaluatedPayload">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** What the call was decided as when it was made: the stored policy decision, else the call's status. */
export function thenEffect(call: Pick<CallRow, "status" | "meta">): GridEffect {
  const effect = isRecord(call.meta) && isRecord(call.meta.decision) ? call.meta.decision.effect : undefined;
  if (effect === "allow" || effect === "require_approval" || effect === "deny") return POLICY_TO_GRID_EFFECT[effect];
  if (call.status === "DENIED") return "BLOCK";
  if (call.status === "APPROVAL_PENDING") return "ASK";
  return "ALLOW";
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/**
 * A short line about a call from the facts the gateway derived (recipient domains, counts), so a
 * preview never carries message text, subjects, message ids or addresses.
 */
export function previewSummary(actionId: string, payload: Record<string, unknown>): string {
  const derived = isRecord(payload.derived) ? payload.derived : {};
  const domains = Array.isArray(derived.recipient_domains)
    ? derived.recipient_domains.filter((d): d is string => typeof d === "string").map((d) => displayText(d, 60))
    : [];
  const count = typeof derived.recipient_count === "number" ? derived.recipient_count : domains.length;
  const parts: string[] = [];

  switch (actionId) {
    case "gmail.forward":
    case "gmail.create_draft": {
      const verb = actionId === "gmail.forward" ? "Forward" : "Draft";
      const shown = domains.slice(0, 3).join(", ");
      const more = domains.length > 3 ? ` and ${domains.length - 3} more` : "";
      parts.push(
        domains.length
          ? `${verb} to ${plural(count, "recipient")} at ${shown}${more}`
          : `${verb} to ${plural(count, "recipient")}`,
      );
      if (derived.external_recipients === true) parts.push("outside your organization");
      if (typeof derived.attachment_count === "number" && derived.attachment_count > 0) {
        parts.push(plural(derived.attachment_count, "attachment"));
      }
      break;
    }
    case "gmail.get_message":
      parts.push("Read an email");
      break;
    case "gmail.search_messages":
      parts.push("Searched email");
      break;
    default:
      parts.push(displayText(actionId, 60));
  }
  return parts.join(" · ");
}

/** The stored row the candidate would be, shaped like a Policy so the engine loads it as it would the saved one. */
function candidateRow(cell: GridCell, version: number): StoredPolicyRow {
  const document = compileGridCell(cell);
  return {
    id: "preview-candidate",
    tenantId: cell.tenantId,
    agentId: cell.agentKey === GRID_ANY_AGENT ? null : cell.agentKey,
    toolId: cell.actionId,
    version,
    policyIdentifier: document.policy_id,
    name: document.name,
    policyJson: document,
  };
}

/**
 * How the last PREVIEW_CALL_LIMIT calls of `cell.actionId` would be decided under `cell`. For an
 * agent's cell only that agent's calls count; for the "*" cell every agent's do. A cell whose policy
 * was written by hand is a 409, as saving it is.
 */
export async function previewGridCell(
  db: Pick<PrismaClient, "policy" | "toolCall" | "agent" | "ruleGridCell">,
  cell: GridCell,
): Promise<PreviewResult> {
  const { tenantId, agentKey, actionId } = cell;
  const identifier = gridPolicyIdentifier(agentKey, actionId);

  const [policies, existingCell, newest] = await Promise.all([
    db.policy.findMany({ where: { tenantId, isEnabled: true } }),
    db.ruleGridCell.findUnique({ where: { tenantId_agentKey_actionId: { tenantId, agentKey, actionId } } }),
    // Disabled versions keep their numbers, so the next version is after the highest one (savePolicyVersion).
    db.policy.findFirst({
      where: { tenantId, policyIdentifier: identifier },
      orderBy: { version: "desc" },
      select: { version: true },
    }),
  ]);
  const current: Policy | undefined = policies.find((policy) => policy.policyIdentifier === identifier);

  if (isCustomCell(existingCell, current ?? null)) {
    throw new HttpError(
      409,
      "custom_policy",
      `${identifier} was edited as JSON, so the grid cannot change it. Remove that custom rule first.`,
    );
  }

  const candidateSet: LoadedPolicy[] = toLoadedPolicies([
    ...policies.filter((policy) => policy.policyIdentifier !== identifier),
    candidateRow(cell, (newest?.version ?? 0) + 1),
  ]);

  const where: Prisma.ToolCallWhereInput = {
    tenantId,
    actionId,
    ...(agentKey === GRID_ANY_AGENT ? {} : { agentId: agentKey }),
  };
  const snapshots: CallRow[] = await db.toolCall.findMany({
    where: { ...where, evaluatedPayload: { not: Prisma.DbNull } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: PREVIEW_CALL_LIMIT,
    select: { id: true, agentId: true, createdAt: true, status: true, meta: true, evaluatedPayload: true },
  });
  const usable = snapshots.filter((call) => isRecord(call.evaluatedPayload));

  // Calls without a stored copy that fall in the same stretch of time (all of them when fewer than
  // a full window have one).
  const oldest = snapshots.length === PREVIEW_CALL_LIMIT ? snapshots[snapshots.length - 1].createdAt : undefined;
  const agentIds = [...new Set(usable.map((call) => call.agentId))];
  const [skippedWithoutRows, agents] = await Promise.all([
    db.toolCall.count({
      where: {
        ...where,
        evaluatedPayload: { equals: Prisma.DbNull },
        ...(oldest ? { createdAt: { gte: oldest } } : {}),
      },
    }),
    agentIds.length
      ? db.agent.findMany({ where: { tenantId, id: { in: agentIds } }, select: { id: true, name: true } })
      : [],
  ]);
  const skipped = skippedWithoutRows + (snapshots.length - usable.length);
  const agentName = new Map(agents.map((agent) => [agent.id, agent.name || "Unnamed agent"]));

  const calls: PreviewCall[] = usable.map((call) => {
    const payload = call.evaluatedPayload as Record<string, unknown>;
    const evaluation = evaluatePolicies(candidateSet, {
      tenantId,
      agentId: call.agentId,
      toolId: actionId,
      phase: "request",
      payload,
    });
    const then = thenEffect(call);
    const now = POLICY_TO_GRID_EFFECT[evaluation.decision.effect];
    return {
      id: call.id,
      agent: { id: call.agentId, name: agentName.get(call.agentId) ?? "Unnamed agent" },
      at: call.createdAt.toISOString(),
      summary: previewSummary(actionId, payload),
      then,
      now,
      changed: then !== now,
    };
  });

  const changes = new Map<string, { from: GridEffect; to: GridEffect; count: number }>();
  for (const call of calls) {
    if (!call.changed) continue;
    const key = `${call.then}>${call.now}`;
    const entry = changes.get(key) ?? { from: call.then, to: call.now, count: 0 };
    entry.count += 1;
    changes.set(key, entry);
  }
  const changed = calls.filter((call) => call.changed).length;

  return {
    action_id: actionId,
    agent_key: agentKey,
    window: PREVIEW_CALL_LIMIT,
    evaluated: calls.length,
    skipped_without_snapshot: skipped,
    counts: {
      changed,
      unchanged: calls.length - changed,
      changes: [...changes.values()].sort((a, b) => b.count - a.count),
    },
    calls,
    limits: PREVIEW_LIMITS,
  };
}
