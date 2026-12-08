// The request inspection drawer on Activity: one tool call's policy decision and execution, side by
// side but separate, a link to its approval when a person was asked, and every recorded event with
// its exact time, seq and (behind "Hash and payload") the hash chain fields. A call's full record is
// fetched by tool_call_id, so a deep link (/activity?request=<id>) works for a call that is not on the
// loaded page, and a filtered list still inspects the whole call. Workspace changes (rule and
// connection changes) open as a single recorded event.
import React, { useEffect, useMemo, useState } from 'react';
import { SearchX } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AuditEntry } from '../../data/audit';
import { DECISION_STATUS, EXECUTION_STATUS, requestHref, toRequest } from '../../data/requests';
import { Drawer, EmptyState, Skeleton } from '../../../ui';
import { LoadError, Status } from '../../ui/kit';
import { button } from '../../ui/styles';
import { fetchCallEntries } from './activityData';
import { eventLabel, exactTime, groupEntries, mergeEntries } from './timeline';

/** What the drawer shows: a tool call (by id) or one entry without a tool call (by seq). */
export type Inspection = { type: 'call'; id: string } | { type: 'entry'; seq: string };

type CallRecord =
  | { key: string; status: 'loading' }
  | { key: string; status: 'ready'; entries: AuditEntry[] }
  | { key: string; status: 'error'; error: Error };

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-[9rem_1fr] items-baseline gap-x-4 border-t border-gp-line py-3 first:border-t-0 max-md:grid-cols-1 max-md:gap-y-1">
    <dt className="text-sm/normal text-gp-fg-2">{label}</dt>
    <dd className="min-w-0 text-[15px]/normal text-gp-fg-1">{children}</dd>
  </div>
);

const Time: React.FC<{ iso: string }> = ({ iso }) => (
  <time dateTime={iso} className="tabular-nums">
    {exactTime(iso)}
  </time>
);

const Hash: React.FC<{ value: string }> = ({ value }) => (
  <code className="block break-all font-mono text-[13px]/normal text-gp-fg-2">{value}</code>
);

/** One recorded event: its line, kind, exact time and seq; the chain fields and payload on demand. */
const EventItem: React.FC<{ entry: AuditEntry; broken: boolean }> = ({ entry, broken }) => (
  <li className="border-t border-gp-line py-3.5 first:border-t-0">
    <p className="break-words text-[15px]/normal text-gp-fg-1">{entry.line}</p>
    <p className="mt-1 text-[13px]/normal text-gp-fg-2">
      {eventLabel(entry.kind)} · <Time iso={entry.at} /> · <span className="tabular-nums">Entry #{entry.seq}</span>
    </p>
    {broken ? (
      <p className="mt-1 text-[13px]/normal font-semibold text-gp-block">
        This entry does not match its fingerprint: it, or the entry before it, was changed after it was written.
      </p>
    ) : null}
    <details className="group mt-2">
      <summary className="w-fit cursor-pointer rounded-sm text-[13px]/normal font-medium text-gp-link underline-offset-4 hover:underline">
        Hash and payload
      </summary>
      <dl className="mt-2 grid gap-2 rounded-md border border-gp-line bg-gp-well p-3 text-[13px]/normal">
        <div>
          <dt className="text-gp-fg-3">Hash</dt>
          <dd>
            <Hash value={entry.hash} />
          </dd>
        </div>
        <div>
          <dt className="text-gp-fg-3">Previous hash</dt>
          <dd>
            <Hash value={entry.prevHash} />
          </dd>
        </div>
        <div>
          <dt className="text-gp-fg-3">Kind</dt>
          <dd className="font-mono text-gp-fg-2">{entry.kind}</dd>
        </div>
        <div>
          <dt className="text-gp-fg-3">Payload (exactly what was hashed)</dt>
          <dd>
            <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[13px]/relaxed text-gp-fg-2">
              {JSON.stringify(entry.payload, null, 2)}
            </pre>
          </dd>
        </div>
      </dl>
    </details>
  </li>
);

const Events: React.FC<{ entries: AuditEntry[]; brokenSeq: string | null; title?: string }> = ({
  entries,
  brokenSeq,
  title = 'Recorded events',
}) => (
  <section aria-labelledby="inspect-events" className="mt-6">
    <h3 id="inspect-events" className="text-base/snug font-semibold text-gp-fg-1">
      {title}
    </h3>
    <p className="mt-1 text-sm/normal text-gp-fg-2">Oldest first, in your local time.</p>
    <ol aria-label={title} className="mt-2">
      {entries.map((entry) => (
        <EventItem key={entry.seq} entry={entry} broken={entry.seq === brokenSeq} />
      ))}
    </ol>
  </section>
);

/** Fetches every entry of the call; `known` (from the loaded page) shows meanwhile. */
function useCallRecord(id: string | null, attempt: number): CallRecord | null {
  const key = `${id}:${attempt}`;
  const [record, setRecord] = useState<CallRecord | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    fetchCallEntries(id).then(
      (page) => live && setRecord({ key, status: 'ready', entries: page.entries }),
      (error: unknown) =>
        live && setRecord({ key, status: 'error', error: error instanceof Error ? error : new Error(String(error)) }),
    );
    return () => {
      live = false;
    };
  }, [id, key]);
  if (!id) return null;
  return record?.key === key ? record : { key, status: 'loading' };
}

const RequestInspector: React.FC<{
  /** null while closed; the drawer keeps showing `shown` as it closes. */
  open: boolean;
  shown: Inspection | null;
  onClose: () => void;
  /** Everything on the loaded page, to show at once and for workspace changes. */
  loaded: AuditEntry[];
  brokenSeq: string | null;
  now: number;
}> = ({ open, shown, onClose, loaded, brokenSeq, now }) => {
  const [attempt, setAttempt] = useState(0);
  const callId = shown?.type === 'call' ? shown.id : null;
  const record = useCallRecord(callId, attempt);

  const request = useMemo(() => {
    if (!callId) return null;
    const known = loaded.filter((entry) => entry.toolCallId === callId);
    const fetched = record?.status === 'ready' ? record.entries : [];
    const group = groupEntries(mergeEntries(known, fetched)).find((item) => item.toolCallId === callId);
    return group ? toRequest(group, now) : null;
  }, [callId, loaded, record, now]);

  const entry = shown?.type === 'entry' ? (loaded.find((item) => item.seq === shown.seq) ?? null) : null;

  let title: React.ReactNode = 'Request';
  let description: React.ReactNode;
  let body: React.ReactNode;

  if (shown?.type === 'entry') {
    title = entry ? eventLabel(entry.kind) : 'Recorded event';
    description = entry?.agent?.name ? `Agent: ${entry.agent.name}` : undefined;
    body = entry ? (
      <>
        <dl>
          <Field label="What happened">{entry.line}</Field>
          <Field label="Recorded">
            <Time iso={entry.at} />
          </Field>
        </dl>
        <Events entries={[entry]} brokenSeq={brokenSeq} title="Recorded event" />
      </>
    ) : (
      <p>This event is no longer in the loaded list.</p>
    );
  } else if (request) {
    const decision = DECISION_STATUS[request.decision];
    const execution = EXECUTION_STATUS[request.execution];
    title = request.title;
    description = request.agentName ? `Agent: ${request.agentName}` : 'Agent not recorded';
    body = (
      <>
        <dl>
          <Field label="Requested">
            <Time iso={request.at} />
          </Field>
          <Field label="Policy decision">
            <Status tone={decision.tone}>{decision.label}</Status>
          </Field>
          <Field label="Execution">
            <Status tone={execution.tone}>{execution.label}</Status>
          </Field>
          {request.approvalId ? (
            <Field label="Approval">
              <Link to={requestHref(request)} className={button('default', 'sm')}>
                Open approval
              </Link>
            </Field>
          ) : null}
        </dl>
        {record?.status === 'loading' ? (
          <p className="mt-4 text-sm/normal text-gp-fg-2" aria-busy="true">
            Loading the full record of this request…
          </p>
        ) : null}
        {record?.status === 'error' ? (
          <LoadError
            what="the full record of this request"
            error={record.error}
            onRetry={() => setAttempt((value) => value + 1)}
            className="mt-4 rounded-md border border-gp-line px-4"
          />
        ) : null}
        <Events entries={request.entries} brokenSeq={brokenSeq} />
      </>
    );
  } else if (record?.status === 'error') {
    body = (
      <LoadError
        what="this request"
        error={record.error}
        onRetry={() => setAttempt((value) => value + 1)}
        className="rounded-md border border-gp-line px-4"
      />
    );
  } else if (record?.status === 'ready') {
    title = 'Request not found';
    body = (
      <EmptyState
        icon={SearchX}
        title="No recorded request with this id"
        description="The link may be mistyped, or the request belongs to another workspace."
      />
    );
  } else {
    body = (
      <div aria-busy="true" aria-label="Loading the request" className="flex flex-col gap-3">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="mt-4 h-16 w-full" />
      </div>
    );
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      description={description}
      closeLabel="Close inspection"
    >
      {body}
    </Drawer>
  );
};

export default RequestInspector;
