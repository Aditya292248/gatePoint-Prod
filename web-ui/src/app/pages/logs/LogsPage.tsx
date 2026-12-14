// /logs: every tool call as one dense row. Sorting, filters and paging all run on the gateway, so a
// sorted or filtered list pages correctly however long it is. A page of its own, not part of Activity:
// Activity groups the hash-chained decision log into requests in the browser; this table reads tool
// calls directly, one row each.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Eye, Plug, ScrollText, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  fetchLogFilters,
  fetchLogsPage,
  type LogEntry,
  type LogFilterOptions,
  type LogQuery,
  type LogStatus,
} from '../../data/logs';
import PageHead from '../../shell/PageHead';
import BrandMark from '../../ui/BrandMark';
import { Button, EmptyState, Skeleton } from '../../../ui';
import { LoadError, Panel, Select } from '../../ui/kit';
import { button, cx, fieldControl, tableScroll } from '../../ui/styles';
import { exactTime } from '../activity/timeline';
import LogDrawer from './LogDrawer';
import { FindingChips, LogStatusBadge, RunChip } from './LogBits';
import {
  ACTOR_LABEL,
  LOGS_PAGE_SIZE,
  LOG_COLUMNS,
  LOG_STATUS,
  LOG_TYPE_LABEL,
  formatDuration,
  formatTimestamp,
  shortRunId,
  type LogColumn,
} from './logsConfig';

type ListState = { query: LogQuery | null } & (
  | { status: 'loading' }
  | { status: 'error'; error: Error }
  | { status: 'ready'; entries: LogEntry[]; nextCursor: string | null; loadingMore: boolean; moreError?: string }
);

const DEFAULT_QUERY: LogQuery = { sort: 'time', order: 'desc' };

/** A yyyy-mm-dd date input as the ISO start of that day in the viewer's time zone; `nextDay` for an exclusive end. */
function dayStart(date: string, nextDay = false): string | undefined {
  if (!date) return undefined;
  const [year, month, day] = date.split('-').map(Number);
  return new Date(year, month - 1, day + (nextDay ? 1 : 0)).toISOString();
}

const thBase = 'sticky top-0 bg-gp-raised px-3 py-2 text-[13px]/normal font-medium text-gp-fg-2 first:pl-4 last:pr-4';
const tdBase = 'border-t border-gp-line px-3 py-2 align-top text-[13px]/normal first:pl-4 last:pr-4';
const preview = 'block truncate font-mono text-[13px]/normal';

const SortHeader: React.FC<{ column: LogColumn; query: LogQuery; onSort: (column: LogColumn) => void }> = ({
  column,
  query,
  onSort,
}) => {
  const active = column.sort === query.sort;
  const Icon = !active ? ArrowUpDown : query.order === 'desc' ? ArrowDown : ArrowUp;
  return (
    <button
      type="button"
      onClick={() => onSort(column)}
      className={cx(
        'inline-flex items-center gap-1 rounded-sm font-medium hover:text-gp-fg-1',
        active ? 'text-gp-fg-1' : 'text-gp-fg-2',
        column.align === 'right' && 'flex-row-reverse',
      )}
    >
      {column.label}
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      <span className="sr-only">
        {active ? `, sorted ${query.order === 'desc' ? 'descending' : 'ascending'}. ` : '. '}
        Sort by {column.label.toLowerCase()}
      </span>
    </button>
  );
};

const Cell: React.FC<{ column: LogColumn; entry: LogEntry; onRun: (executionId: string) => void }> = ({
  column,
  entry,
  onRun,
}) => {
  switch (column.id) {
    case 'at':
      return (
        <time dateTime={entry.at} title={exactTime(entry.at)} className="whitespace-nowrap tabular-nums text-gp-fg-1">
          {formatTimestamp(entry.at)}
        </time>
      );
    case 'input':
      return entry.input ? (
        <span className={cx(preview, 'text-gp-fg-1')} title={entry.input}>
          {entry.input}
        </span>
      ) : (
        <span className="text-gp-fg-3">No input</span>
      );
    case 'output':
      return entry.output ? (
        <span
          className={cx(
            preview,
            entry.outputKind === 'error'
              ? 'text-gp-block'
              : entry.outputKind === 'decision'
                ? 'font-sans text-gp-fg-2'
                : 'text-gp-fg-1',
          )}
          title={entry.output}
        >
          {entry.output}
        </span>
      ) : (
        <span className="text-gp-fg-3">
          {entry.outputKind === 'restricted' ? 'Result hidden for viewers' : 'No output'}
        </span>
      );
    case 'type':
      return (
        <span className="flex flex-col items-start gap-1">
          <span className="whitespace-nowrap text-gp-fg-1">{LOG_TYPE_LABEL[entry.type] ?? entry.type}</span>
          {entry.executionId ? <RunChip executionId={entry.executionId} onSelect={onRun} /> : null}
        </span>
      );
    case 'actor':
      return (
        <span className="flex min-w-0 items-start gap-2.5">
          {/* The connector's logo; decorative, as its name is in the line below. */}
          {entry.connector ? <BrandMark id={entry.connector.id} fallback={Plug} size="xs" className="mt-0.5" /> : null}
          <span className="block min-w-0">
            <span className="block truncate text-gp-fg-1">
              <span className="text-gp-fg-2">{ACTOR_LABEL[entry.actor.kind]} · </span>
              {entry.actor.agent?.name ?? 'Unknown agent'}
            </span>
            <span className="block truncate text-gp-fg-2">
              {entry.actor.person ? `for ${entry.actor.person.name}` : 'No person recorded'}
              {entry.connector ? ` · ${entry.connector.name}` : ''}
            </span>
          </span>
        </span>
      );
    case 'duration': {
      const text = formatDuration(entry.durationMs);
      return text ? (
        <span className="whitespace-nowrap tabular-nums text-gp-fg-1">{text}</span>
      ) : (
        <>
          <span aria-hidden="true" className="text-gp-fg-3">
            —
          </span>
          <span className="sr-only">Did not run</span>
        </>
      );
    }
    case 'status':
      return <LogStatusBadge status={entry.status} />;
    case 'findings':
      return <FindingChips findings={entry.findings} />;
  }
};

const LoadingRows: React.FC = () => (
  <div aria-busy="true" aria-label="Loading logs" className="flex flex-col">
    {[0, 1, 2, 3, 4, 5].map((key) => (
      <div key={key} className="flex items-center gap-5 border-t border-gp-line px-4 py-2.5 first:border-t-0">
        <Skeleton className="h-3.5 w-32" />
        <Skeleton className="h-3.5 flex-1" />
        <Skeleton className="h-3.5 flex-1" />
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-7 w-8" />
      </div>
    ))}
  </div>
);

const LogsPage: React.FC = () => {
  const [query, setQuery] = useState<LogQuery>(DEFAULT_QUERY);
  const [dates, setDates] = useState({ from: '', to: '' });
  const [loaded, setList] = useState<ListState>({ query: null, status: 'loading' });
  const [options, setOptions] = useState<LogFilterOptions>({ agents: [], people: [], connectors: [] });
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<LogEntry | null>(null);
  const [openCount, setOpenCount] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    fetchLogFilters().then(setOptions, () => setOptions({ agents: [], people: [], connectors: [] }));
  }, []);

  // The first page, again whenever the query changes; a stale response is dropped.
  useEffect(() => {
    const id = ++request.current;
    fetchLogsPage(query, LOGS_PAGE_SIZE).then(
      (page) => id === request.current && setList({ query, status: 'ready', ...page, loadingMore: false }),
      (error: unknown) =>
        id === request.current &&
        setList({
          query,
          status: 'error',
          error: error instanceof Error ? error : new Error('The gateway did not answer.'),
        }),
    );
  }, [query]);

  const list = useMemo<ListState>(
    () => (loaded.query === query ? loaded : { query, status: 'loading' }),
    [loaded, query],
  );

  const loadMore = () => {
    if (list.status !== 'ready' || !list.nextCursor || list.loadingMore) return;
    const id = request.current;
    setList({ ...list, loadingMore: true, moreError: undefined });
    fetchLogsPage(query, LOGS_PAGE_SIZE, list.nextCursor).then(
      (page) =>
        id === request.current &&
        setList((current) =>
          current.status === 'ready'
            ? {
                ...current,
                entries: [...current.entries, ...page.entries],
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
                moreError: error instanceof Error ? error.message : 'Could not load more.',
              }
            : current,
        ),
    );
  };

  const entries = useMemo(() => (list.status === 'ready' ? list.entries : []), [list]);
  const columns = useMemo(
    () => LOG_COLUMNS.filter((column) => !column.whenPresent || entries.some(column.whenPresent)),
    [entries],
  );

  const setFilter = (patch: Partial<LogQuery>) => setQuery((current) => ({ ...current, ...patch }));
  const setDate = (key: 'from' | 'to', value: string) => {
    const next = { ...dates, [key]: value };
    // A typed start after the end (min/max only mark it invalid) moves the other end with it.
    if (next.from && next.to && next.from > next.to) {
      if (key === 'from') next.to = next.from;
      else next.from = next.to;
    }
    setDates(next);
    setFilter({ from: dayStart(next.from), to: dayStart(next.to, true) });
  };
  const filtered = Boolean(
    query.agentId || query.userId || query.connectorId || query.executionId || query.status || query.from || query.to,
  );
  const showRun = (executionId: string) => setFilter({ executionId });
  const clearFilters = () => {
    setDates({ from: '', to: '' });
    setQuery((current) => ({ sort: current.sort, order: current.order }));
  };
  const sortBy = (column: LogColumn) => {
    if (!column.sort) return;
    setQuery((current) =>
      current.sort === column.sort
        ? { ...current, order: current.order === 'desc' ? 'asc' : 'desc' }
        : { ...current, sort: column.sort!, order: 'desc' },
    );
  };
  const openEntry = (entry: LogEntry) => {
    setShown(entry);
    setOpen(true);
    // Each opening loads the record again, so a reopened row is never shown as it was.
    setOpenCount((count) => count + 1);
  };

  let body: React.ReactNode;
  if (list.status === 'loading') {
    body = <LoadingRows />;
  } else if (list.status === 'error') {
    body = <LoadError what="logs" error={list.error} onRetry={() => setQuery((current) => ({ ...current }))} />;
  } else if (entries.length === 0) {
    body = filtered ? (
      <EmptyState
        icon={ScrollText}
        title="Nothing matches these filters"
        description="Try another agent, person, connector, run, status or date range."
        action={
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={ScrollText}
        title="No logs yet"
        description="When an agent calls a tool through Gatepoint, the call is logged here with what it sent and what came back."
      />
    );
  } else {
    body = (
      <div className={cx(tableScroll, 'max-h-[calc(100vh-18rem)] min-h-[16rem]')}>
        <table className="w-full table-fixed border-collapse text-left max-lg:table-auto">
          <caption className="sr-only">Tool call logs, sorted by {query.sort === 'time' ? 'time' : 'duration'}</caption>
          <thead>
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cx(thBase, column.className, column.align === 'right' && 'text-right')}
                  aria-sort={
                    column.sort && column.sort === query.sort
                      ? query.order === 'desc'
                        ? 'descending'
                        : 'ascending'
                      : undefined
                  }
                >
                  {column.sort ? <SortHeader column={column} query={query} onSort={sortBy} /> : column.label}
                </th>
              ))}
              <th scope="col" className={cx(thBase, 'w-12')}>
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id} className="transition-colors hover:bg-gp-fg-1/[0.03] focus-within:bg-gp-fg-1/[0.03]">
                {columns.map((column) => (
                  <td
                    key={column.id}
                    className={cx(tdBase, column.className, column.align === 'right' && 'text-right')}
                  >
                    <Cell column={column} entry={entry} onRun={showRun} />
                  </td>
                ))}
                <td className={cx(tdBase, 'text-right')}>
                  <button
                    type="button"
                    onClick={() => openEntry(entry)}
                    aria-label={`View details: ${entry.action?.title ?? 'tool call'} at ${exactTime(entry.at)}`}
                    className="inline-grid h-8 w-8 place-items-center rounded-md text-gp-fg-2 transition-colors hover:bg-gp-fg-1/[0.08] hover:text-gp-fg-1 max-md:h-11 max-md:w-11"
                  >
                    <Eye aria-hidden="true" className="h-4 w-4" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <>
      <PageHead
        title="Logs"
        lede="Every tool call, with what it sent, what came back and what Gatepoint decided."
        actions={
          <Link to="/activity" className={button('default')}>
            Activity
          </Link>
        }
      />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div role="search" aria-label="Filter logs" className="flex flex-wrap items-end gap-2.5 max-md:w-full">
          <label className="sr-only" htmlFor="logs-agent">
            Agent
          </label>
          <Select
            id="logs-agent"
            wrapperClassName="max-md:w-full"
            value={query.agentId ?? ''}
            onChange={(event) => setFilter({ agentId: event.target.value || undefined })}
          >
            <option value="">All agents</option>
            {options.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="logs-person">
            Person
          </label>
          <Select
            id="logs-person"
            wrapperClassName="max-md:w-full"
            value={query.userId ?? ''}
            onChange={(event) => setFilter({ userId: event.target.value || undefined })}
          >
            <option value="">All people</option>
            {options.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="logs-connector">
            Connector
          </label>
          <Select
            id="logs-connector"
            wrapperClassName="max-md:w-full"
            value={query.connectorId ?? ''}
            onChange={(event) => setFilter({ connectorId: event.target.value || undefined })}
          >
            <option value="">All connectors</option>
            {options.connectors.map((connector) => (
              <option key={connector.id} value={connector.id}>
                {connector.name}
              </option>
            ))}
          </Select>
          <label className="sr-only" htmlFor="logs-status">
            Status
          </label>
          <Select
            id="logs-status"
            wrapperClassName="max-md:w-full"
            value={query.status ?? ''}
            onChange={(event) => setFilter({ status: (event.target.value || undefined) as LogStatus | undefined })}
          >
            <option value="">All statuses</option>
            {(Object.keys(LOG_STATUS) as LogStatus[]).map((status) => (
              <option key={status} value={status}>
                {LOG_STATUS[status].label}
              </option>
            ))}
          </Select>
          <span className="inline-flex items-center gap-2 max-md:w-full">
            <label htmlFor="logs-from" className="text-sm/normal text-gp-fg-2">
              From
            </label>
            <input
              id="logs-from"
              type="date"
              value={dates.from}
              max={dates.to || undefined}
              onChange={(event) => setDate('from', event.target.value)}
              className={cx(fieldControl, 'w-[10rem] [color-scheme:light_dark]')}
            />
            <label htmlFor="logs-to" className="text-sm/normal text-gp-fg-2">
              to
            </label>
            <input
              id="logs-to"
              type="date"
              value={dates.to}
              min={dates.from || undefined}
              onChange={(event) => setDate('to', event.target.value)}
              className={cx(fieldControl, 'w-[10rem] [color-scheme:light_dark]')}
            />
          </span>
          {query.executionId ? (
            <span
              className="inline-flex h-10 items-center gap-1.5 rounded-md border border-gp-line pl-3 pr-1.5 text-sm/normal text-gp-fg-1 max-md:min-h-[44px]"
              title={`Run ${query.executionId}`}
            >
              One run · <span className="font-mono text-[13px]/normal">{shortRunId(query.executionId)}</span>
              <button
                type="button"
                onClick={() => setFilter({ executionId: undefined })}
                aria-label="Show calls from every run"
                className="inline-grid h-7 w-7 place-items-center rounded-sm text-gp-fg-2 hover:bg-gp-fg-1/[0.08] hover:text-gp-fg-1"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            </span>
          ) : null}
          {filtered ? (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          ) : null}
        </div>
        {list.status === 'ready' && entries.length > 0 ? (
          <p className="text-sm/normal text-gp-fg-2" aria-live="polite">
            {entries.length.toLocaleString()} {entries.length === 1 ? 'call' : 'calls'}
            {query.executionId ? ' from one run' : ''}
            {list.nextCursor ? ' loaded' : ''}
          </p>
        ) : null}
      </div>

      <Panel aria-label="Logs">
        {body}
        {list.status === 'ready' && entries.length > 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-gp-line px-4 py-2.5">
            {list.nextCursor ? (
              <Button variant="secondary" size="sm" loading={list.loadingMore} onClick={loadMore}>
                Load more
              </Button>
            ) : (
              <p className="text-[13px]/normal text-gp-fg-3">That is every call that matches.</p>
            )}
            {list.moreError ? (
              <p role="alert" className="text-[13px]/normal text-gp-block">
                {list.moreError}
              </p>
            ) : null}
          </div>
        ) : null}
      </Panel>

      <LogDrawer open={open} shown={shown} openCount={openCount} onClose={() => setOpen(false)} />
    </>
  );
};

export default LogsPage;
