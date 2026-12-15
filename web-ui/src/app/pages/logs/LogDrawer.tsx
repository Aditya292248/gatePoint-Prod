// The eye button's drawer on the Logs page: one row in full. Its redacted input and output as
// pretty JSON, the facts the gateway derived, the rule that decided in plain words, who approved or
// denied it and when, its timing, the decision log's lines, the tool call id and the run id. Fetched
// by id (GET /v1/dashboard/logs/:logId), so it always shows the gateway's current record.
import React, { useEffect, useState } from 'react';
import { Plug } from 'lucide-react';
import { Link } from 'react-router-dom';
import { fetchLogEntry, type LogDetail, type LogEntry } from '../../data/logs';
import { Drawer, Skeleton } from '../../../ui';
import BrandMark from '../../ui/BrandMark';
import CopyField from '../../ui/CopyField';
import { LoadError } from '../../ui/kit';
import { textLink } from '../../ui/styles';
import { exactTime } from '../activity/timeline';
import { FindingChips, LogStatusBadge } from './LogBits';
import { ACTOR_LABEL, LOG_TYPE_LABEL, formatDuration } from './logsConfig';

/** A finished load, for `key` (the row id, the opening and the attempt); any other key is still loading. */
type Loaded = { key: string; status: 'ready'; entry: LogDetail } | { key: string; status: 'error'; error: Error };

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <section className="border-t border-gp-line pt-4 first:border-t-0 first:pt-0">
    <h3 className="mb-2 text-base/snug font-semibold text-gp-fg-1">{title}</h3>
    {children}
  </section>
);

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-[9rem_1fr] items-baseline gap-x-4 py-1.5 max-md:grid-cols-1 max-md:gap-y-0.5">
    <dt className="text-sm/normal text-gp-fg-2">{label}</dt>
    <dd className="min-w-0 break-words text-[15px]/normal text-gp-fg-1">{children}</dd>
  </div>
);

const Time: React.FC<{ iso: string | null }> = ({ iso }) =>
  iso ? (
    <time dateTime={iso} className="tabular-nums">
      {exactTime(iso)}
    </time>
  ) : (
    <span className="text-gp-fg-3">Not recorded</span>
  );

const Json: React.FC<{ label: string; value: { value: unknown; truncated: boolean } }> = ({ label, value }) => (
  <>
    <pre
      aria-label={label}
      tabIndex={0}
      className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border border-gp-line bg-gp-well p-3 font-mono text-[13px]/relaxed text-gp-fg-1"
    >
      {typeof value.value === 'string' && value.truncated ? value.value : JSON.stringify(value.value, null, 2)}
    </pre>
    {value.truncated ? (
      <p className="mt-1.5 text-[13px]/normal text-gp-fg-2">Cut to fit: the full value is too large to show here.</p>
    ) : null}
  </>
);

const factValue = (value: unknown) =>
  typeof value === 'string' ? value : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : JSON.stringify(value);

const APPROVAL_WORDS: Record<NonNullable<LogDetail['approval']>['status'], string> = {
  pending: 'Waiting for a decision',
  approved: 'Approved',
  denied: 'Denied',
  expired: 'Expired',
};

const VIA_WORDS: Record<'dashboard' | 'slack' | 'system', string> = {
  dashboard: 'in the dashboard',
  slack: 'in Slack',
  system: 'by Gatepoint',
};

const Body: React.FC<{ entry: LogDetail }> = ({ entry }) => {
  const derived = Object.entries(entry.derived);
  const duration = formatDuration(entry.timing.durationMs);
  const wait = formatDuration(entry.timing.approvalWaitMs);
  return (
    <div className="flex flex-col gap-5">
      <dl>
        <Field label="Status">
          <LogStatusBadge status={entry.status} />
        </Field>
        <Field label="Type">{LOG_TYPE_LABEL[entry.type] ?? entry.type}</Field>
        <Field label="Actor">
          {ACTOR_LABEL[entry.actor.kind]}
          {entry.actor.agent ? ` · ${entry.actor.agent.name}` : ''}
          {entry.actor.person ? ` for ${entry.actor.person.name}` : ''}
        </Field>
        <Field label="Connector">
          {entry.connector ? (
            <span className="inline-flex items-center gap-2">
              <BrandMark id={entry.connector.id} fallback={Plug} size="xs" />
              {entry.connector.name}
            </span>
          ) : (
            'Unknown connector'
          )}
        </Field>
        <Field label="Rule">{entry.rule ?? <span className="text-gp-fg-3">No rule was recorded</span>}</Field>
        {entry.findings?.length ? (
          <Field label="Detectors">
            <FindingChips findings={entry.findings} />
          </Field>
        ) : null}
      </dl>

      {entry.approval ? (
        <Section title="Approval">
          <dl>
            <Field label="Decision">{APPROVAL_WORDS[entry.approval.status]}</Field>
            <Field label="Decided by">
              {entry.approval.decidedBy ? (
                <>
                  {entry.approval.decidedBy}
                  {entry.approval.decidedVia && entry.approval.decidedVia !== 'system'
                    ? ` ${VIA_WORDS[entry.approval.decidedVia]}`
                    : ''}
                </>
              ) : (
                <span className="text-gp-fg-3">Nobody yet</span>
              )}
            </Field>
            <Field label="Asked at">
              <Time iso={entry.approval.requestedAt} />
            </Field>
            <Field label="Decided at">
              <Time iso={entry.approval.decidedAt} />
            </Field>
          </dl>
        </Section>
      ) : null}

      <Section title="Input">
        <Json label="Input, redacted" value={entry.inputFull} />
      </Section>

      <Section title="Output">
        {entry.outputFull ? (
          <Json label="Output, redacted" value={entry.outputFull} />
        ) : entry.outputKind === 'restricted' ? (
          <p className="text-[15px]/normal text-gp-fg-2">
            Only workspace reviewers and admins can see what a tool call returned.
          </p>
        ) : entry.error ? (
          <p className="text-[15px]/normal text-gp-fg-1">
            {entry.error.code ? (
              <code className="mr-2 font-mono text-[13px] text-gp-fg-2">{entry.error.code}</code>
            ) : null}
            {entry.error.message}
          </p>
        ) : (
          <p className="text-[15px]/normal text-gp-fg-2">No result was recorded.</p>
        )}
      </Section>

      {derived.length ? (
        <Section title="Derived facts">
          <dl>
            {derived.map(([key, value]) => (
              <Field key={key} label={key.replace(/_/g, ' ')}>
                <span className="font-mono text-[13px]">{factValue(value)}</span>
              </Field>
            ))}
          </dl>
        </Section>
      ) : null}

      <Section title="Timing">
        <dl>
          <Field label="Requested">
            <Time iso={entry.at} />
          </Field>
          <Field label="Started">
            <Time iso={entry.timing.startedAt} />
          </Field>
          <Field label="Completed">
            <Time iso={entry.timing.completedAt} />
          </Field>
          <Field label="Duration">{duration ?? <span className="text-gp-fg-3">Did not run</span>}</Field>
          {wait ? <Field label="Waited for approval">{wait}</Field> : null}
        </dl>
      </Section>

      {entry.events.length ? (
        <Section title="Decision log">
          <ol className="flex flex-col gap-2">
            {entry.events.map((event, index) => (
              <li key={`${event.at}:${index}`} className="text-[15px]/normal text-gp-fg-1">
                {event.line}
                <span className="block text-[13px]/normal text-gp-fg-2">
                  <Time iso={event.at} />
                </span>
              </li>
            ))}
          </ol>
          <Link to={`/activity?request=${encodeURIComponent(entry.id)}`} className={`${textLink} mt-3 inline-block`}>
            Open in Activity
          </Link>
        </Section>
      ) : null}

      <Section title="Tool call id">
        <CopyField value={entry.id} label="Copy the tool call id" />
      </Section>

      {entry.executionId ? (
        <Section title="Run id">
          <p className="mb-2 text-sm/normal text-gp-fg-2">
            The agent labeled this call as part of one run, such as one script that made several calls.
          </p>
          <CopyField value={entry.executionId} label="Copy the run id" />
        </Section>
      ) : null}
    </div>
  );
};

/**
 * `shown` is the row the drawer is for; it stays set while the drawer animates closed. `openCount`
 * changes each time it opens, so every opening fetches the record again.
 */
const LogDrawer: React.FC<{ open: boolean; shown: LogEntry | null; openCount: number; onClose: () => void }> = ({
  open,
  shown,
  openCount,
  onClose,
}) => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const id = shown?.id ?? null;

  const key = id ? `${id}:${openCount}:${attempt}` : null;

  useEffect(() => {
    if (!id || !key || !open) return;
    let live = true;
    fetchLogEntry(id).then(
      (entry) => live && setLoaded({ key, status: 'ready', entry }),
      (error: unknown) =>
        live &&
        setLoaded({
          key,
          status: 'error',
          error: error instanceof Error ? error : new Error('The gateway did not answer.'),
        }),
    );
    return () => {
      live = false;
    };
  }, [id, key, open]);

  const current = loaded && loaded.key === key ? loaded : null;
  let body: React.ReactNode;
  if (current?.status === 'ready') {
    body = <Body entry={current.entry} />;
  } else if (current?.status === 'error') {
    body = (
      <LoadError
        what="this log entry"
        error={current.error}
        onRetry={() => setAttempt((value) => value + 1)}
        className="rounded-md border border-gp-line px-4"
      />
    );
  } else {
    body = (
      <div aria-busy="true" aria-label="Loading the log entry" className="flex flex-col gap-3">
        <Skeleton className="h-5 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="mt-4 h-32 w-full" />
      </div>
    );
  }

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={shown?.action?.title ?? 'Log entry'}
      description={shown ? exactTime(shown.at) : undefined}
      closeLabel="Close details"
    >
      {body}
    </Drawer>
  );
};

export default LogDrawer;
