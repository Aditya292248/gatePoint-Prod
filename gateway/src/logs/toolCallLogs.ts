/**
 * The tool_call source of the Logs page: one row per ToolCall, with its pre-execution Approval and,
 * in the detail, its decision log entries. Every query is scoped by the caller's tenant; names
 * resolve only to this tenant's agents and members.
 *
 * Tool results are shown only to REVIEWER and up (`showResults`); a VIEWER sees what Activity
 * shows: the request, the decision, errors and timing.
 *
 * Status is derived from the call's status, its error code and its approval (statusOf), and the
 * status filter is the same rule written as a Prisma where (whereForStatus); logs.db.test.ts checks
 * that a filtered page only holds rows of that status.
 */
import {
  ApprovalDecidedVia,
  ApprovalKind,
  ApprovalStatus,
  Prisma,
  ToolCallStatus,
  type Approval,
  type ToolCall,
} from "@prisma/client";

import { APPROVAL_EXPIRED, DENIED_BY_REVIEWER } from "../approvals/decide";
import { storedDerivedFacts } from "../approvals/summary";
import { callArgsSummary, describeEntry, type DescribeContext } from "../audit/describe";
import { connectorRegistry } from "../pipeline/connectors";
import { prisma } from "../prisma";
import { LOGS_CONFIG } from "./config";
import { detailValue, previewLine, previewOf, redactForDisplay } from "./preview";
import type { LogDetail, LogEntry, LogEvent, LogStatus } from "./types";

const POLICY_DENIED = "policy_denied";
const RESPONSE_WITHHELD = "response_withheld";

export type LogSort = "time" | "duration";
export type LogOrder = "asc" | "desc";

export interface LogFilters {
  agentId?: string;
  userId?: string;
  connectorId?: string;
  statuses?: LogStatus[];
  from?: Date;
  to?: Date;
}

/** Where the next page starts: strictly after this row in the page's order. */
export interface LogPosition {
  /** The sort key of the last row: an ISO time, a duration in ms, or null (no duration). */
  k: string | null;
  id: string;
}

const APPROVAL_SELECT = {
  status: true,
  decidedVia: true,
  decidedAt: true,
  decidedByUserId: true,
  createdAt: true,
} satisfies Prisma.ApprovalSelect;

type ApprovalRow = Pick<Approval, keyof typeof APPROVAL_SELECT>;

// Not args: a held call keeps them in full, attachments included. The input preview reads the
// bounded copy in evaluatedPayload.args, which every connector action has.
const LIST_SELECT = {
  id: true,
  agentId: true,
  userId: true,
  toolId: true,
  actionId: true,
  status: true,
  evaluatedPayload: true,
  meta: true,
  response: true,
  errorCode: true,
  errorMessage: true,
  durationMs: true,
  createdAt: true,
  startedAt: true,
  completedAt: true,
  approvals: {
    where: { kind: ApprovalKind.PRE_EXECUTION },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: APPROVAL_SELECT,
  },
} satisfies Prisma.ToolCallSelect;

type CallRow = Pick<ToolCall, Exclude<keyof typeof LIST_SELECT, "approvals">> & { approvals: ApprovalRow[] };

// ---------- Status ----------

const approvedByPerson: Prisma.ApprovalWhereInput = {
  kind: ApprovalKind.PRE_EXECUTION,
  status: ApprovalStatus.APPROVED,
};

/** The row's status: see LogStatus. */
export function statusOf(call: Pick<CallRow, "status" | "errorCode">, approval: ApprovalRow | null): LogStatus {
  switch (call.status) {
    case ToolCallStatus.APPROVAL_PENDING:
      return "asked";
    case ToolCallStatus.FAILED:
      return "failed";
    case ToolCallStatus.OUTCOME_UNKNOWN:
      return "outcome_unknown";
    case ToolCallStatus.DENIED:
      if (call.errorCode === DENIED_BY_REVIEWER.code) return "denied";
      if (call.errorCode === APPROVAL_EXPIRED.code) return "expired";
      return "blocked";
    default:
      // SUCCEEDED, EXECUTING, APPROVED and the legacy PENDING. A SUCCEEDED call with an error code
      // ran upstream, but its result was withheld by a response rule (blocked) or did not validate
      // (result_invalid: failed); see executeAction.ts recordOutcome.
      if (call.errorCode === RESPONSE_WITHHELD) return "blocked";
      if (call.errorCode !== null) return "failed";
      return approval?.status === ApprovalStatus.APPROVED ? "approved" : "allowed";
  }
}

/** statusOf as a filter. */
export function whereForStatus(status: LogStatus): Prisma.ToolCallWhereInput {
  const ran = [ToolCallStatus.SUCCEEDED, ToolCallStatus.EXECUTING, ToolCallStatus.APPROVED, ToolCallStatus.PENDING];
  switch (status) {
    case "asked":
      return { status: ToolCallStatus.APPROVAL_PENDING };
    case "failed":
      return {
        OR: [
          { status: ToolCallStatus.FAILED },
          { status: { in: ran }, errorCode: { not: null }, NOT: { errorCode: RESPONSE_WITHHELD } },
        ],
      };
    case "outcome_unknown":
      return { status: ToolCallStatus.OUTCOME_UNKNOWN };
    case "denied":
      return { status: ToolCallStatus.DENIED, errorCode: DENIED_BY_REVIEWER.code };
    case "expired":
      return { status: ToolCallStatus.DENIED, errorCode: APPROVAL_EXPIRED.code };
    case "blocked":
      return {
        OR: [
          {
            status: ToolCallStatus.DENIED,
            OR: [{ errorCode: null }, { errorCode: { notIn: [DENIED_BY_REVIEWER.code, APPROVAL_EXPIRED.code] } }],
          },
          { status: { in: ran }, errorCode: RESPONSE_WITHHELD },
        ],
      };
    case "approved":
      return { status: { in: ran }, errorCode: null, approvals: { some: approvedByPerson } };
    case "allowed":
      return { status: { in: ran }, errorCode: null, approvals: { none: approvedByPerson } };
  }
}

// ---------- Query ----------

/** Connector actions of `connectorId`, from the registry. */
function actionIdsOf(connectorId: string): string[] {
  return connectorRegistry.actions.filter((action) => action.connectorId === connectorId).map((action) => action.id);
}

function filterWhere(tenantId: string, filters: LogFilters): Prisma.ToolCallWhereInput {
  const and: Prisma.ToolCallWhereInput[] = [{ tenantId }];
  if (filters.agentId) and.push({ agentId: filters.agentId });
  if (filters.userId) and.push({ userId: filters.userId });
  if (filters.connectorId) and.push({ actionId: { in: actionIdsOf(filters.connectorId) } });
  if (filters.from || filters.to) {
    and.push({
      createdAt: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lt: filters.to } : {}) },
    });
  }
  if (filters.statuses && filters.statuses.length > 0) and.push({ OR: filters.statuses.map(whereForStatus) });
  return { AND: and };
}

function afterWhere(sort: LogSort, order: LogOrder, after: LogPosition): Prisma.ToolCallWhereInput {
  const beyond = order === "desc" ? "lt" : "gt";
  if (sort === "time") {
    const at = new Date(after.k ?? 0);
    return { OR: [{ createdAt: { [beyond]: at } }, { createdAt: at, id: { [beyond]: after.id } }] };
  }
  // Calls without a duration come last in either order.
  if (after.k === null) return { durationMs: null, id: { [beyond]: after.id } };
  const ms = Number(after.k);
  return {
    OR: [{ durationMs: { [beyond]: ms } }, { durationMs: ms, id: { [beyond]: after.id } }, { durationMs: null }],
  };
}

function orderBy(sort: LogSort, order: LogOrder): Prisma.ToolCallOrderByWithRelationInput[] {
  return sort === "time"
    ? [{ createdAt: order }, { id: order }]
    : [{ durationMs: { sort: order, nulls: "last" } }, { id: order }];
}

export function positionOf(sort: LogSort, row: Pick<CallRow, "createdAt" | "durationMs" | "id">): LogPosition {
  const k = sort === "time" ? row.createdAt.toISOString() : row.durationMs === null ? null : String(row.durationMs);
  return { k, id: row.id };
}

// ---------- Names ----------

interface Names {
  agentName: (id: string | null | undefined) => string | null;
  userName: (id: string | null | undefined) => string | null;
}

async function loadNames(tenantId: string, agentIds: Iterable<string>, userIds: Iterable<string>): Promise<Names> {
  const agents = [...new Set(agentIds)];
  const users = [...new Set(userIds)];
  const [agentRows, members] = await Promise.all([
    agents.length
      ? prisma.agent.findMany({ where: { tenantId, id: { in: agents } }, select: { id: true, name: true } })
      : [],
    // Only members of this tenant: a user id on a call never resolves to someone outside it.
    users.length
      ? prisma.tenantMembership.findMany({
          where: { tenantId, userId: { in: users } },
          select: { user: { select: { id: true, displayName: true, email: true } } },
        })
      : [],
  ]);
  const agentNames = new Map(agentRows.map((agent) => [agent.id, agent.name || "Unnamed agent"]));
  const userNames = new Map(members.map(({ user }) => [user.id, user.displayName || user.email]));
  return {
    agentName: (id) => (id ? (agentNames.get(id) ?? null) : null),
    userName: (id) => (id ? (userNames.get(id) ?? null) : null),
  };
}

// ---------- Rows ----------

type Json = Prisma.JsonValue;

const record = (value: Json | null | undefined): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** The args the policy saw, bounded at storage (evaluatedPayload.args). */
function storedArgs(call: Pick<CallRow, "evaluatedPayload">): unknown {
  return record(call.evaluatedPayload)?.args;
}

/** The request-phase decision executeAction kept in ToolCall.meta. */
function storedDecision(call: Pick<CallRow, "meta">): Record<string, unknown> | null {
  return record(record(call.meta)?.decision as Json);
}

function ruleLine(call: CallRow, names: Names): string | null {
  const decision = storedDecision(call);
  if (!decision) return null;
  return describeEntry("policy.decided", decision, names).line;
}

function outputOf(
  call: CallRow,
  status: LogStatus,
  names: Names,
  showResults: boolean,
): Pick<LogEntry, "output" | "outputKind"> {
  switch (status) {
    case "allowed":
    case "approved": {
      if (call.response === null) return { output: null, outputKind: "none" };
      if (!showResults) return { output: null, outputKind: "restricted" };
      const output = previewOf(call.response);
      return output ? { output, outputKind: "result" } : { output: null, outputKind: "none" };
    }
    case "failed":
    case "outcome_unknown": {
      const text = [call.errorCode, call.errorMessage].filter(Boolean).join(": ");
      return { output: previewLine(text || "The outcome was not recorded."), outputKind: "error" };
    }
    case "asked":
      return {
        output: previewLine(ruleLine(call, names) ?? "Waiting for a person to approve"),
        outputKind: "decision",
      };
    case "blocked": {
      const text = call.errorCode === POLICY_DENIED ? ruleLine(call, names) : null;
      return { output: previewLine(text ?? call.errorMessage), outputKind: "decision" };
    }
    default:
      return { output: previewLine(call.errorMessage), outputKind: "decision" };
  }
}

function toEntry(call: CallRow, args: unknown, names: Names, showResults: boolean): LogEntry {
  const approval = call.approvals[0] ?? null;
  const status = statusOf(call, approval);
  const actionId = call.actionId ?? call.toolId;
  const action = connectorRegistry.findAction(actionId);
  const connector = action ? connectorRegistry.connector(action.connectorId) : undefined;
  const agentName = names.agentName(call.agentId);
  const personName = names.userName(call.userId);
  return {
    id: call.id,
    source: "tool_call",
    type: "tool_call",
    at: call.createdAt.toISOString(),
    input: previewOf(args),
    ...outputOf(call, status, names, showResults),
    actor: {
      kind: "agent",
      agent: { id: call.agentId, name: agentName ?? "Removed agent" },
      person: call.userId && personName ? { id: call.userId, name: personName } : null,
    },
    action: { id: actionId, title: action?.title ?? actionId },
    connector: connector ? { id: connector.manifest.id, name: connector.manifest.name } : null,
    durationMs: call.durationMs,
    status,
  };
}

export interface LogPage {
  entries: LogEntry[];
  /** The last row's position when there is a next page. */
  next: LogPosition | null;
}

export async function listToolCallLogs(options: {
  tenantId: string;
  filters: LogFilters;
  sort: LogSort;
  order: LogOrder;
  limit: number;
  after: LogPosition | null;
  /** REVIEWER and up: include result previews. */
  showResults: boolean;
}): Promise<LogPage> {
  const { tenantId, sort, order, limit, after, showResults } = options;
  const where = filterWhere(tenantId, options.filters);
  const rows = await prisma.toolCall.findMany({
    where: after ? { AND: [where, afterWhere(sort, order, after)] } : where,
    orderBy: orderBy(sort, order),
    take: limit + 1,
    select: LIST_SELECT,
  });
  const page = rows.slice(0, limit);
  const names = await loadNames(
    tenantId,
    page.map((row) => row.agentId),
    page.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  return {
    entries: page.map((row) => toEntry(row, storedArgs(row) ?? null, names, showResults)),
    next: rows.length > limit ? positionOf(sort, page[page.length - 1]) : null,
  };
}

// ---------- Detail ----------

const DECIDED_VIA: Record<ApprovalDecidedVia, "dashboard" | "slack" | "system"> = {
  DASHBOARD: "dashboard",
  SLACK: "slack",
  SYSTEM: "system",
};

// A PENDING approval past its expiry stays "pending" until the sweeper denies it, as the row's
// status stays "asked": the list and the drawer always agree.
function approvalStatus(approval: ApprovalRow): NonNullable<LogDetail["approval"]>["status"] {
  if (approval.status === ApprovalStatus.PENDING) return "pending";
  if (approval.status === ApprovalStatus.DENIED && approval.decidedVia === ApprovalDecidedVia.SYSTEM) return "expired";
  return approval.status === ApprovalStatus.APPROVED ? "approved" : "denied";
}

function decidedBy(approval: ApprovalRow, names: Names): string | null {
  if (!approval.decidedAt) return null;
  if (approval.decidedVia === ApprovalDecidedVia.SYSTEM) return "Gatepoint (nobody answered in time)";
  if (!approval.decidedByUserId) return "An operator (root token)";
  return names.userName(approval.decidedByUserId) ?? "A former member";
}

interface EventRow {
  at: Date;
  kind: string;
  payload: Json;
}

/** One tool call of this tenant, with everything the drawer shows; null when the tenant has no such call. */
// The decision log kinds of a tool call: with the call's time, they let Postgres use the
// (tenantId, kind, at) index instead of reading the tenant's whole log.
const CALL_EVENT_KINDS = [
  "call.requested",
  "policy.decided",
  "approval.requested",
  "approval.decided",
  "call.executed",
  "call.outcome_unknown",
];
// Entries carry the gateway's clock and createdAt the database's: allow for skew between them.
const CLOCK_SKEW_MS = 5 * 60_000;

export async function getToolCallLog(
  tenantId: string,
  id: string,
  options: { showResults: boolean },
): Promise<LogDetail | null> {
  const call = await prisma.toolCall.findFirst({
    where: { id, tenantId },
    select: { ...LIST_SELECT, args: true },
  });
  if (!call) return null;

  const events = await prisma.$queryRaw<EventRow[]>`
    SELECT d."at", d."kind", d."payload"
    FROM "DecisionLog" d
    WHERE d."tenantId" = ${tenantId}
      AND d."kind" IN (${Prisma.join(CALL_EVENT_KINDS)})
      AND d."at" >= ${new Date(call.createdAt.getTime() - CLOCK_SKEW_MS)}
      AND d."payload"->>'toolCallId' = ${id}
    ORDER BY d."seq" ASC
    LIMIT ${LOGS_CONFIG.maxEventsPerCall}
  `;
  const approval = call.approvals[0] ?? null;
  const userIds = [call.userId, approval?.decidedByUserId].filter((value): value is string => !!value);
  for (const event of events) {
    const decider = record(event.payload)?.decidedByUserId;
    if (typeof decider === "string") userIds.push(decider);
  }
  const names = await loadNames(tenantId, [call.agentId], userIds);

  const args = storedArgs(call) ?? call.args;
  const entry = toEntry(call, args, names, options.showResults);
  const ctx: DescribeContext = {
    ...names,
    call: {
      agentId: call.agentId,
      userId: call.userId,
      actionId: call.actionId,
      ...callArgsSummary(call.actionId, args),
    },
  };
  const logEvents: LogEvent[] = events.map((event) => ({
    at: event.at.toISOString(),
    kind: event.kind,
    ...describeEntry(event.kind, record(event.payload) ?? {}, ctx),
  }));
  // The decision log's own line for the decision, else the one rebuilt from the call's stored decision.
  const decided = logEvents.find((event) => event.kind === "policy.decided");
  const hasOutput = entry.outputKind === "result";
  const failedOrRefused = call.errorCode !== null || call.errorMessage !== null;

  return {
    ...entry,
    inputFull: detailValue(args ?? null),
    outputFull: hasOutput && call.response !== null ? detailValue(call.response) : null,
    error: failedOrRefused
      ? {
          code: previewLine(call.errorCode),
          message: previewLine(call.errorMessage, LOGS_CONFIG.detail.maxStringChars),
        }
      : null,
    derived: (redactForDisplay(storedDerivedFacts(call.evaluatedPayload) ?? {}) as Record<string, unknown>) ?? {},
    rule: decided?.line ?? ruleLine(call, names),
    approval: approval
      ? {
          status: approvalStatus(approval),
          requestedAt: approval.createdAt.toISOString(),
          decidedAt: approval.decidedAt?.toISOString() ?? null,
          decidedBy: decidedBy(approval, names),
          decidedVia: approval.decidedVia ? DECIDED_VIA[approval.decidedVia] : null,
        }
      : null,
    timing: {
      startedAt: call.startedAt?.toISOString() ?? null,
      completedAt: call.completedAt?.toISOString() ?? null,
      durationMs: call.durationMs,
      approvalWaitMs: approval?.decidedAt ? approval.decidedAt.getTime() - call.createdAt.getTime() : null,
    },
    events: logEvents,
  };
}

// ---------- Filter options ----------

/** The agents, people and connectors the filters can name: only what this tenant's calls can show. */
export async function logFilterOptions(tenantId: string) {
  const [agents, users] = await Promise.all([
    prisma.agent.findMany({ where: { tenantId }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    // GROUP BY in Postgres (findMany's distinct is applied in memory, over every row).
    prisma.toolCall.groupBy({ by: ["userId"], where: { tenantId, userId: { not: null } } }),
  ]);
  const names = await loadNames(
    tenantId,
    [],
    users.flatMap((row) => (row.userId ? [row.userId] : [])),
  );
  const people = users
    .flatMap((row) => {
      const name = names.userName(row.userId);
      return row.userId && name ? [{ id: row.userId, name }] : [];
    })
    .sort((x, y) => x.name.localeCompare(y.name));
  return {
    agents: agents.map((agent) => ({ id: agent.id, name: agent.name || "Unnamed agent" })),
    people,
    connectors: connectorRegistry.manifests.map((manifest) => ({ id: manifest.id, name: manifest.name })),
  };
}
