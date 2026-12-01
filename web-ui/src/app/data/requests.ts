// One agent request (a tool call) as Overview, request search and Activity show it: who asked for
// what, what the policy decided, and, separately, what happened when it ran. Built from the decision
// log's entries for the call (GET /v1/dashboard/audit), grouped by ../pages/activity/timeline.ts.
import type { StatusTone } from '../ui/kit';
import { fetchAuditPage, type AuditEntry } from './audit';
import { groupEntries, type AuditGroup } from '../pages/activity/timeline';
import type { ApprovalItem } from './types';

/** What the rules decided. unknown: the decision is not in the entries loaded. */
export type PolicyDecision = 'allow' | 'ask' | 'block' | 'unknown';

/**
 * What happened to the action itself.
 * awaiting_approval: held until a person decides. waiting_execution: approved, the agent has not
 * picked it up yet. executing: running now. completed / withheld: it ran (withheld: the agent did not
 * get the result). failed: it ran and failed. unknown_outcome: the gateway stopped while it ran, so it
 * may or may not have gone through. not_run: blocked before it ran. denied / expired: a person said no,
 * or nobody answered in time. not_recorded: no outcome is in the log.
 */
export type ExecutionState =
  | 'awaiting_approval'
  | 'waiting_execution'
  | 'executing'
  | 'completed'
  | 'withheld'
  | 'failed'
  | 'unknown_outcome'
  | 'not_run'
  | 'denied'
  | 'expired'
  | 'not_recorded';

export const DECISION_STATUS: Record<PolicyDecision, { label: string; tone: StatusTone }> = {
  allow: { label: 'Allowed', tone: 'done' },
  ask: { label: 'Approval required', tone: 'wait' },
  block: { label: 'Blocked', tone: 'block' },
  unknown: { label: 'Not recorded', tone: 'neutral' },
};

export const EXECUTION_STATUS: Record<ExecutionState, { label: string; tone: StatusTone }> = {
  awaiting_approval: { label: 'Awaiting approval', tone: 'wait' },
  waiting_execution: { label: 'Waiting for execution', tone: 'info' },
  executing: { label: 'Executing', tone: 'info' },
  completed: { label: 'Completed', tone: 'done' },
  withheld: { label: 'Completed, result withheld', tone: 'done' },
  failed: { label: 'Failed', tone: 'block' },
  unknown_outcome: { label: 'Outcome unknown', tone: 'block' },
  not_run: { label: 'Did not run', tone: 'neutral' },
  denied: { label: 'Denied', tone: 'block' },
  expired: { label: 'Expired', tone: 'neutral' },
  not_recorded: { label: 'No result recorded', tone: 'neutral' },
};

export interface AgentRequest {
  /** The tool call id. */
  id: string;
  /** The gateway's line for the request, e.g. "coding-agent asked to forward an email to …". */
  title: string;
  agentName: string | null;
  agentId: string | null;
  /** When the request was made. */
  at: string;
  decision: PolicyDecision;
  execution: ExecutionState;
  /** Set when a person was asked: the request opens in Approvals. */
  approvalId: string | null;
  entries: AuditEntry[];
}

const payloadField = (entry: AuditEntry, key: string): unknown =>
  entry.payload && typeof entry.payload === 'object' ? (entry.payload as Record<string, unknown>)[key] : undefined;

/** An allowed call with no outcome after this long is shown as "No result recorded", not "Executing". */
const EXECUTING_GRACE_MS = 2 * 60_000;

/** The request one tool call's entries describe. */
export function toRequest(group: AuditGroup, now: number = Date.now()): AgentRequest {
  let decision: PolicyDecision = 'unknown';
  let execution: ExecutionState = 'not_recorded';
  let allowedAt: string | null = null;
  for (const entry of group.entries) {
    switch (entry.kind) {
      case 'policy.decided':
        decision = entry.tone === 'allow' || entry.tone === 'ask' || entry.tone === 'block' ? entry.tone : 'unknown';
        execution = decision === 'ask' ? 'awaiting_approval' : decision === 'block' ? 'not_run' : 'executing';
        allowedAt = decision === 'allow' ? entry.at : null;
        break;
      case 'approval.requested':
        execution = 'awaiting_approval';
        break;
      case 'approval.decided':
        if (payloadField(entry, 'decision') === 'approved') {
          execution = 'waiting_execution';
        } else {
          execution = payloadField(entry, 'reason') === 'expired' ? 'expired' : 'denied';
        }
        break;
      case 'call.executed':
        execution = entry.tone === 'allow' ? 'completed' : entry.tone === 'ask' ? 'withheld' : 'failed';
        break;
      case 'call.outcome_unknown':
        execution = 'unknown_outcome';
        break;
      default:
        break;
    }
  }
  if (execution === 'executing' && allowedAt && now - Date.parse(allowedAt) > EXECUTING_GRACE_MS) {
    execution = 'not_recorded';
  }
  const approvalEntry = group.entries.find((entry) => entry.approvalId);
  const withAgent = group.entries.find((entry) => entry.agent);
  // The gateway's line starts "<agent> · " ; the agent has its own field, so the title leaves it out.
  const prefix = group.agentName ? `${group.agentName} · ` : null;
  const title = prefix && group.title.startsWith(prefix) ? group.title.slice(prefix.length) : group.title;
  return {
    id: group.toolCallId ?? group.key,
    title,
    agentName: group.agentName,
    agentId: withAgent?.agent?.id ?? null,
    at: group.startedAt,
    decision,
    execution,
    approvalId: approvalEntry?.approvalId ?? null,
    entries: group.entries,
  };
}

/** The execution state the approvals API reports for a held call, in the same words. */
export function approvalExecution(item: Pick<ApprovalItem, 'status' | 'outcome'>): ExecutionState {
  if (item.status === 'pending') return 'awaiting_approval';
  if (item.status === 'denied') return 'denied';
  if (item.status === 'expired') return 'expired';
  switch (item.outcome) {
    case 'executing':
      return 'executing';
    case 'succeeded':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'outcome_unknown':
      return 'unknown_outcome';
    default:
      return 'waiting_execution';
  }
}

/** Where a request opens: its approval when a person was asked, else its record in Activity. */
export const requestHref = (request: Pick<AgentRequest, 'id' | 'approvalId'>) =>
  request.approvalId
    ? `/approvals/${encodeURIComponent(request.approvalId)}`
    : `/activity?request=${encodeURIComponent(request.id)}`;

/** Decision log kinds that belong to a tool call. */
export const CALL_KINDS = [
  'call.requested',
  'policy.decided',
  'approval.requested',
  'approval.decided',
  'call.executed',
  'call.outcome_unknown',
].join(',');

/**
 * The newest requests, newest first, from one page of call entries (up to 100, the gateway's limit).
 * With more entries behind the page the oldest call may be cut off mid-way, so it is left out.
 */
export async function fetchRecentRequests(entries = 100): Promise<AgentRequest[]> {
  const page = await fetchAuditPage({ kind: CALL_KINDS }, null, entries);
  const groups = groupEntries(page.entries).filter((group) => group.toolCallId);
  if (page.nextCursor && groups.length > 1) groups.pop();
  const now = Date.now();
  return groups.map((group) => toRequest(group, now));
}

/** Requests whose title or agent contains every word of `query`, ignoring case. */
export function searchRequests(requests: AgentRequest[], query: string): AgentRequest[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return requests;
  return requests.filter((request) => {
    const text = `${request.title} ${request.agentName ?? ''}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
