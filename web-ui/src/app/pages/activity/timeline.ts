// Groups decision log entries by tool call for the Activity page (and requests.ts): each group runs in chain
// order (requested → decided → approval → executed), and groups are newest first by their latest
// entry. Entries without a tool call (rule and connection changes) are groups of one.
import type { AuditEntry, AuditTone } from '../../data/audit';

export interface AuditGroup {
  key: string;
  toolCallId: string | null;
  /** Oldest first. */
  entries: AuditEntry[];
  latestSeq: bigint;
  /** The request line when it is loaded, else the first loaded entry's line. */
  title: string;
  agentName: string | null;
  startedAt: string;
  outcome: { tone: AuditTone; label: string } | null;
}

const bySeq = (a: AuditEntry, b: AuditEntry) => {
  const x = BigInt(a.seq);
  const y = BigInt(b.seq);
  return x < y ? -1 : x > y ? 1 : 0;
};

const payloadField = (entry: AuditEntry, key: string): unknown =>
  entry.payload && typeof entry.payload === 'object' ? (entry.payload as Record<string, unknown>)[key] : undefined;

/** Where a tool call ended up, from its latest loaded entry. */
export function outcomeOf(last: AuditEntry): AuditGroup['outcome'] {
  switch (last.kind) {
    case 'policy.decided':
      if (last.tone === 'block') return { tone: 'block', label: 'Blocked' };
      if (last.tone === 'ask') return { tone: 'ask', label: 'Held for approval' };
      return { tone: 'allow', label: 'Allowed' };
    case 'approval.requested':
      return { tone: 'ask', label: 'Waiting for approval' };
    case 'approval.decided':
      return payloadField(last, 'decision') === 'approved'
        ? { tone: 'allow', label: 'Approved' }
        : { tone: 'block', label: 'Denied' };
    case 'call.executed':
      if (last.tone === 'allow') return { tone: 'allow', label: 'Done' };
      if (last.tone === 'ask') return { tone: 'ask', label: 'Result withheld' };
      return { tone: 'block', label: 'Failed' };
    case 'call.outcome_unknown':
      return { tone: 'ask', label: 'Outcome unknown' };
    default:
      return null;
  }
}

export function groupEntries(entries: AuditEntry[]): AuditGroup[] {
  const groups = new Map<string, AuditEntry[]>();
  for (const entry of entries) {
    const key = entry.toolCallId ? `call:${entry.toolCallId}` : `seq:${entry.seq}`;
    const list = groups.get(key);
    if (list) {
      if (!list.some((other) => other.seq === entry.seq)) list.push(entry);
    } else {
      groups.set(key, [entry]);
    }
  }

  return [...groups.entries()]
    .map(([key, list]): AuditGroup => {
      const sorted = [...list].sort(bySeq);
      const first = sorted[0];
      const last = sorted[sorted.length - 1];
      const request = sorted.find((entry) => entry.kind === 'call.requested');
      const withAgent = sorted.find((entry) => entry.agent?.name);
      return {
        key,
        toolCallId: first.toolCallId,
        entries: sorted,
        latestSeq: BigInt(last.seq),
        title: (request ?? first).line,
        agentName: withAgent?.agent?.name ?? null,
        startedAt: first.at,
        outcome: first.toolCallId ? outcomeOf(last) : null,
      };
    })
    .sort((a, b) => (a.latestSeq > b.latestSeq ? -1 : a.latestSeq < b.latestSeq ? 1 : 0));
}

/** Appends an older page, ignoring any entry that is already loaded. */
export function mergeEntries(current: AuditEntry[], next: AuditEntry[]): AuditEntry[] {
  const seen = new Set(current.map((entry) => entry.seq));
  return [...current, ...next.filter((entry) => !seen.has(entry.seq))];
}

/** "just now", "3 min ago", "2 h ago". */
export function checkedAgo(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

/** What one entry records, in a few words: "Policy decision", "Rule change". */
const EVENT_LABEL: Record<string, string> = {
  'chain.genesis': 'Log started',
  'call.requested': 'Request',
  'policy.decided': 'Policy decision',
  'approval.requested': 'Approval requested',
  'approval.decided': 'Approval decision',
  'call.executed': 'Execution result',
  'call.outcome_unknown': 'Outcome unknown',
  'rule.changed': 'Rule change',
  'connection.added': 'Connection added',
  'connection.revoked': 'Connection removed',
};

export const eventLabel = (kind: string): string => EVENT_LABEL[kind] ?? kind;

/** The exact local date and time, to the second: "Nov 15, 2026, 10:42:05". */
export const exactTime = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

/** "just now", "4 min ago", "2 h ago", "3 days ago", then the date. */
export function timeAgo(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
