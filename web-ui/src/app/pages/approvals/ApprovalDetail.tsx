// One approval, as the right side of the Approvals workbench shows it (or the whole page on a phone):
// the agent, the tool account, the recipient, what is being sent, the rule that held it, the expiry
// and what approving does, with Deny and Approve once next to that. Reloads every POLL_MS while it
// waits; an answer shows at once and is taken back, with a toast, if the gateway refuses it.
//
// The request on screen is the request a decision acts on: the parent keys this view by approval id,
// so moving to another approval starts from nothing (no previous request, no buttons), a slow answer
// for the approval you left is dropped, and the buttons work only while the request shown is the one
// the address names. After an approval it keeps checking until the call has run, and says which:
// approving is not running.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Check, Clock, ShieldCheck, X } from 'lucide-react';
import { Button, Skeleton, useToast } from '../../../ui';
import { GatewayError, decideApproval, fetchApproval } from '../../data/api';
import { EXECUTION_STATUS, approvalExecution } from '../../data/requests';
import type { ApprovalDecision, ApprovalDetail as Detail, ApprovalStatus } from '../../data/types';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import { Status } from '../../ui/kit';
import { button, cx, textLink } from '../../ui/styles';
import {
  NOT_A_REVIEWER,
  POLL_MS,
  decidedLine,
  decidedToast,
  failedToast,
  isExpired,
  timeAgo,
  timeLeft,
  useNow,
} from './approvalView';
import { execution, stillRunning } from './approvalExecution';

function useApproval(approvalId: string) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const active = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await fetchApproval(approvalId);
      if (!active.current) return;
      setDetail(next);
      setError(null);
    } catch (err) {
      if (active.current) setError(err instanceof Error ? err : new Error(String(err)));
    }
  }, [approvalId]);

  const loaded = detail !== null;
  // Waiting for an answer, or approved and not run yet.
  const waiting = detail !== null && (detail.approval.status === 'pending' || stillRunning(detail.approval));
  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    // Keep polling until it loads, while it waits for an answer, and until an approved call has run.
    if (loaded && !waiting) return undefined;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [loaded, waiting, refresh]);

  return { detail, error, refresh };
}

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? [value]
      : [];

const field = (record: unknown, key: string): unknown =>
  record && typeof record === 'object' && !Array.isArray(record) ? (record as Record<string, unknown>)[key] : undefined;

/** Recipients, subject and message from the call's arguments (the gateway leaves out email text). */
function contentOf(approval: Detail['approval']) {
  const args = approval.args;
  return {
    to: strings(field(args, 'to')),
    cc: [...strings(field(args, 'cc')), ...strings(field(args, 'bcc'))],
    subject: typeof field(args, 'subject') === 'string' ? (field(args, 'subject') as string) : null,
    messageId: typeof field(args, 'messageId') === 'string' ? (field(args, 'messageId') as string) : null,
    external:
      approval.flags.some((flag) => flag.code === 'external_recipient') ||
      field(approval.derived, 'external_recipients') === true,
  };
}

/** What approving lets happen, in the action's own terms. */
function consequenceOf(approval: Detail['approval'], to: string[]): string {
  const who = to.length ? to.join(', ') : 'the recipient';
  switch (approval.actionId) {
    case 'gmail.forward':
      return `Approving lets Gatepoint forward this message, with its attachments, to ${who} once, when the agent picks up your answer.`;
    case 'gmail.create_draft':
      return 'Approving creates a draft in the mailbox. It does not send an email.';
    default:
      return `Approving lets ${approval.actionTitle.toLowerCase()} run once, when the agent picks up your answer.`;
  }
}

const Countdown: React.FC<{ expiresAt: string | null }> = ({ expiresAt }) => {
  const now = useNow();
  const left = timeLeft(expiresAt, now);
  return (
    <span className="inline-flex items-center gap-1.5 text-sm/normal text-gp-fg-2">
      <Clock aria-hidden="true" className="h-4 w-4" />
      {left ? <span className="tabular-nums">Expires in {left}</span> : 'Expired'}
    </span>
  );
};

const STATUS_FOR: Record<ApprovalStatus, { label: string; tone: 'wait' | 'done' | 'block' | 'neutral' }> = {
  pending: { label: 'Awaiting approval', tone: 'wait' },
  approved: { label: 'Approved', tone: 'done' },
  denied: { label: 'Denied', tone: 'block' },
  expired: { label: 'Expired', tone: 'neutral' },
};

const Frame: React.FC<{ children: React.ReactNode; back?: React.ReactNode }> = ({ children, back }) => (
  <section aria-label="Selected request" className="flex min-w-0 flex-col">
    {back}
    {children}
  </section>
);

const ApprovalDetail: React.FC<{
  approvalId: string;
  /** The next request waiting, offered once this one is decided. */
  nextId?: string | null;
  /** The list view the back link returns to on a phone. */
  view?: string;
  /** Called once the gateway accepted or refused a decision, so the list can reload. */
  onDecided?: () => void;
}> = ({ approvalId, nextId, view, onDecided }) => {
  // Opened from the hosted demo's guide: the back link returns there.
  const fromDemo = useSearchParams()[0].get('from') === 'demo';
  const { detail, error, refresh } = useApproval(approvalId);
  const routeId = useParams().approvalId ?? '';
  const { toast } = useToast();
  const pending = usePendingApprovals();
  const now = useNow(POLL_MS);
  // The answer just given, shown until the gateway's copy says the same (or the gateway refuses it).
  const [answered, setAnswered] = useState<ApprovalStatus | null>(null);
  const [sending, setSending] = useState(false);

  // The request shown must be the one the address names before anything can be answered.
  const matchesRoute = detail !== null && detail.approval.id === approvalId && routeId === approvalId;

  const decide = async (decision: ApprovalDecision) => {
    if (!detail || !matchesRoute) return;
    setAnswered(decision === 'approve' ? 'approved' : 'denied');
    setSending(true);
    try {
      await decideApproval(detail.approval.toolCallId, decision);
      toast(decidedToast(decision, detail.approval));
      // The sidebar badge and the inbox count this approval until the gateway says otherwise.
      pending.refresh();
    } catch (err) {
      setAnswered(null);
      toast(failedToast(err));
    } finally {
      setSending(false);
    }
    onDecided?.();
    await refresh();
  };

  useEffect(() => {
    if (detail && detail.approval.status !== 'pending') setAnswered(null);
  }, [detail]);

  const listHref = view === 'history' ? '/approvals?view=history' : '/approvals';
  const back = (
    <Link
      to={fromDemo ? '/demo/setup' : listHref}
      className={cx(textLink, 'mb-4 inline-flex w-fit items-center gap-1.5 md:hidden', fromDemo && 'md:inline-flex')}
    >
      <ArrowLeft aria-hidden="true" className="h-4 w-4" />
      {fromDemo ? 'Back to the demo guide' : 'All approvals'}
    </Link>
  );

  if (!detail) {
    return (
      <Frame back={back}>
        {error ? (
          <div role="alert" className="flex flex-col items-start gap-4">
            <p className="text-[15px]/normal text-gp-block">
              {error instanceof GatewayError && error.status === 404
                ? 'This request does not exist, or it belongs to another workspace.'
                : `Could not load this request: ${error.message}`}
            </p>
            <Link to="/approvals" className={button('default', 'sm')}>
              Back to approvals
            </Link>
          </div>
        ) : (
          <div aria-busy="true" aria-label="Loading request" className="flex flex-col gap-4">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-8 w-3/4" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        )}
      </Frame>
    );
  }

  if (!matchesRoute) {
    return (
      <Frame back={back}>
        <div role="alert" className="flex flex-col items-start gap-4">
          <p className="text-[15px]/normal text-gp-block">
            The gateway answered with a different request than this one, so it does not match the address. Nothing can
            be approved or denied here; reload the page or go back to the inbox.
          </p>
          <Link to="/approvals" className={button('default', 'sm')}>
            Back to approvals
          </Link>
        </div>
      </Frame>
    );
  }

  const item = detail.approval;
  const status = answered ?? item.status;
  const expired = status === 'pending' && isExpired(item, now);
  const blocked = !detail.canDecide || expired || sending;
  const content = contentOf(item);
  const mailbox = item.mailbox ?? item.userEmail;
  const consequence = consequenceOf(item, content.to);
  const statusMeta = STATUS_FOR[status];

  return (
    <Frame back={back}>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-md border border-gp-block-tint/35 bg-gp-block-tint/10 px-4 py-3 text-sm/normal text-gray-100"
        >
          Couldn&apos;t refresh this request: {error.message.replace(/\.$/, '')}. What you see may be out of date; it
          tries again in a few seconds.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Status tone={statusMeta.tone}>{statusMeta.label}</Status>
        {status === 'pending' ? (
          <Countdown expiresAt={item.expiresAt} />
        ) : (
          <span className="text-sm/normal text-gp-fg-2">Decision recorded</span>
        )}
      </div>

      <h2 className="mt-3 break-words text-2xl/tight font-semibold text-white max-md:text-[22px]/tight">
        {item.summary}
      </h2>
      <p className="mt-2 text-[15px]/normal text-gp-fg-2">
        <b className="font-semibold text-white">{item.agentName}</b> asked to {item.actionTitle.toLowerCase()} in Gmail{' '}
        {timeAgo(item.createdAt, now)}
        {item.userEmail ? `, acting for ${item.userEmail}` : ''}.
      </p>

      <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-md border border-gp-line bg-gp-line max-sm:grid-cols-1">
        <div className="bg-gp-well px-4 py-3">
          <dt className="text-[13px]/normal text-gp-fg-2">Tool account</dt>
          <dd className="mt-1 break-words text-[15px]/snug font-semibold text-white">{mailbox ?? 'Unknown mailbox'}</dd>
        </div>
        <div className="bg-gp-well px-4 py-3">
          <dt className="flex items-center gap-1.5 text-[13px]/normal text-gp-fg-2">
            {content.external ? <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5 text-gp-block" /> : null}
            {content.external ? 'Recipient outside your organization' : 'Recipient'}
          </dt>
          <dd className="mt-1 break-words text-[15px]/snug font-semibold text-white">
            {content.to.length ? content.to.join(', ') : 'No recipient'}
            {content.cc.length ? (
              <span className="block text-[13px]/normal font-normal text-gp-fg-2">Copied: {content.cc.join(', ')}</span>
            ) : null}
          </dd>
        </div>
      </dl>

      {content.subject || content.messageId ? (
        <div className="mt-4 text-[15px]/normal">
          <h3 className="text-base/snug font-semibold text-white">{content.subject ? 'Draft' : 'Message'}</h3>
          <p className="mt-1 break-words text-gp-fg-2">
            {content.subject ? `Subject: ${content.subject}` : `Message ${content.messageId}, with its attachments`}
          </p>
        </div>
      ) : null}

      <div className="mt-5 border-l-[3px] border-gp-link pl-4">
        <p className="flex items-center gap-2 text-[15px]/snug font-semibold text-white">
          <ShieldCheck aria-hidden="true" className="h-4 w-4 text-gp-link" />
          {item.reason ?? 'A workspace rule asks for approval'}
        </p>
        <p className="mt-1 text-sm/normal text-gp-fg-2">
          {status === 'pending'
            ? 'This rule is holding the action until someone decides.'
            : 'This rule held the action for a decision.'}{' '}
          <Link to="/permissions" className={textLink}>
            Review rules
          </Link>
        </p>
      </div>

      <details className="group mt-5 rounded-md border border-gp-line">
        <summary className="flex min-h-[44px] cursor-pointer items-center px-4 text-sm/normal font-semibold text-gray-100">
          Request details
        </summary>
        <pre className="overflow-x-auto border-t border-gp-line px-4 py-3 font-mono text-[13px]/relaxed text-gray-200">
          {JSON.stringify(
            { action: item.actionId, args: item.args, derived: item.derived, args_hash: item.argsHash },
            null,
            2,
          )}
        </pre>
      </details>

      {status === 'pending' ? (
        <div className="sticky bottom-0 -mx-6 -mb-6 mt-6 border-t border-gp-line bg-[#161a26] px-6 py-4 max-md:-mx-4 max-md:-mb-4 max-md:px-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <p className="max-w-[46ch] flex-1 basis-60 text-sm/normal text-gray-200">{consequence}</p>
            <div className="flex gap-2 max-sm:w-full">
              <Button
                variant="danger"
                className="max-sm:flex-1"
                disabled={blocked}
                aria-label={`Deny: ${item.summary}`}
                onClick={() => void decide('deny')}
              >
                <X aria-hidden="true" />
                Deny
              </Button>
              <Button
                variant="approve"
                className="max-sm:flex-1"
                disabled={blocked}
                aria-label={`Approve once: ${item.summary}`}
                onClick={() => void decide('approve')}
              >
                <Check aria-hidden="true" />
                Approve once
              </Button>
            </div>
          </div>
          {!detail.canDecide ? <p className="mt-2 text-sm/normal text-gp-fg-2">{NOT_A_REVIEWER}</p> : null}
          {expired ? (
            <p className="mt-2 text-sm/normal text-gp-fg-2">This request expired, so it can&apos;t be approved.</p>
          ) : null}
        </div>
      ) : (
        <Outcome
          item={{ ...item, status }}
          line={answered ? null : decidedLine({ ...item, status }, now)}
          nextId={nextId ?? null}
        />
      )}
    </Frame>
  );
};

/** How it was decided, and for an approval whether the call has run since (approving is not running). */
const Outcome: React.FC<{ item: Detail['approval']; line: string | null; nextId: string | null }> = ({
  item,
  line,
  nextId,
}) => {
  const ran = execution(item);
  const state = EXECUTION_STATUS[approvalExecution(item)];
  const text =
    item.status === 'approved'
      ? `Approved. ${ran?.long ?? ''}`.trim()
      : item.status === 'denied'
        ? 'Denied. The agent was told no, and nothing was sent.'
        : 'Nobody answered in time, so this request did not run.';
  return (
    <div role="status" className="mt-6 rounded-md border border-gp-line bg-gp-well px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm/normal text-gp-fg-2">
          Execution: <Status tone={state.tone}>{state.label}</Status>
        </span>
        {nextId ? (
          <Link to={`/approvals/${encodeURIComponent(nextId)}`} className={button('default', 'sm')}>
            Review next request
          </Link>
        ) : null}
      </div>
      <p className="mt-2 text-[15px]/normal font-semibold text-white">{text}</p>
      {line ? <p className="mt-0.5 text-sm/normal text-gp-fg-2">{line}</p> : null}
    </div>
  );
};

export default ApprovalDetail;
