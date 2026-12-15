// The Logs page's data: GET /v1/dashboard/logs (one page of rows), /logs/:logId (one row in full)
// and /logs/filters (what the filters can name). The shapes mirror gateway/src/logs/types.ts.
import { gatewayRequest } from './api';

/** Where a row comes from. Only tool calls today; guardrail events (prompts, local tools) come later. */
export type LogSource = 'tool_call';
export type LogType = 'tool_call' | 'prompt' | 'tool_result' | 'local_tool';
export type LogActorKind = 'user' | 'agent' | 'llm';
export type LogStatus =
  'allowed' | 'asked' | 'approved' | 'denied' | 'expired' | 'blocked' | 'failed' | 'outcome_unknown';

/** A detector that fired on the row; shown as a chip. None are sent yet. */
export interface LogFinding {
  detector: string;
  label: string;
  count?: number;
  action?: 'flagged' | 'redacted' | 'blocked';
}

export interface LogEntry {
  id: string;
  source: LogSource;
  type: LogType;
  at: string;
  input: string | null;
  output: string | null;
  /** restricted: there is a result, but results are for reviewers and admins only. */
  outputKind: 'result' | 'error' | 'decision' | 'none' | 'restricted';
  actor: {
    kind: LogActorKind;
    agent: { id: string; name: string } | null;
    person: { id: string; name: string } | null;
  };
  action: { id: string; title: string } | null;
  connector: { id: string; name: string } | null;
  durationMs: number | null;
  status: LogStatus;
  /**
   * The run the call came from, as its MCP client labeled it (one Code Mode script, say); null or
   * absent when it was not labeled. Client-chosen: it only groups calls.
   */
  executionId?: string | null;
  findings?: LogFinding[];
}

export interface LogDetail extends LogEntry {
  inputFull: { value: unknown; truncated: boolean };
  outputFull: { value: unknown; truncated: boolean } | null;
  error: { code: string | null; message: string | null } | null;
  derived: Record<string, unknown>;
  rule: string | null;
  approval: {
    status: 'pending' | 'approved' | 'denied' | 'expired';
    requestedAt: string;
    decidedAt: string | null;
    decidedBy: string | null;
    decidedVia: 'dashboard' | 'slack' | 'system' | null;
  } | null;
  /** `at` is when it was requested. */
  timing: {
    startedAt: string | null;
    completedAt: string | null;
    durationMs: number | null;
    approvalWaitMs: number | null;
  };
  events: Array<{ at: string; kind: string; line: string; tone: 'allow' | 'ask' | 'block' | 'info' | 'neutral' }>;
}

export interface LogPage {
  entries: LogEntry[];
  nextCursor: string | null;
}

export type LogSort = 'time' | 'duration';
export type LogOrder = 'asc' | 'desc';

export interface LogQuery {
  sort: LogSort;
  order: LogOrder;
  agentId?: string;
  userId?: string;
  connectorId?: string;
  /** Only the calls of this run (LogEntry.executionId). */
  executionId?: string;
  status?: LogStatus;
  /** ISO times: from inclusive, to exclusive. */
  from?: string;
  to?: string;
}

export interface LogFilterOptions {
  agents: Array<{ id: string; name: string }>;
  people: Array<{ id: string; name: string }>;
  connectors: Array<{ id: string; name: string }>;
}

export function fetchLogsPage(query: LogQuery, limit: number, cursor?: string | null): Promise<LogPage> {
  const params = new URLSearchParams({ limit: String(limit), sort: query.sort, order: query.order });
  if (cursor) params.set('cursor', cursor);
  if (query.agentId) params.set('agent_id', query.agentId);
  if (query.userId) params.set('user_id', query.userId);
  if (query.connectorId) params.set('connector_id', query.connectorId);
  if (query.executionId) params.set('execution_id', query.executionId);
  if (query.status) params.set('status', query.status);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  return gatewayRequest<LogPage>(`/v1/dashboard/logs?${params}`);
}

export async function fetchLogEntry(id: string): Promise<LogDetail> {
  const body = await gatewayRequest<{ entry: LogDetail }>(`/v1/dashboard/logs/${encodeURIComponent(id)}`);
  return body.entry;
}

export function fetchLogFilters(): Promise<LogFilterOptions> {
  return gatewayRequest<LogFilterOptions>('/v1/dashboard/logs/filters');
}
