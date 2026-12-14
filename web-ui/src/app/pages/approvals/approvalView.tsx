// Pieces the approvals list and detail share: the clock, the countdown and relative times, the
// decided-by line, the grouping of a run's requests, and the toast copy for a decision (of one
// request or of a run's) or a failed one.
import { useEffect, useState } from 'react';
import type { ToastOptions } from '../../../ui';
import { GatewayError, type RunDecision } from '../../data/api';
import type { ApprovalDecision, ApprovalItem } from '../../data/types';

/** How often both approval pages reload from the gateway. */
export const POLL_MS = 5_000;

/** The current time, updated every `intervalMs`. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** "just now", "4 min ago", "2 h ago", or the date. */
export function timeAgo(iso: string, now: number): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** "14:05" under an hour, "2 h 5 min" above; null once it has passed. */
export function timeLeft(expiresAt: string | null, now: number): string | null {
  if (!expiresAt) return null;
  const seconds = Math.floor((new Date(expiresAt).getTime() - now) / 1000);
  if (seconds <= 0) return null;
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  const minutes = Math.floor(seconds / 60);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export const isExpired = (item: Pick<ApprovalItem, 'expiresAt'>, now: number) =>
  !item.expiresAt || new Date(item.expiresAt).getTime() <= now;

const VIA: Record<NonNullable<ApprovalItem['decidedVia']>, string> = {
  dashboard: 'in Gatepoint',
  slack: 'in Slack',
  system: 'by Gatepoint',
};

/** "Denied by sam@acme.com in Slack · 3 min ago", or "No answer in time · 1 h ago". */
export function decidedLine(item: ApprovalItem, now: number): string {
  const when = item.decidedAt ?? item.expiresAt ?? item.createdAt;
  if (item.status === 'expired') return `No answer in time · ${timeAgo(when, now)}`;
  const verb = item.status === 'approved' ? 'Approved' : 'Denied';
  const who = item.decidedBy ? ` by ${item.decidedBy}` : '';
  const via = item.decidedVia ? ` ${VIA[item.decidedVia]}` : '';
  return `${verb}${who}${via} · ${timeAgo(when, now)}`;
}

/** A row of the pending list: one request, or the requests of one run for one action. */
export type PendingRow = { kind: 'one'; item: ApprovalItem } | { kind: 'run'; key: string; items: ApprovalItem[] };

/** Requests of one run: the same run id, action, agent and person. Null for a request without a run. */
const runKey = (item: ApprovalItem) =>
  item.executionId ? [item.executionId, item.actionId, item.agentId, item.userId ?? ''].join('\u0000') : null;

/**
 * Groups waiting requests that came from one run (the same run id, action, agent and person: what
 * the gateway's "Approve all" accepts) into one row, where its newest request is. A run with a single
 * request, and a request without a run, stay rows of their own. Order is kept otherwise.
 */
export function groupRuns(items: readonly ApprovalItem[]): PendingRow[] {
  const runs = new Map<string, ApprovalItem[]>();
  for (const item of items) {
    const key = runKey(item);
    if (key) runs.set(key, [...(runs.get(key) ?? []), item]);
  }
  const placed = new Set<string>();
  const rows: PendingRow[] = [];
  for (const item of items) {
    const key = runKey(item);
    const run = key ? runs.get(key) : undefined;
    if (!key || !run || run.length < 2) {
      rows.push({ kind: 'one', item });
    } else if (!placed.has(key)) {
      placed.add(key);
      rows.push({ kind: 'run', key, items: run });
    }
  }
  return rows;
}

export const NOT_A_REVIEWER = 'Only reviewers and admins can approve or deny requests.';

export const decidedToast = (decision: ApprovalDecision, item: ApprovalItem): ToastOptions =>
  decision === 'approve'
    ? {
        tone: 'success',
        title: 'Approved',
        description: `It runs when ${item.agentName} picks up your answer.`,
      }
    : { tone: 'success', title: 'Denied', description: `${item.agentName} was told no. Nothing was sent.` };

const requests = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;

/** The toast for "Approve all" or "Deny all": how many were decided, and how many were skipped. */
export function runDecidedToast(decision: ApprovalDecision, result: RunDecision, agentName: string): ToastOptions {
  const verb = decision === 'approve' ? 'Approved' : 'Denied';
  if (result.decided === 0) {
    return {
      tone: 'warning',
      title: `Nothing was ${verb.toLowerCase()}`,
      description:
        result.results.find((entry) => entry.error)?.error?.message ??
        'These requests were already decided or expired.',
    };
  }
  const title = `${verb} ${requests(result.decided)}`;
  if (result.skipped > 0) {
    return {
      tone: 'warning',
      title,
      description: `${requests(result.skipped)} skipped: already decided, expired, or not yours to decide.`,
    };
  }
  return decision === 'approve'
    ? { tone: 'success', title, description: `Each runs once, when ${agentName} picks up your answer.` }
    : { tone: 'success', title, description: `${agentName} was told no. Nothing was sent.` };
}

/** The toast for a decision the gateway refused; the page has already put the request back. */
export function failedToast(error: unknown): ToastOptions {
  if (error instanceof GatewayError) {
    if (error.code === 'approval_expired') {
      return {
        tone: 'warning',
        title: 'This request expired',
        description: 'It was not answered in time, so it did not run.',
      };
    }
    if (error.status === 409) {
      return {
        tone: 'warning',
        title: 'Someone already decided this',
        description: 'The list now shows their answer.',
      };
    }
    if (error.code === 'insufficient_role') {
      return { tone: 'error', title: 'You cannot answer requests', description: NOT_A_REVIEWER };
    }
    return { tone: 'error', title: 'Could not save your answer', description: error.message };
  }
  return { tone: 'error', title: 'Could not save your answer', description: 'Check your connection and try again.' };
}
