// The Approvals workbench (/approvals and /approvals/:approvalId): Pending and History views, the
// list on the left and the selected request's detail on the right when the width allows (on a phone,
// the list, then the request on its own page). The selected request comes from the address only, so
// a reload, a poll that reorders the list or a slow answer never swaps what is on screen; the detail
// (./ApprovalDetail.tsx) is keyed by that id and acts only on the request it shows.
//
// The lists reload every POLL_MS. They say when they were last refreshed, and when a refresh fails
// they keep what they have and say so. Decided requests say whether the call has run yet.
//
// Waiting requests of one run (an agent's script that asked to do the same action several times,
// labeled with one run id) show as one card with "Approve all" and "Deny all", and the requests
// inside it to open one by one. The gateway decides each of them on its own.
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Inbox, X } from 'lucide-react';
import { Button, EmptyState, Skeleton, useToast } from '../../../ui';
import { decideRun, fetchApprovals } from '../../data/api';
import { EXECUTION_STATUS, approvalExecution } from '../../data/requests';
import type { ApprovalDecision, ApprovalItem } from '../../data/types';
import { asError } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import { Count, Status, Tabs } from '../../ui/kit';
import { button, card, cx } from '../../ui/styles';
import ApprovalDetail from './ApprovalDetail';
import {
  NOT_A_REVIEWER,
  POLL_MS,
  failedToast,
  groupRuns,
  isExpired,
  runDecidedToast,
  timeAgo,
  timeLeft,
  useNow,
  type PendingRow,
} from './approvalView';

const DECIDED_SHOWN = 20;

type View = 'pending' | 'history';

interface InboxData {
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
  const [inbox, setInbox] = useState<InboxData | null>(null);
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
        setError(asError(err));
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

/** Whether the list and the detail fit side by side (the md breakpoint). False where it can't be told. */
const sideBySide = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 768px)').matches
    : false;

const ListItem: React.FC<{ item: ApprovalItem; selected: boolean; view: View; now: number }> = ({
  item,
  selected,
  view,
  now,
}) => {
  const left = item.status === 'pending' ? timeLeft(item.expiresAt, now) : null;
  const state = EXECUTION_STATUS[approvalExecution(item)];
  return (
    <li>
      <Link
        to={`/approvals/${encodeURIComponent(item.id)}${view === 'history' ? '?view=history' : ''}`}
        aria-current={selected ? 'page' : undefined}
        className={cx(
          'block border-b border-l-[3px] border-b-gp-line px-4 py-3.5 transition-colors',
          selected ? 'border-l-gp-link bg-gp-primary/[0.14]' : 'border-l-transparent hover:bg-gp-fg-1/[0.03]',
        )}
      >
        <span className="line-clamp-3 break-words text-[15px]/snug font-semibold text-gp-fg-1">{item.summary}</span>
        <span className="mt-1.5 block text-[13px]/normal text-gp-fg-2">
          {item.agentName} · {timeAgo(item.createdAt, now)}
        </span>
        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {item.status === 'pending' ? (
            <span className="text-[13px]/normal tabular-nums text-gp-fg-2">
              {left ? `Expires in ${left}` : 'Expired'}
            </span>
          ) : (
            <Status tone={state.tone} className="!text-[13px]">
              {state.label}
            </Status>
          )}
          {item.flags.length && item.status === 'pending' ? (
            <span className="text-[13px]/normal text-gp-fg-2">{item.flags.map((flag) => flag.label).join(', ')}</span>
          ) : null}
        </span>
      </Link>
    </li>
  );
};

/** The soonest expiry of `items`, or null. */
const soonest = (items: ApprovalItem[]) =>
  items.reduce<string | null>(
    (first, item) => (item.expiresAt && (!first || item.expiresAt < first) ? item.expiresAt : first),
    null,
  );

/**
 * One card for the waiting requests of one run: what they ask, "Deny all" and "Approve all" for the
 * requests on it, and the requests themselves when expanded. Open while one of them is selected.
 */
const RunGroup: React.FC<{
  items: ApprovalItem[];
  selectedId: string;
  now: number;
  /** The list's canDecide, for requests from a gateway that does not say per request. */
  canDecide: boolean;
  onDecided: () => void;
}> = ({ items, selectedId, now, canDecide, onDecided }) => {
  const holdsSelected = items.some((item) => item.id === selectedId);
  // Open or closed as the reviewer left it; until then, open while it holds the selected request.
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? holdsSelected;
  const [sending, setSending] = useState<ApprovalDecision | null>(null);
  const { toast } = useToast();
  const pending = usePendingApprovals();
  const listId = useId();
  const [newest] = items;
  const what = newest.actionTitle.charAt(0).toLowerCase() + newest.actionTitle.slice(1);
  const title = `${items.length} requests to ${what}`;
  const left = timeLeft(soonest(items), now);
  const flags = [...new Set(items.flatMap((item) => item.flags.map((flag) => flag.label)))];
  const mayDecide = items.every((item) => item.canDecide ?? canDecide);

  const decideAll = async (decision: ApprovalDecision) => {
    setSending(decision);
    try {
      const result = await decideRun(
        items.map((item) => item.id),
        decision,
      );
      toast(runDecidedToast(decision, result, newest.agentName));
      pending.refresh();
    } catch (err) {
      toast(failedToast(err));
    } finally {
      setSending(null);
    }
    onDecided();
  };

  return (
    <li aria-label={title}>
      <div
        className={cx(
          'border-b border-l-[3px] border-b-gp-line px-4 py-3.5',
          holdsSelected ? 'border-l-gp-link' : 'border-l-transparent',
        )}
      >
        <p className="break-words text-[15px]/snug font-semibold text-gp-fg-1">{title}</p>
        <p className="mt-1.5 text-[13px]/normal text-gp-fg-2">
          {newest.agentName} · one run · {timeAgo(newest.createdAt, now)}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]/normal text-gp-fg-2">
          <span className="tabular-nums">{left ? `First expires in ${left}` : 'Expired'}</span>
          {flags.length ? <span>{flags.join(', ')}</span> : null}
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="danger"
            size="sm"
            disabled={!mayDecide || sending !== null}
            loading={sending === 'deny'}
            aria-label={`Deny all ${items.length}: ${title}`}
            onClick={() => void decideAll('deny')}
          >
            <X aria-hidden="true" />
            Deny all
          </Button>
          <Button
            variant="approve"
            size="sm"
            disabled={!mayDecide || sending !== null}
            loading={sending === 'approve'}
            aria-label={`Approve all ${items.length}: ${title}`}
            onClick={() => void decideAll('approve')}
          >
            <Check aria-hidden="true" />
            Approve all
          </Button>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen(!open)}
            className="ml-auto inline-flex min-h-[32px] items-center gap-1 rounded-sm text-[13px]/normal font-medium text-gp-fg-2 hover:text-gp-fg-1 max-md:min-h-[44px]"
          >
            {open ? 'Hide requests' : `Show ${items.length} requests`}
            <ChevronDown aria-hidden="true" className={cx('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
          </button>
        </div>
      </div>
      {open ? (
        <ul id={listId} aria-label="Requests in this run" className="bg-gp-fg-1/[0.015] pl-3">
          {items.map((item) => (
            <ListItem key={item.id} item={item} view="pending" selected={item.id === selectedId} now={now} />
          ))}
        </ul>
      ) : null}
    </li>
  );
};

const ApprovalsPage: React.FC = () => {
  const { approvalId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { inbox, error, refreshedAt, refresh } = useInbox();
  // The view the address asks for; without one, the view that lists the selected request (a link
  // from search or Overview to a decided request opens History).
  const asked = params.get('view');
  const selectedIsDecided =
    !!approvalId &&
    !!inbox &&
    !inbox.pending.some((item) => item.id === approvalId) &&
    inbox.decided.some((item) => item.id === approvalId);
  const view: View = asked === 'history' || (asked !== 'pending' && selectedIsDecided) ? 'history' : 'pending';
  const now = useNow(POLL_MS);
  const { count: badge, setCount } = usePendingApprovals();

  useEffect(() => {
    if (inbox) setCount(inbox.pendingCount);
  }, [inbox, setCount]);
  // A decision made in the detail refreshes the shell's count; reload the lists when it changes.
  useEffect(() => {
    if (inbox && badge !== null && badge !== inbox.pendingCount) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badge]);

  const list = useMemo(() => (inbox ? (view === 'pending' ? inbox.pending : inbox.decided) : []), [inbox, view]);
  // A run's waiting requests show as one card; decided ones are listed one by one.
  const rows = useMemo<PendingRow[]>(
    () => (view === 'pending' ? groupRuns(list) : list.map((item) => ({ kind: 'one', item }))),
    [list, view],
  );

  // With room for both, open the first request of the view once the list is in. The choice goes into
  // the address, so later polls and reorders never change which request is shown.
  useEffect(() => {
    if (approvalId || !list.length || !sideBySide()) return;
    navigate(`/approvals/${encodeURIComponent(list[0].id)}${view === 'history' ? '?view=history' : ''}`, {
      replace: true,
    });
  }, [approvalId, list, view, navigate]);

  // The next request waiting after the selected one, for "Review next request".
  const nextId = useMemo(() => {
    if (!inbox) return null;
    const waiting = inbox.pending.filter((item) => item.id !== approvalId && !isExpired(item, now));
    return waiting[0]?.id ?? null;
  }, [inbox, approvalId, now]);

  const chooseView = (next: View) => {
    if (approvalId) navigate(`/approvals?view=${next}`);
    else setParams({ view: next });
  };

  const waitingCount = inbox?.pendingCount ?? 0;

  return (
    <>
      <PageHead title="Approvals" lede="Inspect the action before allowing it to proceed." />

      <div className="-mt-1 flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-gp-line">
        <Tabs<View>
          label="Approval views"
          panelId="approvals-workbench"
          value={view}
          onChange={chooseView}
          items={[
            {
              id: 'pending',
              label: 'Pending',
              count: inbox ? waitingCount : undefined,
              countTone: waitingCount ? 'wait' : 'neutral',
            },
            { id: 'history', label: 'History' },
          ]}
        />
        {inbox && refreshedAt && !error ? (
          <p className="pb-2.5 text-[13px]/normal text-gp-fg-3" aria-live="polite">
            Updated {timeAgo(new Date(refreshedAt).toISOString(), now)}
          </p>
        ) : null}
      </div>

      {inbox && error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-gp-block-tint/35 bg-gp-block-tint/10 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-sm/normal text-gray-100">
            Couldn&apos;t refresh approvals: {error.message.replace(/\.$/, '')}. Showing what was loaded at{' '}
            {refreshedAt ? new Date(refreshedAt).toLocaleTimeString() : 'the last refresh'}; it may be out of date.
          </p>
          <button type="button" className={button('default', 'sm')} onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      ) : null}

      {inbox && !inbox.canDecide ? <p className="text-sm/normal text-gp-fg-2">{NOT_A_REVIEWER}</p> : null}

      <div
        id="approvals-workbench"
        role="tabpanel"
        aria-label={view === 'pending' ? 'Pending approvals' : 'Approval history'}
        className={cx(card, 'grid overflow-hidden md:min-h-[480px] md:grid-cols-[minmax(240px,300px)_minmax(0,1fr)]')}
      >
        <section
          aria-label={view === 'pending' ? 'Needs a decision' : 'Decisions'}
          className={cx('min-w-0 border-gp-line md:border-r', approvalId && 'max-md:hidden')}
        >
          <div className="flex items-center justify-between border-b border-gp-line px-4 py-3">
            <h2 className="text-lg/tight font-semibold text-gp-fg-1">
              {view === 'pending' ? 'Needs a decision' : 'Decisions'}
            </h2>
            {inbox ? <Count n={view === 'pending' ? waitingCount : inbox.decided.length} /> : null}
          </div>
          {!inbox && error ? (
            <div role="alert" className="flex flex-col items-start gap-3 px-4 py-5">
              <p className="text-sm/normal text-gp-block">Could not load approvals: {error.message}</p>
              <button type="button" className={button('default', 'sm')} onClick={() => void refresh()}>
                Try again
              </button>
            </div>
          ) : null}
          {!inbox && !error ? (
            <div aria-busy="true" aria-label="Loading approvals" className="flex flex-col gap-3 p-4">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          ) : null}
          {inbox && list.length ? (
            <ul aria-label={view === 'pending' ? 'Waiting for a decision' : 'Decided'}>
              {rows.map((row) =>
                row.kind === 'run' ? (
                  <RunGroup
                    key={row.key}
                    items={row.items}
                    selectedId={approvalId}
                    now={now}
                    canDecide={inbox.canDecide}
                    onDecided={() => void refresh()}
                  />
                ) : (
                  <ListItem
                    key={row.item.id}
                    item={row.item}
                    view={view}
                    selected={row.item.id === approvalId}
                    now={now}
                  />
                ),
              )}
            </ul>
          ) : null}
          {inbox && view === 'pending' && waitingCount > inbox.pending.length ? (
            <p className="px-4 py-3 text-[13px]/normal text-gp-fg-2">
              Showing the newest {inbox.pending.length} of {waitingCount}. Older ones appear as you answer these.
            </p>
          ) : null}
          {inbox && !list.length ? (
            <EmptyState
              icon={Inbox}
              title={view === 'pending' ? 'Nothing is waiting' : 'No decisions yet'}
              description={
                view === 'pending'
                  ? 'When a rule asks for approval, the request waits here until someone decides.'
                  : 'Requests you approve or deny, and ones that run out of time, appear here.'
              }
              action={
                view === 'pending' ? (
                  <Link to="/permissions" className={button('default', 'sm')}>
                    Review rules
                  </Link>
                ) : null
              }
            />
          ) : null}
        </section>

        <div className={cx('min-w-0 p-6 max-md:p-4', !approvalId && 'max-md:hidden')}>
          {approvalId ? (
            <ApprovalDetail
              key={approvalId}
              approvalId={approvalId}
              nextId={nextId}
              view={view}
              onDecided={() => void refresh()}
            />
          ) : (
            <div className="grid h-full place-items-center text-center">
              <p className="max-w-xs text-[15px]/normal text-gp-fg-2">
                {inbox && list.length
                  ? 'Select a request to review it.'
                  : view === 'pending'
                    ? 'Requests that need a decision open here.'
                    : 'Decided requests open here.'}
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
};

export default ApprovalsPage;
