// One approval, phone first: it opens from the inbox, Home or a shared link. The gateway's one-line
// summary comes first, then the warnings and why it is waiting, two big buttons, and the raw
// request behind "Details". Reloads every POLL_MS while it waits; an answer shows at once and is
// taken back, with a toast, if the gateway refuses it. Each approval gets its own state (keyed by
// its id), so moving to another one never shows, or answers, the previous one.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Check, ChevronDown, CheckCircle2, Code, Hand, MessageCircle, X, XCircle } from 'lucide-react';
import { Button, Card, Skeleton, useToast } from '../../../ui';
import { cx } from '../../../ui/cx';
import { GatewayError, decideApproval, fetchApproval } from '../../data/api';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import type { ApprovalDecision, ApprovalDetail, ApprovalStatus } from '../../data/types';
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

function useApproval(approvalId: string) {
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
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
  const waiting = detail?.approval.status === 'pending';
  useEffect(() => {
    active.current = true;
    void refresh();
    return () => {
      active.current = false;
    };
  }, [refresh]);
  useEffect(() => {
    // Keep polling until it loads, and while it waits for an answer.
    if (loaded && !waiting) return undefined;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [loaded, waiting, refresh]);

  return { detail, error, refresh };
}

const ApprovalView: React.FC<{ approvalId: string }> = ({ approvalId }) => {
  // Opened from the hosted demo's guide: the back link returns there.
  const fromDemo = useSearchParams()[0].get('from') === 'demo';
  const { detail, error, refresh } = useApproval(approvalId);
  const { toast } = useToast();
  const pending = usePendingApprovals();
  const now = useNow(POLL_MS);
  // The answer just given, shown until the gateway's copy says the same (or the gateway refuses it).
  const [answered, setAnswered] = useState<ApprovalStatus | null>(null);
  const [sending, setSending] = useState(false);

  const decide = async (decision: ApprovalDecision) => {
    if (!detail) return;
    setAnswered(decision === 'approve' ? 'approved' : 'denied');
    setSending(true);
    try {
      await decideApproval(detail.approval.toolCallId, decision);
      toast(decidedToast(decision, detail.approval));
      // The sidebar badge and Home count this approval until the gateway says otherwise.
      pending.refresh();
    } catch (err) {
      setAnswered(null);
      toast(failedToast(err));
    } finally {
      setSending(false);
    }
    await refresh();
  };

  useEffect(() => {
    if (detail && detail.approval.status !== 'pending') setAnswered(null);
  }, [detail]);

  if (!detail) {
    return error ? (
      <Card padded role="alert">
        <p className="text-sm/normal text-gp-block">
          {error instanceof GatewayError && error.status === 404
            ? 'This request does not exist, or it belongs to another workspace.'
            : `Could not load this request: ${error.message}`}
        </p>
        <Button asChild className="mt-4" size="sm">
          <Link to="/approvals">Back to approvals</Link>
        </Button>
      </Card>
    ) : (
      <Card padded aria-busy="true" aria-label="Loading request">
        <Skeleton className="h-6 w-3/4" />
        <Skeleton className="mt-4 h-24 w-full" />
      </Card>
    );
  }

  const item = detail.approval;
  const status = answered ?? item.status;
  const expired = status === 'pending' && isExpired(item, now);
  const blocked = !detail.canDecide || expired || sending;

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
      <Link
        to={fromDemo ? '/demo/setup' : '/approvals'}
        className="inline-flex w-fit items-center gap-1.5 text-sm/normal text-gp-primary hover:text-gp-highlight"
      >
        <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        {fromDemo ? 'Back to the demo guide' : 'All approvals'}
      </Link>

      {error ? (
        <p role="alert" className="rounded-xl border border-gp-block-tint/30 bg-gp-block-tint/10 p-3 text-sm/normal">
          Couldn&apos;t refresh this request: {error.message.replace(/\.$/, '')}. What you see may be out of date; it
          tries again in a few seconds.
        </p>
      ) : null}

      <Card padded className="flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <Tile icon={MessageCircle} />
          <div className="min-w-0 flex-1 text-sm/normal">
            <b className="text-white">{item.agentName}</b>
            <p className="text-xs/normal text-gray-400">
              asked {timeAgo(item.createdAt, now)}
              {actingFor(item)}
              {item.mailbox && item.mailbox !== item.userEmail ? ` · mailbox ${item.mailbox}` : ''}
            </p>
          </div>
          {/* On a phone the countdown gets its own line, so the agent line keeps its width. */}
          <span className="max-[640px]:basis-full">
            {status === 'pending' ? <ExpiresIn expiresAt={item.expiresAt} /> : <StatusBadge status={status} />}
          </span>
        </div>

        <div>
          <p className="text-xs/normal font-medium uppercase tracking-[0.3em] text-gray-400">Wants to</p>
          <h1 className="mt-2 break-words text-2xl/tight font-bold text-white max-[640px]:text-xl/tight">
            {item.summary}
          </h1>
          <p className="mt-1 text-sm/normal text-gray-400">{item.actionTitle}</p>
        </div>

        {item.flags.length ? (
          <div className="flex flex-wrap gap-2">
            <Flags item={item} />
          </div>
        ) : null}

        {item.reason ? (
          <div className="flex gap-3 rounded-xl border border-gp-muted/60 bg-gp-background p-4 text-sm/normal">
            <Hand aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gp-ask-dot" />
            <div>
              <b className="text-white">Why you're being asked</b>
              <p className="mt-0.5 text-gray-400">{item.reason}</p>
            </div>
          </div>
        ) : null}

        <details className="group rounded-xl border border-gp-muted/60 bg-gp-background">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm/normal font-semibold text-gray-300 [&::-webkit-details-marker]:hidden">
            <Code aria-hidden="true" className="h-4 w-4" />
            Details
            <ChevronDown aria-hidden="true" className="ml-auto h-4 w-4 transition-transform group-open:rotate-180" />
          </summary>
          <pre className="overflow-x-auto border-t border-gp-muted/60 px-4 py-3 font-mono text-xs/relaxed text-gray-300">
            {JSON.stringify(
              { action: item.actionId, args: item.args, derived: item.derived, args_hash: item.argsHash },
              null,
              2,
            )}
          </pre>
        </details>
      </Card>

      {status === 'pending' ? (
        <div className="sticky bottom-4 flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-3">
            <Button
              variant="danger"
              size="lg"
              className="h-14 rounded-xl text-lg/normal"
              disabled={blocked}
              onClick={() => void decide('deny')}
            >
              <X aria-hidden="true" />
              Deny
            </Button>
            <Button
              variant="approve"
              size="lg"
              className="h-14 rounded-xl text-lg/normal"
              disabled={blocked}
              onClick={() => void decide('approve')}
            >
              <Check aria-hidden="true" />
              Approve
            </Button>
          </div>
          {!detail.canDecide ? <p className="text-center text-xs/normal text-gray-400">{NOT_A_REVIEWER}</p> : null}
          {expired ? (
            <p className="text-center text-xs/normal text-gray-400">This request expired, so it can't be approved.</p>
          ) : null}
        </div>
      ) : (
        <Outcome status={status} line={answered ? null : decidedLine({ ...item, status }, now)} />
      )}
    </div>
  );
};

const Outcome: React.FC<{ status: ApprovalStatus; line: string | null }> = ({ status, line }) => {
  const approved = status === 'approved';
  const Icon = approved ? CheckCircle2 : XCircle;
  const text =
    status === 'approved'
      ? 'Approved. The agent’s request runs now.'
      : status === 'denied'
        ? 'Denied. The agent was told no, and nothing was sent.'
        : 'Nobody answered in time, so this request did not run.';
  return (
    <div
      role="status"
      className={cx(
        'flex items-start gap-3 rounded-xl border p-4 text-sm/normal',
        approved ? 'border-gp-allow-tint/30 bg-gp-allow-tint/10' : 'border-gp-block-tint/30 bg-gp-block-tint/10',
      )}
    >
      <Icon
        aria-hidden="true"
        className={cx('h-5 w-5 shrink-0', approved ? 'text-gp-allow-dot' : 'text-gp-block-dot')}
      />
      <div>
        <b className="text-white">{text}</b>
        {line ? <p className="mt-0.5 text-gray-400">{line}</p> : null}
      </div>
    </div>
  );
};

/** /approvals/:approvalId */
const ApprovalPage: React.FC = () => {
  const { approvalId = '' } = useParams();
  return <ApprovalView key={approvalId} approvalId={approvalId} />;
};

export default ApprovalPage;
