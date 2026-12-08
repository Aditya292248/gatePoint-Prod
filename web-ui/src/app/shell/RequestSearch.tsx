// Request search: Ctrl/Cmd+K or the header's search button opens it, Escape closes it. It searches
// the workspace's recent requests and every approval still waiting by what was asked and by agent,
// and a result opens that request (its approval, or its record in Activity).
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Dialog } from '../../ui';
import { fetchApprovals } from '../data/api';
import {
  DECISION_STATUS,
  EXECUTION_STATUS,
  approvalExecution,
  fetchRecentRequests,
  requestHref,
  searchRequests,
  type AgentRequest,
} from '../data/requests';
import { timeAgo, useNow } from '../pages/approvals/approvalView';
import { Status } from '../ui/kit';
import { cx, fieldControl } from '../ui/styles';

type Load = { status: 'loading' } | { status: 'error'; error: Error } | { status: 'ready'; requests: AgentRequest[] };

/** Recent requests plus every pending approval (which may be older than the recent page), newest first. */
async function loadSearchable(): Promise<AgentRequest[]> {
  const [recent, pending] = await Promise.all([fetchRecentRequests(), fetchApprovals('pending', 50)]);
  const seen = new Set(recent.map((request) => request.id));
  const waiting: AgentRequest[] = pending.approvals
    .filter((item) => !seen.has(item.toolCallId))
    .map((item) => ({
      id: item.toolCallId,
      title: item.summary,
      agentName: item.agentName,
      agentId: null,
      at: item.createdAt,
      decision: 'ask',
      execution: approvalExecution(item),
      approvalId: item.id,
      entries: [],
    }));
  return [...waiting, ...recent].sort((a, b) => b.at.localeCompare(a.at));
}

const MAX_RESULTS = 20;

const RequestSearch: React.FC<{ open: boolean; onOpenChange: (open: boolean) => void }> = ({ open, onOpenChange }) => {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const now = useNow(30_000);

  // Each opening loads afresh, so a request that arrived a moment ago can be found.
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setQuery('');
    setActive(0);
    setLoad({ status: 'loading' });
    // The search box takes focus once the dialog has placed its own initial focus.
    const focusTimer = window.setTimeout(() => input.current?.focus(), 0);
    loadSearchable().then(
      (requests) => alive && setLoad({ status: 'ready', requests }),
      (error: unknown) =>
        alive && setLoad({ status: 'error', error: error instanceof Error ? error : new Error(String(error)) }),
    );
    return () => {
      alive = false;
      window.clearTimeout(focusTimer);
    };
  }, [open]);

  const results = useMemo(
    () => (load.status === 'ready' ? searchRequests(load.requests, query).slice(0, MAX_RESULTS) : []),
    [load, query],
  );

  const openRequest = (request: AgentRequest) => {
    onOpenChange(false);
    navigate(requestHref(request));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!results.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((index) => (index + step + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      openRequest(results[Math.min(active, results.length - 1)]);
    }
  };

  const optionId = (index: number) => `${listId}-option-${index}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Search requests" className="!max-w-xl">
      <label htmlFor={`${listId}-input`} className="mb-2 block text-sm/normal font-medium text-gray-100">
        What the agent asked for, or the agent&apos;s name
      </label>
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-2"
        />
        <input
          ref={input}
          id={`${listId}-input`}
          type="search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={results.length ? optionId(Math.min(active, results.length - 1)) : undefined}
          autoComplete="off"
          placeholder="Search requests"
          className={cx(fieldControl, 'w-full pl-9')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
      </div>

      <div className="mt-4 min-h-[120px]">
        {load.status === 'loading' ? (
          <p aria-live="polite" className="py-6 text-center text-[15px]/normal text-gp-fg-2">
            Loading requests…
          </p>
        ) : null}
        {load.status === 'error' ? (
          <p role="alert" className="py-6 text-center text-[15px]/normal text-gp-block">
            Couldn&apos;t load requests: {load.error.message}
          </p>
        ) : null}
        {load.status === 'ready' && !results.length ? (
          <p className="py-6 text-center text-[15px]/normal text-gp-fg-2" aria-live="polite">
            {load.requests.length
              ? 'No matching requests. Try an agent name or a shorter search.'
              : 'No requests yet. They appear here once an agent uses a tool.'}
          </p>
        ) : null}
        {results.length ? (
          <ul id={listId} role="listbox" aria-label="Matching requests" className="flex flex-col gap-1">
            {results.map((request, index) => {
              const selected = index === Math.min(active, results.length - 1);
              const execution = EXECUTION_STATUS[request.execution];
              const decision = DECISION_STATUS[request.decision];
              const state =
                request.execution === 'awaiting_approval'
                  ? execution
                  : request.decision === 'block'
                    ? decision
                    : execution;
              return (
                <li
                  key={request.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => openRequest(request)}
                  className={cx(
                    'cursor-pointer rounded-md border px-3 py-2.5',
                    selected ? 'border-gp-link/60 bg-gp-primary/[0.12]' : 'border-transparent bg-gp-fg-1/[0.03]',
                  )}
                >
                  <span className="block break-words text-[15px]/snug font-semibold text-gp-fg-1">{request.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]/normal text-gp-fg-2">
                    {request.agentName ? <span>{request.agentName}</span> : null}
                    <span>{timeAgo(request.at, now)}</span>
                    <Status tone={state.tone} className="!text-[13px]">
                      {state.label}
                    </Status>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <p className="mt-3 text-[13px]/normal text-gp-fg-3">
        ↑ ↓ to move, Enter to open. Searches recent requests and every approval still waiting.
      </p>
    </Dialog>
  );
};

export default RequestSearch;
