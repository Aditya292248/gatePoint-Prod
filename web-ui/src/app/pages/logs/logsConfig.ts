// Everything the Logs table is configured by, in one place: its columns, the page size, and the
// words and tones for statuses, row types and actors. The preview length is the gateway's
// (gateway/src/logs/config.ts): rows arrive already cut, so the table only lays them out.
import type { LogActorKind, LogEntry, LogSort, LogStatus, LogType } from '../../data/logs';
import type { StatusTone } from '../../ui/kit';

/** Rows per page (the gateway allows up to 100). */
export const LOGS_PAGE_SIZE = 50;

export type LogColumnId = 'at' | 'input' | 'output' | 'type' | 'actor' | 'duration' | 'status' | 'findings';

export interface LogColumn {
  id: LogColumnId;
  label: string;
  /** Set for a column the table can be sorted by (on the gateway, so paging stays correct). */
  sort?: LogSort;
  align?: 'left' | 'right';
  /** Width for the dense fixed layout; columns without one share what is left (Input and Output). */
  className?: string;
  /** Shown only when a row on the page has data for it (detectors arrive with guardrail events). */
  whenPresent?: (entry: LogEntry) => boolean;
}

/** The table's columns, in order. The eye button column is always last. */
export const LOG_COLUMNS: readonly LogColumn[] = [
  { id: 'at', label: 'Timestamp', sort: 'time', className: 'w-[9.5rem]' },
  { id: 'input', label: 'Input', className: 'max-lg:min-w-[14rem]' },
  { id: 'output', label: 'Output', className: 'max-lg:min-w-[14rem]' },
  { id: 'type', label: 'Type', className: 'w-[5.5rem]' },
  { id: 'actor', label: 'Actor', className: 'w-[11rem]' },
  { id: 'duration', label: 'Duration', sort: 'duration', align: 'right', className: 'w-[6.25rem]' },
  { id: 'status', label: 'Status', className: 'w-[9.5rem]' },
  {
    id: 'findings',
    label: 'Detectors',
    className: 'w-[10rem]',
    whenPresent: (entry) => Boolean(entry.findings?.length),
  },
];

export const LOG_STATUS: Record<LogStatus, { label: string; tone: StatusTone; filterLabel: string }> = {
  allowed: { label: 'Allowed', tone: 'done', filterLabel: 'Allowed' },
  asked: { label: 'Asked · waiting', tone: 'wait', filterLabel: 'Asked, waiting' },
  approved: { label: 'Asked → approved', tone: 'done', filterLabel: 'Asked, then approved' },
  denied: { label: 'Asked → denied', tone: 'block', filterLabel: 'Asked, then denied' },
  expired: { label: 'Asked → expired', tone: 'neutral', filterLabel: 'Asked, then expired' },
  blocked: { label: 'Blocked', tone: 'block', filterLabel: 'Blocked' },
  failed: { label: 'Failed', tone: 'block', filterLabel: 'Failed' },
  outcome_unknown: { label: 'Outcome unknown', tone: 'block', filterLabel: 'Outcome unknown' },
  redacted: { label: 'Redacted', tone: 'info', filterLabel: 'Redacted' },
};

/** The statuses the filter offers ("redacted" joins when guardrail events do). */
export const STATUS_FILTERS: readonly LogStatus[] = [
  'allowed',
  'asked',
  'approved',
  'denied',
  'expired',
  'blocked',
  'failed',
  'outcome_unknown',
];

export const LOG_TYPE_LABEL: Record<LogType, string> = {
  tool_call: 'Tool call',
  prompt: 'Prompt',
  tool_result: 'Tool result',
  local_tool: 'Local tool',
};

export const ACTOR_LABEL: Record<LogActorKind, string> = {
  user: 'User',
  agent: 'Agent',
  llm: 'LLM',
};

/** "212 ms", "1.2 s", "2 min 5 s"; null when nothing ran. */
export function formatDuration(ms: number | null): string | null {
  if (ms === null) return null;
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} min${seconds ? ` ${seconds} s` : ''}`;
}

/** "Dec 10, 14:05:09": dense, with seconds, in the viewer's time zone. */
export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
