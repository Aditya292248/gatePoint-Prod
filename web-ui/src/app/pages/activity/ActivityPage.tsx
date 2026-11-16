import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronRight, History, ShieldAlert } from 'lucide-react';
import {
  AUDIT_KINDS,
  fetchAgentOptions,
  fetchAuditPage,
  type AuditEntry,
  type AuditFilters,
  type AuditTone,
  type ChainStatus,
} from '../../data/audit';
import PageHead from '../../shell/PageHead';
import { Badge, Button, Card, EmptyState, Skeleton, cx, useMotionPreset } from '../../../ui';
import ChainBadge from './ChainBadge';
import CheckpointControls from './CheckpointControls';
import { groupEntries, mergeEntries, type AuditGroup } from './timeline';

// `filters` is what the list was loaded for: while it differs from the current filters, the page
// shows the loading state.
type ListState = { filters: AuditFilters | null } & (
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; entries: AuditEntry[]; nextCursor: string | null; loadingMore: boolean; moreError?: string }
);

const NODE: Record<AuditTone, string> = {
  allow: 'bg-gp-allow-dot',
  ask: 'bg-gp-ask-dot',
  block: 'bg-gp-block-dot',
  info: 'bg-gp-highlight',
  neutral: 'bg-gray-400',
};

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const dateOf = (iso: string) =>
  new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const kindLabel = (kind: string) =>
  kind === 'chain.genesis' ? 'Log started' : (AUDIT_KINDS.find((option) => option.value === kind)?.label ?? kind);

const selectClass =
  'h-9 rounded-lg border border-gp-muted/60 bg-[#070707] px-3 text-sm text-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus';

/** One step of a group: the line, and on expand its seq, hash prefix and the raw payload. */
const EntryRow: React.FC<{ entry: AuditEntry; broken: boolean }> = ({ entry, broken }) => {
  const [open, setOpen] = useState(false);
  const detailsId = `entry-${entry.seq}`;
  return (
    <li className="relative pl-7">
      <span
        aria-hidden="true"
        className={cx(
          'absolute left-[3px] top-[9px] h-2.5 w-2.5 rounded-full ring-4 ring-[#070707]',
          broken ? 'bg-gp-block-dot' : NODE[entry.tone],
        )}
      />
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((value) => !value)}
        className={cx(
          'group flex w-full items-start gap-3 rounded-lg px-2 py-1.5 text-left transition-colors duration-gp-fast hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gp-focus',
          broken && 'bg-gp-block-tint/10 ring-1 ring-gp-block-tint/50',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm/normal text-gray-200">{entry.line}</span>
          <span className="mt-0.5 block text-xs text-gray-500">
            {kindLabel(entry.kind)} · <span className="tabular-nums">{timeOf(entry.at)}</span> ·{' '}
            <span className="tabular-nums">#{entry.seq}</span>
            {broken ? <span className="font-semibold text-gp-block"> · does not match its hash</span> : null}
          </span>
        </span>
        <ChevronRight
          aria-hidden="true"
          className={cx(
            'mt-1 h-4 w-4 shrink-0 text-gray-500 transition-transform duration-gp-fast motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
      </button>
      {open ? (
        <dl
          id={detailsId}
          className="mx-2 mb-2 mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl border border-gp-muted/60 bg-[#070707] p-3.5 text-xs"
        >
          <dt className="text-gray-500">Entry</dt>
          <dd className="font-mono tabular-nums text-gray-300">#{entry.seq}</dd>
          <dt className="text-gray-500">Hash</dt>
          <dd className="font-mono text-gray-300" title={entry.hash}>
            {entry.hash.slice(0, 12)}…
          </dd>
          <dt className="text-gray-500">Kind</dt>
          <dd className="font-mono text-gray-300">{entry.kind}</dd>
          <dt className="text-gray-500">Payload</dt>
          <dd className="min-w-0">
            <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11.5px]/relaxed text-gray-300">
              {JSON.stringify(entry.payload, null, 2)}
            </pre>
          </dd>
        </dl>
      ) : null}
    </li>
  );
};

const GroupCard: React.FC<{ group: AuditGroup; brokenSeq: string | null; index: number }> = ({
  group,
  brokenSeq,
  index,
}) => {
  const preset = useMotionPreset('slideUp');
  return (
    <motion.li
      initial={preset.initial}
      animate={preset.animate}
      transition={{ ...preset.transition, delay: Math.min(index, 8) * 0.03 }}
    >
      <Card className="p-5 max-[640px]:p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
              {group.toolCallId ? 'Tool call' : 'Workspace change'} · {dateOf(group.startedAt)}
            </p>
            {group.toolCallId ? <h2 className="mt-1 text-base/snug font-semibold text-white">{group.title}</h2> : null}
          </div>
          {group.outcome ? (
            <Badge tone={group.outcome.tone} dot>
              {group.outcome.label}
            </Badge>
          ) : null}
        </div>
        <ol className="relative mt-3 before:absolute before:bottom-3 before:left-[7px] before:top-3 before:w-px before:bg-gp-muted/60">
          {group.entries.map((entry) => (
            <EntryRow key={entry.seq} entry={entry} broken={entry.seq === brokenSeq} />
          ))}
        </ol>
      </Card>
    </motion.li>
  );
};

const ActivityPage: React.FC = () => {
  const [filters, setFilters] = useState<AuditFilters>({});
  const [loaded, setList] = useState<ListState>({ filters: null, status: 'loading' });
  const [chain, setChain] = useState<ChainStatus | null>(null);
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([]);
  const request = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);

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
          message: error instanceof Error ? error.message : 'Could not load activity.',
        }),
    );
  }, [filters]);

  const list = useMemo<ListState>(
    () => (loaded.filters === filters ? loaded : { filters, status: 'loading' }),
    [loaded, filters],
  );

  // `auto` is the scroll trigger: after a failed page it waits for the "Load older entries" button,
  // so an observer re-created on the error does not retry in a loop while the gateway is down.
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
                  status: 'ready',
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
                  moreError: error instanceof Error ? error.message : 'Could not load older entries.',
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

  const groups = useMemo(() => (list.status === 'ready' ? groupEntries(list.entries) : []), [list]);
  const brokenSeq = chain && !chain.ok ? chain.firstBadSeq : null;
  const filtered = Boolean(filters.kind || filters.agentId);

  return (
    <>
      <PageHead
        title="Activity"
        lede="Every request an agent made, the rule that decided it, who approved or denied it, and what ran. Each entry is chained to the one before it, so a changed or missing entry shows up."
        actions={
          <div className="flex flex-wrap items-start gap-3">
            <ChainBadge onResult={setChain} />
            <CheckpointControls />
          </div>
        }
      />

      {brokenSeq ? (
        <div
          className="flex items-start gap-3 rounded-2xl border border-gp-block-tint/40 bg-gp-block-tint/10 p-4 text-sm text-gp-block"
          data-testid="chain-broken"
        >
          <ShieldAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <p>
            <b className="font-semibold">Entry #{brokenSeq} does not match the chain.</b>{' '}
            <span className="text-gp-block/80">
              It, or the entry before it, was changed or removed after it was written. Entries before #{brokenSeq}{' '}
              verified. Treat what this page shows from #{brokenSeq} on as untrusted.
            </span>
          </p>
        </div>
      ) : null}

      <div role="search" aria-label="Filter activity" className="flex flex-wrap items-center gap-2.5">
        <label className="sr-only" htmlFor="activity-kind">
          Kind
        </label>
        <select
          id="activity-kind"
          className={selectClass}
          value={filters.kind ?? ''}
          onChange={(event) => setFilters((current) => ({ ...current, kind: event.target.value || undefined }))}
        >
          <option value="">All events</option>
          {AUDIT_KINDS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="activity-agent">
          Agent
        </label>
        <select
          id="activity-agent"
          className={selectClass}
          value={filters.agentId ?? ''}
          onChange={(event) => setFilters((current) => ({ ...current, agentId: event.target.value || undefined }))}
        >
          <option value="">All agents</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </select>
        {filtered ? (
          <Button variant="ghost" size="sm" onClick={() => setFilters({})}>
            Clear filters
          </Button>
        ) : null}
      </div>

      {list.status === 'loading' ? (
        <div aria-busy="true" aria-label="Loading activity" className="grid gap-3">
          {[0, 1, 2].map((key) => (
            <Card key={key} padded>
              <Skeleton className="h-3 w-40" />
              <Skeleton className="mt-3 h-4 w-3/4" />
              <Skeleton className="mt-4 h-3 w-1/2" />
              <Skeleton className="mt-2 h-3 w-2/5" />
            </Card>
          ))}
        </div>
      ) : list.status === 'error' ? (
        <EmptyState
          icon={History}
          title="Could not load activity"
          description={list.message}
          action={
            <Button variant="secondary" onClick={() => setFilters((current) => ({ ...current }))}>
              Try again
            </Button>
          }
        />
      ) : groups.length === 0 ? (
        <EmptyState
          icon={History}
          title={filtered ? 'Nothing matches these filters' : 'No activity yet'}
          description={
            filtered
              ? 'Try another kind or agent.'
              : 'When an agent calls a tool through Gatepoint, each step is recorded here.'
          }
        />
      ) : (
        <>
          <ol aria-label="Activity timeline" className="grid gap-3">
            {groups.map((group, index) => (
              <GroupCard key={group.key} group={group} brokenSeq={brokenSeq} index={index} />
            ))}
          </ol>
          <div ref={sentinel} className="flex flex-col items-center gap-2 py-2">
            {list.nextCursor ? (
              <Button variant="secondary" size="sm" loading={list.loadingMore} onClick={() => loadMore()}>
                Load older entries
              </Button>
            ) : (
              <p className="text-xs text-gray-500">This is the start of the log.</p>
            )}
            {list.moreError ? (
              <p role="alert" className="text-xs text-gp-block">
                {list.moreError}
              </p>
            ) : null}
          </div>
        </>
      )}
    </>
  );
};

export default ActivityPage;
