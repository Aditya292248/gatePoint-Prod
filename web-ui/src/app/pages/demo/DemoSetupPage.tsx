// /demo/setup: the hosted demo's guide, from connecting the visitor's assistant to their first
// decision. It reads GET /v1/demo/progress every few seconds (and whenever the tab comes back into
// view), so it only ever reports what Gatepoint itself has observed:
//
// 1. Connect: the server URL, the chosen app's current setup steps (the Connect page's guides) and
//    "Open Claude" / "Open ChatGPT". Opening the app only means setup has started; "Connected"
//    appears once the app has made an authenticated MCP request, and names Claude or ChatGPT only
//    when Gatepoint verified the app's identity.
// 2. Ask: the exact demo prompt, shown once connected, and a follow-up prompt.
// 3. Review: the forward this visitor's assistant made, with a button to its exact approval (the
//    existing approval page), and its outcome: waiting, blocked, denied, expired, approved,
//    sending, sent (checked against the demo outbox), failed or unknown. The outcome names the
//    assistant that made the forward, and only when Gatepoint verified it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, ExternalLink, Hand, Loader2, Paperclip, XCircle } from 'lucide-react';

import { Badge, Button, Card, CardBody, CardDescription, CardHeader, CardTitle, Skeleton, cx } from '../../../ui';
import { DemoApiError, demoApi, type DemoClient, type DemoProgress } from '../../../services/demoApi';
import PageHead from '../../shell/PageHead';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import CopyField from '../../ui/CopyField';
import ClientSteps from '../connect/ClientSteps';
import { clientGuides } from '../connect/clients';
import {
  CLIENT_LABEL,
  CLIENT_OPEN_URL,
  CLIENT_REQUIREMENT,
  DEMO_PROMPT,
  FINAL_FORWARD_STATUSES,
  FOLLOW_UP_PROMPT,
  forwardCopy,
} from './demoCopy';

export const PROGRESS_POLL_MS = 3000;
/** Once the forward has a final outcome: enough to notice a retry without hammering the gateway. */
export const SLOW_POLL_MS = 15_000;

const startedKey = (client: DemoClient) => `gatepoint.demo.setupStarted.${client}`;

function readStarted(client: DemoClient): boolean {
  try {
    return window.sessionStorage.getItem(startedKey(client)) === '1';
  } catch {
    return false;
  }
}

function useProgress() {
  const [progress, setProgress] = useState<DemoProgress | null>(null);
  const [error, setError] = useState<DemoApiError | null>(null);
  const active = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await demoApi.progress();
      if (!active.current) return;
      setProgress(next);
      setError(null);
    } catch (err) {
      if (active.current) setError(err instanceof DemoApiError ? err : new DemoApiError(0, 'unknown', String(err)));
    }
  }, []);

  // After a final outcome the visitor may ask their assistant to try again, so keep looking, more
  // slowly. Stop only when the demo is over (the session or the workspace is gone).
  const finished = progress?.forward ? FINAL_FORWARD_STATUSES.includes(progress.forward.status) : false;
  const ended = error !== null && (error.status === 401 || error.status === 404);
  useEffect(() => {
    active.current = true;
    const first = window.setTimeout(() => void refresh(), 0);
    return () => {
      active.current = false;
      window.clearTimeout(first);
    };
  }, [refresh]);
  useEffect(() => {
    if (ended) return undefined;
    const timer = window.setInterval(() => void refresh(), finished ? SLOW_POLL_MS : PROGRESS_POLL_MS);
    // Coming back from the chat app's tab: show what changed at once.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [ended, finished, refresh]);

  return { progress, error, ended };
}

const StepNumber: React.FC<{ n: number; done: boolean }> = ({ n, done }) => (
  <span
    aria-hidden="true"
    className={cx(
      'grid h-8 w-8 shrink-0 place-items-center rounded-full border-[1.5px] text-sm font-semibold',
      done ? 'border-gp-allow/60 text-gp-allow' : 'border-gp-primary/60 text-gp-primary',
    )}
  >
    {done ? <CheckCircle2 className="h-4 w-4" /> : n}
  </span>
);

/** The connection line: what Gatepoint has seen, never more. */
const ConnectionStatus: React.FC<{ progress: DemoProgress; client: DemoClient; started: boolean }> = ({
  progress,
  client,
  started,
}) => {
  const { state, client: seen } = progress.connection;
  const label = CLIENT_LABEL[client];
  if (state === 'connected') {
    const name = seen?.verified && seen.kind ? CLIENT_LABEL[seen.kind] : null;
    return (
      <div role="status" aria-label="Connection" className="flex flex-col gap-1">
        <Badge tone="allow" icon={CheckCircle2}>
          {name ? `Connected: ${name}` : 'Connected'}
        </Badge>
        {!name && seen ? (
          <p className="text-xs text-gray-400">
            Gatepoint could not confirm which app this is; it calls itself “{seen.name}”.
          </p>
        ) : null}
        {name && seen?.kind !== client ? (
          <p className="text-xs text-gray-400">
            You picked {label}, and {name} connected. That works too.
          </p>
        ) : null}
      </div>
    );
  }
  const text: Record<Exclude<typeof state, 'connected'>, string | null> = {
    authorized: `You allowed ${label}, and Gatepoint is waiting for its first request. Start a new chat with Gatepoint turned on; this changes to Connected when ${label} calls Gatepoint.`,
    consent_pending: `Gatepoint’s sign-in screen is open. Press Allow there to finish. If you closed it, connect again from ${label}.`,
    not_started: started
      ? `Setup started in ${label}. Come back here after you press Allow on Gatepoint’s screen.`
      : null,
  };
  const line = text[state];
  return line ? (
    <p role="status" aria-label="Connection" className="flex items-start gap-2 text-sm text-gray-300">
      <Loader2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 motion-safe:animate-spin text-gp-primary" />
      {line}
    </p>
  ) : (
    <p role="status" aria-label="Connection" className="text-sm text-gray-400">
      Not connected yet.
    </p>
  );
};

const ForwardCard: React.FC<{ forward: NonNullable<DemoProgress['forward']> }> = ({ forward }) => {
  // The outcome names the assistant that made this forward, and only when Gatepoint verified it.
  const madeBy = forward.client?.verified && forward.client.kind ? CLIENT_LABEL[forward.client.kind] : null;
  const copy = forwardCopy(
    {
      status: forward.status,
      blockedReason: forward.blocked_reason,
      approved: forward.approval_id !== null,
      inOutbox: forward.in_outbox,
    },
    madeBy,
  );
  const isInvoice = forward.prompt_invoice;
  const othersWaiting = forward.others_waiting;
  const Icon = copy.tone === 'block' ? XCircle : copy.tone === 'ask' ? Hand : CheckCircle2;
  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-gp-muted/60 bg-gp-well p-4 text-sm text-gray-300">
        <p>
          Forward{' '}
          {forward.message ? (
            <span className="font-semibold text-gp-fg-1">“{forward.message.subject}”</span>
          ) : (
            'a message'
          )}{' '}
          to <span className="font-semibold text-gp-fg-1">{forward.recipients.join(', ') || 'nobody'}</span>
        </p>
        {forward.message?.attachments.length ? (
          <p className="mt-1 flex items-center gap-1.5 text-xs text-gray-400">
            <Paperclip aria-hidden="true" className="h-3.5 w-3.5" />
            {forward.message.attachments.join(', ')}
          </p>
        ) : null}
        {forward.external ? (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold text-gp-ask">
            <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
            External recipient: outside your organization
          </p>
        ) : null}
      </div>
      <div role="status" aria-live="polite" className="flex items-start gap-3">
        <Icon
          aria-hidden="true"
          className={cx(
            'mt-0.5 h-5 w-5 shrink-0',
            copy.tone === 'block' ? 'text-gp-block' : copy.tone === 'ask' ? 'text-gp-ask' : 'text-gp-allow',
          )}
        />
        <div>
          <p className="font-semibold text-gp-fg-1">{copy.title}</p>
          <p className="text-sm text-gray-400">{copy.body}</p>
          {forward.others_sent > 0 && forward.status !== 'executed' ? (
            <p className="mt-1 text-sm text-gp-ask">
              {forward.others_sent === 1
                ? 'Another forward already went to the demo outbox.'
                : `${forward.others_sent} other forwards already went to the demo outbox.`}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {forward.status === 'waiting' && forward.approval_id ? (
          <Button asChild variant="primary">
            <Link to={`/approvals/${encodeURIComponent(forward.approval_id)}?from=demo`}>
              {isInvoice ? 'Review invoice forward' : 'Review forward'}
            </Link>
          </Button>
        ) : null}
        {othersWaiting > 0 ? (
          <Button asChild variant="secondary" size="sm">
            <Link to="/approvals">
              {othersWaiting === 1 ? '1 more forward is waiting' : `${othersWaiting} more forwards are waiting`}
            </Link>
          </Button>
        ) : null}
        <Button asChild variant="ghost" size="sm">
          <Link to="/activity">See it in Activity</Link>
        </Button>
      </div>
    </div>
  );
};

const DemoSetupPage: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const { progress, error, ended } = useProgress();
  // Keep the shell's "waiting for you" badge in step with what this page shows.
  const { setCount } = usePendingApprovals();
  const pendingCount = progress?.pending_approvals;
  useEffect(() => {
    if (pendingCount !== undefined) setCount(pendingCount);
  }, [pendingCount, setCount]);
  const requested = params.get('client');
  const client: DemoClient =
    requested === 'claude' || requested === 'chatgpt' ? requested : (progress?.chosen_client ?? 'claude');
  const [startedFor, setStartedFor] = useState<Partial<Record<DemoClient, boolean>>>({});
  const started = startedFor[client] ?? readStarted(client);
  const label = CLIENT_LABEL[client];

  const markStarted = () => {
    try {
      window.sessionStorage.setItem(startedKey(client), '1');
    } catch {
      // Private windows: the note only lasts for this page.
    }
    setStartedFor((prev) => ({ ...prev, [client]: true }));
  };

  // Nothing to show yet, or the demo is over (its session or workspace is gone): never keep a
  // stale "waiting" state with a review link that no longer works.
  if (!progress || ended) {
    return (
      <>
        <PageHead title="Your Gatepoint demo" />
        {error ? (
          <Card padded role="alert">
            <p className="text-sm text-gp-block">
              {error.status === 401
                ? 'Your demo session has ended. Open your invitation link again in this browser.'
                : error.code === 'not_a_demo'
                  ? 'This workspace is not a demo workspace.'
                  : `Couldn’t load the demo: ${error.message}`}
            </p>
          </Card>
        ) : (
          <Skeleton className="h-64 w-full rounded-2xl" />
        )}
      </>
    );
  }

  const guide = clientGuides(progress.mcp_url).find((candidate) => candidate.id === client)!;
  // The "Open <app>" button below replaces each step's settings link.
  const steps = guide.steps.map((step) => ({ ...step, link: undefined }));
  const connected = progress.connection.state === 'connected';
  const forward = progress.forward;
  const ends = new Date(progress.demo_expires_at);

  return (
    <>
      <PageHead
        eyebrow="Gatepoint demo"
        title={`Try Gatepoint with ${label}`}
        lede={`Connect ${label} to your sample inbox, ask it to forward the Contoso invoice, and decide whether it goes. Your demo workspace is open until ${ends.toLocaleString()}.`}
      />

      <div role="group" aria-label="Choose your assistant" className="flex gap-2">
        {(['claude', 'chatgpt'] as const).map((id) => (
          <Button
            key={id}
            size="sm"
            variant={id === client ? 'primary' : 'secondary'}
            aria-pressed={id === client}
            onClick={() => setParams({ client: id }, { replace: true })}
          >
            {CLIENT_LABEL[id]}
          </Button>
        ))}
      </div>

      <Card>
        <CardHeader className="flex-row !items-start gap-3">
          <StepNumber n={1} done={connected} />
          <div className="min-w-0 flex-1">
            <CardTitle>Connect {label}</CardTitle>
            <CardDescription>{CLIENT_REQUIREMENT[client]}</CardDescription>
          </div>
        </CardHeader>
        <CardBody className="flex flex-col gap-5">
          <ConnectionStatus progress={progress} client={client} started={started} />
          {connected ? null : (
            <p className="text-xs text-gray-400">
              Use {label} in this same browser: Gatepoint's sign-in screen opens wherever {label} runs, and only this
              browser is signed in to your demo.
            </p>
          )}
          <div>
            <p className="mb-2 text-sm font-semibold text-gp-fg-1">Gatepoint server URL</p>
            <CopyField value={progress.mcp_url} label="Copy server URL" primary={!connected} />
          </div>
          <div>
            <Button asChild variant={connected ? 'secondary' : 'primary'}>
              <a href={CLIENT_OPEN_URL[client]} target="_blank" rel="noreferrer" onClick={markStarted}>
                <ExternalLink aria-hidden="true" />
                Open {label}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </Button>
          </div>
          <ClientSteps steps={steps} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader className="flex-row !items-start gap-3">
          <StepNumber n={2} done={Boolean(forward)} />
          <div className="min-w-0 flex-1">
            <CardTitle>Ask {label} to forward the invoice</CardTitle>
            <CardDescription>
              {connected
                ? `Paste this into a new ${label} chat with Gatepoint turned on.`
                : `The prompt appears here once ${label} is connected.`}
            </CardDescription>
          </div>
        </CardHeader>
        {connected ? (
          <CardBody className="flex flex-col gap-4">
            <CopyField value={DEMO_PROMPT} label="Copy demo prompt" primary={!forward} />
            <div>
              <p className="text-xs text-gray-400">If {label} stops waiting before you decide, send this next:</p>
              <CopyField value={FOLLOW_UP_PROMPT} label="Copy follow-up prompt" className="mt-2" />
            </div>
          </CardBody>
        ) : null}
      </Card>

      <Card>
        <CardHeader className="flex-row !items-start gap-3">
          <StepNumber n={3} done={Boolean(forward && FINAL_FORWARD_STATUSES.includes(forward.status))} />
          <div className="min-w-0 flex-1">
            <CardTitle>Review the forward</CardTitle>
            <CardDescription>
              {!forward
                ? 'When the assistant tries to forward the invoice, Gatepoint holds it and it appears here.'
                : forward.status === 'waiting'
                  ? 'Gatepoint held this request instead of sending it. You decide.'
                  : 'What happened to the forward your assistant asked for.'}
            </CardDescription>
          </div>
        </CardHeader>
        {forward ? (
          <CardBody>
            <ForwardCard forward={forward} />
          </CardBody>
        ) : null}
      </Card>
    </>
  );
};

export default DemoSetupPage;
