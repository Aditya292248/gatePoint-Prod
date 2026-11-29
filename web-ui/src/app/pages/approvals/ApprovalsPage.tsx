// The approvals inbox: requests waiting for an answer (newest first, with a countdown and warning
// badges) and the ones already decided. Reloads every POLL_MS. Approve and Deny update the list at
// once and put the request back, with a toast, if the gateway refuses (409: someone else answered).
// It says when the lists were last refreshed, and when a refresh fails it keeps them and says so.
// Approved requests say whether the call has run yet: approving is not running.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Inbox, MessageCircle, X } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardBody,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Skeleton,
  useToast,
} from '../../../ui';
import { decideApproval, fetchApprovals } from '../../data/api';
import type { ApprovalDecision, ApprovalItem, ApprovalStatus } from '../../data/types';
import PageHead from '../../shell/PageHead';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import { Tile } from '../../ui/primitives';
import {
  ExpiresIn,
  Flags,
  NOT_A_REVIEWER,
  POLL_MS,
  StatusBadge,
  actingFor,
  decidedLine,
  decidedToast,
  failedToast,
  isExpired,
  timeAgo,
  useNow,
} from './approvalView';
import { execution } from './approvalExecution';

const DECIDED_SHOWN = 20;

interface Inbox {
  canDecide: boolean;
  /** Every request waiting, which can be more than the rows in `pending` (one page). */
  pendingCount: number;
  pending: ApprovalItem[];
  decided: ApprovalItem[];
}

/**
 * Loads both lists now and every POLL_MS; `refresh` reloads at once. Reloads can overlap (a poll
 * and the reload after an answer), so a response older than the last one shown is dropped:
 * otherwise a slow poll could bring back a request that was just answered.
 */
function useInbox() {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState<Error | null>(null);
  // When the lists on screen were loaded.
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const active = useRef(true);
  const started = useRef(0);
  const shown = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++started.current;
    try {
      const [pending, decided] = await Promise.all([
        fetchApprovals('pending'),
        fetchApprovals('decided', DECIDED_SHOWN),
      ]);
      if (!active.current || request < shown.current) return;
      shown.current = request;
      setInbox({
        canDecide: pending.canDecide,
        pendingCount: pending.pendingCount,
        pending: pending.approvals,
        decided: decided.approvals,
      });
      setRefreshedAt(Date.now());
      setError(null);
    } catch (err) {
      if (active.current && request >= shown.current) {
        setError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }, []);

  useEffect(() => {
    active.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      active.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  return { inbox, error, refreshedAt, refresh };
}

const ApprovalsPage: React.FC = () => {
  const { inbox, error, refreshedAt, refresh } = useInbox();
  const now = useNow(POLL_MS);
  const { toast } = useToast();
  const { setCount } = usePendingApprovals();
  // Answers sent but not yet confirmed by a reload: shown as decided right away.
  const [answered, setAnswered] = useState<Record<string, ApprovalStatus>>({});

  const pending = useMemo(() => inbox?.pending.filter((item) => !answered[item.id]) ?? [], [inbox, answered]);
  const decided = useMemo(() => {
    if (!inbox) return [];
    const optimistic = inbox.pending
      .filter((item) => answered[item.id])
      .map((item) => ({ ...item, status: answered[item.id], decidedAt: new Date().toISOString() }));
    const ids = new Set(optimistic.map((item) => item.id));
    return [...optimistic, ...inbox.decided.filter((item) => !ids.has(item.id))];
  }, [inbox, answered]);

  // The gateway's count, less the answers it has not confirmed yet: the list itself is one page.
  const waitingCount = inbox ? Math.max(0, inbox.pendingCount - (inbox.pending.length - pending.length)) : 0;
  useEffect(() => {
    if (inbox) setCount(waitingCount);
  }, [inbox, waitingCount, setCount]);

  // Once a reload no longer lists an answered request as pending, the gateway's list takes over.
  useEffect(() => {
    if (!inbox) return;
    const stillPending = new Set(inbox.pending.map((item) => item.id));
    setAnswered((current) => {
      const kept = Object.entries(current).filter(([id]) => stillPending.has(id));
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept);
    });
  }, [inbox]);

  const decide = useCallback(
    async (item: ApprovalItem, decision: ApprovalDecision) => {
      setAnswered((current) => ({ ...current, [item.id]: decision === 'approve' ? 'approved' : 'denied' }));
      try {
        await decideApproval(item.toolCallId, decision);
        toast(decidedToast(decision, item));
      } catch (err) {
        // Put it back where it was, then reload to show what the gateway has.
        setAnswered(({ [item.id]: _undone, ...rest }) => rest);
        toast(failedToast(err));
      }
      void refresh();
    },
    [refresh, toast],
  );

  return (
    <>
      <PageHead
        title="Approvals"
        lede="Your agents paused these actions to check with you. Nothing happens until you answer."
      />

      {error && !inbox ? (
        <Card padded role="alert">
          <p className="text-sm/normal text-gp-block">Could not load approvals: {error.message}</p>
          <Button className="mt-4" size="sm" onClick={() => void refresh()}>
            Try again
          </Button>
        </Card>
      ) : null}

      {!inbox && !error ? <LoadingCard /> : null}

      {inbox && error ? (
        <Card padded role="alert" className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm/normal text-gp-block">
            Couldn&apos;t refresh approvals: {error.message.replace(/\.$/, '')}. Showing what was loaded at{' '}
            {refreshedAt ? new Date(refreshedAt).toLocaleTimeString() : 'the last refresh'}; it may be out of date.
          </p>
          <Button size="sm" variant="secondary" onClick={() => void refresh()}>
            Try again
          </Button>
        </Card>
      ) : null}

      {inbox && !error && refreshedAt ? (
        <p className="-mt-4 text-xs/normal text-gray-500" aria-live="polite">
          Updated {timeAgo(new Date(refreshedAt).toISOString(), now)}. Checks again every {POLL_MS / 1000} seconds.
        </p>
      ) : null}

      {inbox ? (
        <>
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  Waiting for you
                  {waitingCount ? <Badge tone="ask">{waitingCount}</Badge> : null}
                </CardTitle>
                {!inbox.canDecide ? <CardDescription>{NOT_A_REVIEWER}</CardDescription> : null}
              </div>
            </CardHeader>
            {pending.length ? (
              <div className="pt-3">
                <ul aria-label="Waiting for you" className={listClass}>
                  {pending.map((item) => (
                    <PendingRow key={item.id} item={item} canDecide={inbox.canDecide} onDecide={decide} />
                  ))}
                </ul>
                {waitingCount > pending.length ? (
                  <p className="border-t border-white/[0.06] px-5 py-3 text-[13px]/normal text-gray-400">
                    Showing the newest {pending.length} of {waitingCount}. Older ones appear as you answer these.
                  </p>
                ) : null}
              </div>
            ) : (
              <CardBody>
                <EmptyState
                  icon={Inbox}
                  title="Nothing is waiting for you"
                  description="When an agent tries something your rules say to ask about, it shows up here and waits for your answer."
                  action={
                    <Button asChild variant="secondary" size="sm">
                      <Link to="/permissions">Review your rules</Link>
                    </Button>
                  }
                />
              </CardBody>
            )}
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Decided</CardTitle>
            </CardHeader>
            {decided.length ? (
              <div className="pt-3">
                <ul aria-label="Decided" className={listClass}>
                  {decided.map((item) => (
                    <DecidedRow key={item.id} item={item} />
                  ))}
                </ul>
              </div>
            ) : (
              <CardBody>
                <p className="text-sm/normal text-gray-400">Requests you answer, or that run out of time, move here.</p>
              </CardBody>
            )}
          </Card>
        </>
      ) : null}
    </>
  );
};

// Rows sit straight on the card, divided by hairlines, instead of a box inside a box.
const rowClass =
  'flex flex-wrap items-start gap-3 px-5 py-4 transition-colors hover:bg-white/[0.02] max-[640px]:px-4 max-[640px]:py-3';
const listClass = 'divide-y divide-white/[0.06] border-t border-white/[0.06]';

const PendingRow: React.FC<{
  item: ApprovalItem;
  canDecide: boolean;
  onDecide: (item: ApprovalItem, decision: ApprovalDecision) => void;
}> = ({ item, canDecide, onDecide }) => {
  const now = useNow(POLL_MS);
  const expired = isExpired(item, now);
  const blocked = !canDecide || expired;
  const why = !canDecide ? NOT_A_REVIEWER : expired ? 'This request expired.' : undefined;
  return (
    <li className={rowClass}>
      <Tile icon={MessageCircle} />
      <div className="min-w-0 flex-1">
        <Link
          to={`/approvals/${encodeURIComponent(item.id)}`}
          className="block break-words text-sm/normal font-semibold text-white hover:text-gp-highlight"
        >
          {item.summary}
        </Link>
        <p className="mt-1 text-xs/normal text-gray-400">
          {item.agentName}
          {actingFor(item)} · asked {timeAgo(item.createdAt, now)}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <ExpiresIn expiresAt={item.expiresAt} />
          <Flags item={item} />
        </div>
      </div>
      <div className="flex gap-2 max-[640px]:w-full">
        <Button
          variant="danger"
          size="sm"
          className="max-[640px]:flex-1"
          disabled={blocked}
          title={why}
          aria-label={`Deny: ${item.summary}`}
          onClick={() => onDecide(item, 'deny')}
        >
          <X aria-hidden="true" />
          Deny
        </Button>
        <Button
          variant="approve"
          size="sm"
          className="max-[640px]:flex-1"
          disabled={blocked}
          title={why}
          aria-label={`Approve: ${item.summary}`}
          onClick={() => onDecide(item, 'approve')}
        >
          <Check aria-hidden="true" />
          Approve
        </Button>
      </div>
    </li>
  );
};

const DecidedRow: React.FC<{ item: ApprovalItem }> = ({ item }) => {
  const now = useNow(30_000);
  const ran = execution(item);
  return (
    <li className={rowClass}>
      <Tile icon={MessageCircle} />
      <div className="min-w-0 flex-1">
        <Link
          to={`/approvals/${encodeURIComponent(item.id)}`}
          className="block break-words text-sm/normal font-semibold text-white hover:text-gp-highlight"
        >
          {item.summary}
        </Link>
        <p className="mt-1 text-xs/normal text-gray-400">
          {item.agentName} · {decidedLine(item, now)}
          {ran ? (
            <span
              className={ran.tone === 'bad' ? 'text-gp-block' : ran.tone === 'ok' ? 'text-gp-allow' : 'text-gp-ask'}
            >
              {' · '}
              {ran.short}
            </span>
          ) : null}
        </p>
      </div>
      <StatusBadge status={item.status} />
    </li>
  );
};

const LoadingCard: React.FC = () => (
  <Card padded aria-busy="true" aria-label="Loading approvals">
    <Skeleton className="h-5 w-40" />
    <div className="mt-5 flex flex-col gap-3">
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-20 w-full" />
    </div>
  </Card>
);

export default ApprovalsPage;
