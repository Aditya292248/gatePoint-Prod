// /activity: the decision log as requests. Each tool call is one row with its policy decision and its
// execution in separate columns; workspace changes (rules, connections) are rows of their own.
// "Inspect" opens the call's full record (/activity?request=<toolCallId>, also the deep link from
// Overview and request search). "Audit tools" holds the chain check and the signed checkpoints.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { History, ShieldAlert } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { AUDIT_KINDS, fetchAgentOptions, fetchAuditPage, type AuditEntry, type AuditFilters } from '../../data/audit';
import {
  DECISION_STATUS,
  EXECUTION_STATUS,
  toRequest,
  type AgentRequest,
  type PolicyDecision,
} from '../../data/requests';
import PageHead from '../../shell/PageHead';
import { Button, EmptyState, Skeleton } from '../../../ui';
import { LoadError, Notice, Panel, Select, Status } from '../../ui/kit';
import { button, cellSub, cellTitle, cx, rowHover, table, tableScroll, td, th } from '../../ui/styles';
import { useChainCheck } from './activityData';
import AuditTools from './AuditTools';
import RequestInspector, { type Inspection } from './RequestInspector';
import { eventLabel, exactTime, groupEntries, mergeEntries, timeAgo, type AuditGroup } from './timeline';

// `filters` is what the list was loaded for: while it differs from the current filters, the page
// shows the loading state.
type ListState = { filters: AuditFilters | null } & (
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'ready'; entries: AuditEntry[]; nextCursor: string | null; loadingMore: boolean; moreError?: string }
);

/** A row of the table: a tool call, or a workspace change (one entry without a tool call). */
type Row = { type: 'call'; group: AuditGroup; request: AgentRequest } | { type: 'change'; group: AuditGroup };

const DECISION_FILTERS: Array<{ value: Exclude<PolicyDecision, 'unknown'>; label: string }> = [
  { value: 'allow', label: DECISION_STATUS.allow.label },
  { value: 'ask', label: DECISION_STATUS.ask.label },
  { value: 'block', label: DECISION_STATUS.block.label },
];

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

const When: React.FC<{ iso: string; now: number }> = ({ iso, now }) => (
  <time dateTime={iso} title={exactTime(iso)} className="whitespace-nowrap tabular-nums">
    {timeAgo(iso, now)}
  </time>
);

const RequestRow: React.FC<{ row: Row; now: number; broken: boolean; onInspect: () => void }> = ({
  row,
  now,
  broken,
  onInspect,
}) => {
  const { group } = row;
  const title = row.type === 'call' ? row.request.title : group.title;
  const who = row.type === 'call' ? row.request.agentName : group.agentName;
  return (
    <tr className={rowHover}>
      <td className={cx(td, 'md:min-w-[240px]')}>
        <span className={cx(cellTitle, 'line-clamp-2 break-words')}>{title}</span>
        <span className={cellSub}>{who ?? (row.type === 'call' ? 'Unknown agent' : 'Workspace')}</span>
        {broken ? (
          <span className="mt-0.5 block text-[13px]/normal font-semibold text-gp-block">
            Does not match the log&apos;s chain
          </span>
        ) : null}
        {/* On a phone the other columns fold into the request cell (hidden from assistive tech: the cells hold them). */}
        <span aria-hidden="true" className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 md:hidden">
          {row.type === 'call' ? (
            <>
              <Status tone={DECISION_STATUS[row.request.decision].tone}>
                {DECISION_STATUS[row.request.decision].label}
              </Status>
              <Status tone={EXECUTION_STATUS[row.request.execution].tone}>
                {EXECUTION_STATUS[row.request.execution].label}
              </Status>
            </>
          ) : (
            <Status tone="neutral">{eventLabel(group.entries[0].kind)}</Status>
          )}
          <span className="text-[13px] text-gp-fg-2">
            {timeAgo(row.type === 'call' ? row.request.at : group.startedAt, now)}
          </span>
        </span>
      </td>
      {row.type === 'call' ? (
        <>
          <td className={cx(td, 'max-md:hidden')}>
            <Status tone={DECISION_STATUS[row.request.decision].tone}>
              {DECISION_STATUS[row.request.decision].label}
            </Status>
          </td>
          <td className={cx(td, 'max-md:hidden')}>
            <Status tone={EXECUTION_STATUS[row.request.execution].tone}>
              {EXECUTION_STATUS[row.request.execution].label}
            </Status>
          </td>
        </>
      ) : (
        <>
          <td className={cx(td, 'max-md:hidden')}>
            <Status tone="neutral">{eventLabel(group.entries[0].kind)}</Status>
          </td>
          <td className={cx(td, 'text-gp-fg-3 max-md:hidden')}>
            <span aria-hidden="true">—</span>
            <span className="sr-only">Not a request</span>
          </td>
        </>
      )}
      <td className={cx(td, 'text-gp-fg-2 max-md:hidden')}>
        <When iso={row.type === 'call' ? row.request.at : group.startedAt} now={now} />
      </td>
      <td className={cx(td, 'text-right max-md:align-top')}>
        <Button variant="secondary" size="sm" onClick={onInspect} aria-label={`Inspect: ${title}`}>
          Inspect
        </Button>
      </td>
    </tr>
  );
};

const LoadingRows: React.FC = () => (
  <div aria-busy="true" aria-label="Loading activity" className="flex flex-col">
    {[0, 1, 2, 3].map((key) => (
      <div key={key} className="flex items-center gap-6 border-t border-gp-line px-5 py-4 first:border-t-0">
        <div className="flex-1">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="mt-2 h-3.5 w-28" />
        </div>
        <Skeleton className="h-4 w-24 max-md:hidden" />
        <Skeleton className="h-4 w-24 max-md:hidden" />
        <Skeleton className="h-8 w-20" />
      </div>
    ))}
  </div>
);

const ActivityPage: React.FC = () => {
  const [filters, setFilters] = useState<AuditFilters>({});
  const [decision, setDecision] = useState<PolicyDecision | ''>('');
  const [loaded, setList] = useState<ListState>({ filters: null, status: 'loading' });
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const [chain, checkChain] = useChainCheck();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [params, setParams] = useSearchParams();
  const [entrySeq, setEntrySeq] = useState<string | null>(null);
  const request = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const now = useNow();

  useEffect(() => {
    fetchAgentOptions().then(setAgents, () => setAgents([]));
  }, []);

  // The first page, again whenever a filter changes; a stale response is dropped.
  useEffect(() => {
    const id = ++request.current;
    fetchAuditPage(filters).then(
      (page) => id === request.current && setList({ filters, status: 'ready', ...page, loadingMore: false }),
      (error: unknown) =>
        id === request.current &&
        setList({
          filters,
          status: 'error',
          error: error instanceof Error ? error : new Error('The gateway did not answer.'),
        }),
    );
  }, [filters]);

  const list = useMemo<ListState>(
    () => (loaded.filters === filters ? loaded : { filters, status: 'loading' }),
    [loaded, filters],
  );

  // `auto` is the scroll trigger: after a failed page it waits for the "Load older" button, so an
  // observer re-created on the error does not retry in a loop while the gateway is down.
  const loadMore = useCallback(
    (auto = false) => {
      if (list.status !== 'ready' || !list.nextCursor || list.loadingMore) return;
      if (auto && list.moreError) return;
      const id = request.current;
      setList({ ...list, loadingMore: true, moreError: undefined });
      fetchAuditPage(filters, list.nextCursor).then(
        (page) =>
          id === request.current &&
          setList((current) =>
            current.status === 'ready'
              ? {
                  ...current,
                  entries: mergeEntries(current.entries, page.entries),
                  nextCursor: page.nextCursor,
                  loadingMore: false,
                }
              : current,
          ),
        (error: unknown) =>
          id === request.current &&
          setList((current) =>
            current.status === 'ready'
              ? {
                  ...current,
                  loadingMore: false,
                  moreError: error instanceof Error ? error.message : 'Could not load older activity.',
                }
              : current,
          ),
      );
    },
    [filters, list],
  );

  // Infinite scroll: load the next page as the end of the list comes into view.
  useEffect(() => {
    const target = sentinel.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((seen) => seen.some((item) => item.isIntersecting) && loadMore(true), {
      rootMargin: '400px 0px',
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [loadMore]);

  const entries = useMemo(() => (list.status === 'ready' ? list.entries : []), [list]);
  const rows = useMemo<Row[]>(
    () =>
      groupEntries(entries).map((group) =>
        group.toolCallId ? { type: 'call', group, request: toRequest(group, now) } : { type: 'change', group },
      ),
    [entries, now],
  );
  const shownRows = decision ? rows.filter((row) => row.type === 'call' && row.request.decision === decision) : rows;
  const calls = shownRows.filter((row) => row.type === 'call').length;
  const brokenSeq = chain.status === 'done' && !chain.result.ok ? chain.result.firstBadSeq : null;
  const filtered = Boolean(filters.kind || filters.agentId || decision);
  const clearFilters = () => {
    setFilters({});
    setDecision('');
  };

  // The inspection: a tool call from ?request=, or a workspace change picked on this page.
  const requestParam = params.get('request');
  const inspection: Inspection | null = requestParam
    ? { type: 'call', id: requestParam }
    : entrySeq
      ? { type: 'entry', seq: entrySeq }
      : null;
  // Keeps the drawer's content while it animates closed.
  const [shown, setShown] = useState<Inspection | null>(inspection);
  if (inspection && inspectionKey(inspection) !== inspectionKey(shown)) {
    setShown(inspection);
  }

  const inspect = (row: Row) => {
    if (row.type === 'call') {
      setEntrySeq(null);
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set('request', row.request.id);
          return next;
        },
        { replace: true },
      );
    } else {
      setEntrySeq(row.group.entries[0].seq);
    }
  };
  const closeInspection = () => {
    setEntrySeq(null);
    if (params.has('request')) {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete('request');
          return next;
        },
        { replace: true },
      );
    }
  };

  let body: React.ReactNode;
  if (list.status === 'loading') {
    body = <LoadingRows />;
  } else if (list.status === 'error') {
    body = <LoadError what="activity" error={list.error} onRetry={() => setFilters((current) => ({ ...current }))} />;
  } else if (shownRows.length === 0) {
    body = filtered ? (
      <EmptyState
        icon={History}
        title="Nothing matches these filters"
        description={
          list.nextCursor
            ? 'Nothing in the activity loaded so far. Load older activity, or clear the filters.'
            : 'Try another event kind, agent or decision.'
        }
        action={
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={History}
        title="No activity yet"
        description="When an agent calls a tool through Gatepoint, the request, the policy decision and what ran are recorded here."
      />
    );
  } else {
    body = (
      <div className={tableScroll}>
        <table className={table}>
          <caption className="sr-only">Requests and workspace changes, newest first</caption>
          <thead>
            <tr>
              <th scope="col" className={th}>
                Request
              </th>
              <th scope="col" className={cx(th, 'max-md:hidden')}>
                Policy decision
              </th>
              <th scope="col" className={cx(th, 'max-md:hidden')}>
                Execution
              </th>
              <th scope="col" className={cx(th, 'max-md:hidden')}>
                Time
              </th>
              <th scope="col" className={th}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row) => (
              <RequestRow
                key={row.group.key}
                row={row}
                now={now}
                broken={Boolean(brokenSeq && row.group.entries.some((entry) => entry.seq === brokenSeq))}
                onInspect={() => inspect(row)}
              />
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <>
      <PageHead
        title="Activity"
        lede="Follow a request from policy decision to execution."
        actions={
          <>
            {/* Every tool call as a table, with input and output previews (/logs). */}
            <Link to="/logs" className={button('default')}>
              Logs
            </Link>
            <Button variant="secondary" onClick={() => setToolsOpen(true)}>
              Audit tools
            </Button>
          </>
        }
      />

      {brokenSeq ? (
        <Notice
          role="alert"
          tone="error"
          icon={ShieldAlert}
          title={`The decision log does not match its chain at entry #${brokenSeq}`}
          action={
            <Button variant="secondary" size="sm" onClick={() => setToolsOpen(true)}>
              Open audit tools
            </Button>
          }
        >
          That entry, or the one before it, was changed or removed after it was written. Treat what this page shows from
          #{brokenSeq} on as untrusted.
        </Notice>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="search" aria-label="Filter activity" className="flex flex-wrap items-center gap-2.5 max-md:w-full">
          <label className="sr-only" htmlFor="activity-kind">
            Event kind
          </label>
          <Select
            id="activity-kind"
            wrapperClassName="max-md:w-full"
            value={filters.kind ?? ''}
            onChange={(event) => setFilters((current) => ({ ...current, kind: event.target.value || undefined }))}
          >
            <option value="">All events</option>
            {AUDIT_KINDS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="activity-agent">
            Agent
          </label>
          <Select
            id="activity-agent"
            wrapperClassName="max-md:w-full"
            value={filters.agentId ?? ''}
            onChange={(event) => setFilters((current) => ({ ...current, agentId: event.target.value || undefined }))}
          >
            <option value="">All agents</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="activity-decision">
            Policy decision
          </label>
          <Select
            id="activity-decision"
            wrapperClassName="max-md:w-full"
            value={decision}
            onChange={(event) => setDecision(event.target.value as PolicyDecision | '')}
          >
            <option value="">All decisions</option>
            {DECISION_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
        {list.status === 'ready' && shownRows.length > 0 ? (
          <p className="text-sm/normal text-gp-fg-2" aria-live="polite">
            {plural(calls, 'request', 'requests')}
            {shownRows.length > calls
              ? `, ${plural(shownRows.length - calls, 'workspace change', 'workspace changes')}`
              : ''}
            {list.nextCursor ? ' loaded' : ''}
          </p>
        ) : null}
      </div>

      <Panel aria-label="Activity">
        {filters.kind && list.status === 'ready' && shownRows.length > 0 ? (
          <p className="border-b border-gp-line px-5 py-2.5 text-[13px]/normal text-gp-fg-2 max-md:px-4">
            Showing one kind of event, so a request&apos;s decision or execution may not be listed here. Inspect it for
            its full record.
          </p>
        ) : null}
        {body}
        {list.status === 'ready' && (list.entries.length > 0 || list.nextCursor) ? (
          <div
            ref={sentinel}
            className="flex flex-wrap items-center justify-center gap-3 border-t border-gp-line px-5 py-3"
          >
            {list.nextCursor ? (
              <Button variant="secondary" size="sm" loading={list.loadingMore} onClick={() => loadMore()}>
                Load older
              </Button>
            ) : (
              <p className="text-[13px]/normal text-gp-fg-3">This is the start of the log.</p>
            )}
            {list.moreError ? (
              <p role="alert" className="text-[13px]/normal text-gp-block">
                {list.moreError}
              </p>
            ) : null}
          </div>
        ) : null}
      </Panel>

      <AuditTools open={toolsOpen} onOpenChange={setToolsOpen} check={chain} onCheckAgain={checkChain} now={now} />
      <RequestInspector
        open={inspection !== null}
        shown={shown}
        onClose={closeInspection}
        loaded={entries}
        brokenSeq={brokenSeq}
        now={now}
      />
    </>
  );
};

function inspectionKey(inspection: Inspection | null): string | null {
  if (!inspection) return null;
  return inspection.type === 'call' ? `call:${inspection.id}` : `seq:${inspection.seq}`;
}

export default ActivityPage;
