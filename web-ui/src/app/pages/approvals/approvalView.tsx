// Pieces the inbox and the single-approval page share: the countdown, status and flag badges, the
// decided-by line, and the toast copy for a decision or a failed one.
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Clock, X } from 'lucide-react';
import { Badge, type BadgeTone, type ToastOptions } from '../../../ui';
import { GatewayError } from '../../data/api';
import type { ApprovalDecision, ApprovalItem, ApprovalStatus } from '../../data/types';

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

/** The countdown of a pending approval; it ticks every second on its own. */
export const ExpiresIn: React.FC<{ expiresAt: string | null }> = ({ expiresAt }) => {
  const now = useNow();
  const left = timeLeft(expiresAt, now);
  return left ? (
    <Badge tone="ask" icon={Clock}>
      <span className="tabular-nums">Expires in {left}</span>
    </Badge>
  ) : (
    <Badge tone="neutral" icon={Clock}>
      Expired
    </Badge>
  );
};

/** Warning badges from the gateway (an external recipient). */
export const Flags: React.FC<{ item: ApprovalItem }> = ({ item }) => (
  <>
    {item.flags.map((flag) => (
      <Badge key={flag.code} tone="block" icon={AlertTriangle}>
        {flag.label}
      </Badge>
    ))}
  </>
);

const STATUS: Record<ApprovalStatus, { label: string; tone: BadgeTone; icon?: typeof Check }> = {
  pending: { label: 'Waiting', tone: 'ask', icon: Clock },
  approved: { label: 'Approved', tone: 'allow', icon: Check },
  denied: { label: 'Denied', tone: 'block', icon: X },
  expired: { label: 'Expired', tone: 'neutral', icon: Clock },
};

export const StatusBadge: React.FC<{ status: ApprovalStatus }> = ({ status }) => (
  <Badge tone={STATUS[status].tone} icon={STATUS[status].icon}>
    {STATUS[status].label}
  </Badge>
);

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

/** Who the agent acts for: "for priya@acme.com". */
export const actingFor = (item: ApprovalItem) => (item.userEmail ? ` for ${item.userEmail}` : '');

export const NOT_A_REVIEWER = 'Only reviewers and admins can approve or deny requests.';

export const decidedToast = (decision: ApprovalDecision, item: ApprovalItem): ToastOptions =>
  decision === 'approve'
    ? {
        tone: 'success',
        title: 'Approved',
        description: `It runs when ${item.agentName} picks up your answer.`,
      }
    : { tone: 'success', title: 'Denied', description: `${item.agentName} was told no. Nothing was sent.` };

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
