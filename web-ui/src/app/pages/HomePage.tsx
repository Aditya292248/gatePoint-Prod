import React from 'react';
import { Link } from 'react-router-dom';
import { Activity, BadgeCheck, Bot, CheckCircle2, History, Inbox, ShieldAlert } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { consentApi } from '../../services/consentApi';
import { dashboardApi, type OnboardingState } from '../../services/dashboardApi';
import { EmptyState, Skeleton } from '../../ui';
import { fetchApprovals, fetchHomeStats } from '../data/api';
import { verifyAuditChain } from '../data/audit';
import type { AgentSummary, ApprovalsList, HomeStats } from '../data/types';
import { useReloadableResource } from '../data/useReloadableResource';
import { useResource, type Resource } from '../data/useResource';
import PageHead from '../shell/PageHead';
import { usePendingApprovals } from '../shell/pendingApprovals';
import { useShell } from '../shell/useShell';
import { Dot, Meter, Pill, Tile } from '../ui/primitives';
import { button, card, cardHead, cardPad, cardTitle, cx, textLink, toneText } from '../ui/styles';
import { checkedAgo } from './activity/timeline';
import { actingFor, timeAgo, useNow } from './approvals/approvalView';
import OnboardingChecklist from './home/OnboardingChecklist';
import { fetchRecentCalls } from './home/recentCalls';

const today = () => {
  const now = new Date();
  const weekday = now.toLocaleDateString('en-GB', { weekday: 'long' });
  const month = now.toLocaleDateString('en-GB', { month: 'long' });
  const hour = now.getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return { date: `${weekday}, ${now.getDate()} ${month}`, greeting };
};

const rowBase = 'flex items-start gap-3 rounded-xl px-3.5 py-3 text-white';
const rowLink = 'transition-colors hover:bg-none hover:bg-white/[0.03]';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// Module-level so useResource loads each once, not on every render.
const loadOnboarding = () => dashboardApi.getOnboarding();
const loadWaiting = () => fetchApprovals('pending', 5);
const loadChain = () => verifyAuditChain();

// ---------- What to do next, for cards with nothing to show ----------

interface NextStep {
  hint: string;
  action?: React.ReactNode;
}

/** The next thing a workspace with no activity should do, from how far its setup got. */
function nextStep(onboarding: Resource<OnboardingState>): NextStep {
  if (onboarding.status === 'ready') {
    const { gmail, client } = onboarding.data;
    if (!gmail.connected && gmail.can_connect) {
      return {
        hint: 'Connect Gmail to give your agents something to do.',
        action: (
          <a href={consentApi.googleConnectUrl('/home')} className={button('primary')}>
            Connect Gmail
          </a>
        ),
      };
    }
    if (gmail.connected && !client.connected) {
      return {
        hint: 'Connect ChatGPT or Claude so an agent can start working in your Gmail.',
        action: (
          <Link to="/connect" className={button('primary')}>
            Connect an AI app
          </Link>
        ),
      };
    }
  }
  return { hint: 'Requests from your agents will show up here as they happen.' };
}

const CardLoading: React.FC<{ label: string }> = ({ label }) => (
  <div aria-busy="true" aria-label={label} className={cx(cardPad, 'flex flex-col gap-3')}>
    <Skeleton className="h-4 w-2/3" />
    <Skeleton className="h-12 w-full" />
    <Skeleton className="h-12 w-full" />
  </div>
);

const CardError: React.FC<{ what: string; error: Error }> = ({ what, error }) => (
  <p role="alert" className={cx(cardPad, 'text-sm/normal text-gp-block')}>
    Couldn't load {what}: {error.message}
  </p>
);

// ---------- Last 24 hours ----------

const SummaryBody: React.FC<{ data: HomeStats['last24h']; next: NextStep }> = ({ data, next }) => {
  const total = data.allowed + data.asked + data.blocked;
  const items = [
    { n: data.allowed, label: 'Allowed', decision: 'allow' as const },
    { n: data.asked, label: 'Asked you', decision: 'ask' as const },
    { n: data.blocked, label: 'Blocked', decision: 'block' as const },
  ];
  return (
    <>
      <div className={cx(cardPad, 'flex flex-col gap-3')}>
        {total > 0 ? (
          <Meter
            allow={data.allowed}
            ask={data.asked}
            block={data.blocked}
            label={`${data.allowed} allowed, ${data.asked} asked, ${data.blocked} blocked`}
          />
        ) : (
          <EmptyState
            icon={History}
            title="No requests in the last 24 hours"
            description={next.hint}
            action={next.action}
          />
        )}
      </div>
      <div className="grid grid-cols-3 border-t border-gp-muted/60 max-[560px]:grid-cols-1">
        {items.map((s, i) => (
          <div
            key={s.label}
            className={cx(
              'flex flex-col gap-0.5 px-[22px] py-4',
              i > 0 && 'border-l border-gp-muted/60 max-[560px]:border-l-0 max-[560px]:border-t',
            )}
          >
            <b className="text-xl/normal font-semibold tabular-nums">{s.n}</b>
            <span className={cx('inline-flex items-center gap-1.5 text-[12.5px]', toneText[s.decision])}>
              <Dot />
              {s.label}
            </span>
          </div>
        ))}
      </div>
    </>
  );
};

const SummaryCard: React.FC<{ stats: Resource<HomeStats>; next: NextStep }> = ({ stats, next }) => (
  <section className={card} aria-labelledby="sum-title">
    <div className={cardHead}>
      <h2 id="sum-title" className={cardTitle}>
        Last 24 hours
      </h2>
      <Link to="/activity" className={textLink}>
        All activity
      </Link>
    </div>
    {stats.status === 'loading' ? <CardLoading label="Loading the last 24 hours" /> : null}
    {stats.status === 'error' ? <CardError what="the last 24 hours" error={stats.error} /> : null}
    {stats.status === 'ready' ? <SummaryBody data={stats.data.last24h} next={next} /> : null}
  </section>
);

// ---------- Recent ----------

const RecentCard: React.FC = () => {
  const recent = useResource(fetchRecentCalls);
  const now = useNow(30_000);
  return (
    <section className={card} aria-labelledby="recent-title">
      <div className={cardHead}>
        <h2 id="recent-title" className={cardTitle}>
          Recent
        </h2>
      </div>
      {recent.status === 'loading' ? <CardLoading label="Loading recent activity" /> : null}
      {recent.status === 'error' ? <CardError what="recent activity" error={recent.error} /> : null}
      {recent.status === 'ready' && recent.data.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={History}
            title="Nothing has happened yet"
            description="The requests your agents make are listed here as they happen."
          />
        </div>
      ) : null}
      {recent.status === 'ready' && recent.data.length > 0 ? (
        <ul className="p-1.5">
          {recent.data.map((call) => {
            const tone = call.outcome?.tone;
            return (
              <li key={call.key}>
                <Link to="/activity" className={cx(rowBase, rowLink)}>
                  <Tile icon={Activity} />
                  <span className="min-w-0 flex-1 text-sm/normal">
                    {call.title}
                    {call.outcome ? (
                      <span
                        className={cx(
                          'mt-[3px] block text-xs/normal',
                          tone === 'allow' || tone === 'ask' || tone === 'block' ? toneText[tone] : 'text-gray-500',
                        )}
                      >
                        {call.outcome.label}
                      </span>
                    ) : null}
                  </span>
                  <span className="whitespace-nowrap text-xs/normal text-gray-500">{timeAgo(call.startedAt, now)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
};

// ---------- Waiting for you ----------

const WaitingCard: React.FC<{ waiting: Resource<ApprovalsList> }> = ({ waiting }) => {
  const now = useNow(30_000);
  const count = waiting.status === 'ready' ? waiting.data.pendingCount : 0;
  return (
    <section className={card} aria-labelledby="wait-title">
      <div className={cardHead}>
        <h2 id="wait-title" className={cardTitle}>
          Waiting for you
        </h2>
        {waiting.status === 'ready' ? (
          <Pill decision={count > 0 ? 'ask' : undefined} className="tabular-nums">
            {count}
          </Pill>
        ) : null}
      </div>
      {waiting.status === 'loading' ? <CardLoading label="Loading approvals" /> : null}
      {waiting.status === 'error' ? <CardError what="your approvals" error={waiting.error} /> : null}
      {waiting.status === 'ready' && count === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={CheckCircle2}
            title="Nothing is waiting for you"
            description="When an agent needs your OK, the request appears here."
          />
        </div>
      ) : null}
      {waiting.status === 'ready' && count > 0 ? (
        <>
          <ul className="p-1.5">
            {waiting.data.approvals.map((item) => (
              <li key={item.id}>
                <Link
                  to={`/approvals/${encodeURIComponent(item.id)}`}
                  className={cx(
                    rowBase,
                    rowLink,
                    'my-1 rounded-l-none border-l-2 border-gp-ask bg-[linear-gradient(90deg,rgba(244,184,74,0.06),transparent_60%)]',
                  )}
                >
                  <Tile icon={Inbox} />
                  <span className="min-w-0 flex-1 text-sm/normal">
                    <b className="font-semibold">{item.summary}</b>
                    <span className="mt-[3px] block text-xs/normal text-gray-500">
                      {item.agentName}
                      {actingFor(item)}
                    </span>
                  </span>
                  <span className="whitespace-nowrap text-xs/normal text-gray-500">{timeAgo(item.createdAt, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="px-3.5 pb-4 pt-1">
            <Link to="/approvals" className={cx(button(), 'w-full')}>
              Open approvals
            </Link>
          </div>
        </>
      ) : null}
    </section>
  );
};

// ---------- Your agents ----------

const agentLine = (agent: AgentSummary, now: number) =>
  agent.lastActiveAt
    ? `Active ${timeAgo(agent.lastActiveAt, now)} · ${plural(agent.requests24h, 'request', 'requests')} in 24 hours`
    : 'No requests yet';

const AgentsCard: React.FC<{ stats: Resource<HomeStats> }> = ({ stats }) => {
  const now = useNow(30_000);
  return (
    <section className={card} aria-labelledby="agents-title">
      <div className={cardHead}>
        <h2 id="agents-title" className={cardTitle}>
          Your agents
        </h2>
        <Link to="/agents" className={textLink}>
          Manage
        </Link>
      </div>
      {stats.status === 'loading' ? <CardLoading label="Loading your agents" /> : null}
      {stats.status === 'error' ? <CardError what="your agents" error={stats.error} /> : null}
      {stats.status === 'ready' && stats.data.agents.length === 0 ? (
        <div className="p-4">
          <EmptyState
            icon={Bot}
            title="No agents yet"
            description="An agent shows up here once an AI app connects to your workspace."
            action={
              <Link to="/connect" className={button('primary')}>
                Connect an AI app
              </Link>
            }
          />
        </div>
      ) : null}
      {stats.status === 'ready' && stats.data.agents.length > 0 ? (
        <>
          <div className="flex flex-col gap-0.5 p-1.5">
            {stats.data.agents.map((agent) => (
              <Link key={agent.id} to="/permissions" className={cx(rowBase, rowLink)}>
                <Tile icon={Bot} />
                <span className="min-w-0 flex-1 text-sm/normal">
                  <b className="font-semibold">{agent.name}</b>
                  <span className="mt-[3px] block text-xs/normal text-gray-500">{agentLine(agent, now)}</span>
                </span>
              </Link>
            ))}
          </div>
          {stats.data.agentCount > stats.data.agents.length ? (
            <div className="px-6 pb-4 pt-1">
              <Link to="/agents" className={textLink}>
                See all {stats.data.agentCount} agents
              </Link>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
};

// ---------- Audit log ----------

const AuditCard: React.FC = () => {
  const chain = useResource(loadChain);
  const now = useNow(30_000);
  if (chain.status === 'loading') {
    return (
      <section className={cx(card, cardPad)} aria-busy="true" aria-label="Checking the audit log">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="mt-3 h-4 w-3/4" />
      </section>
    );
  }
  const broken = chain.status === 'ready' && !chain.data.ok;
  const failed = chain.status === 'error';
  const tileTone = broken
    ? '!bg-gp-block/10 !text-gp-block'
    : failed
      ? '!text-gray-400'
      : '!bg-gp-highlight/[0.08] !text-gp-highlight';
  return (
    <section className={cx(card, cardPad, 'flex items-start gap-3.5')}>
      <Tile icon={broken || failed ? ShieldAlert : BadgeCheck} className={tileTone} />
      <div className="text-sm/normal">
        {chain.status === 'ready' && chain.data.ok ? (
          <>
            <b>Audit log is intact</b>
            <p className="mt-0.5 text-gray-400">
              {plural(chain.data.checked, 'entry', 'entries')}, each linked to the one before. Last checked{' '}
              {checkedAgo(chain.data.verifiedAt, now)}.
            </p>
          </>
        ) : null}
        {chain.status === 'ready' && !chain.data.ok ? (
          <div role="alert">
            <b className="text-gp-block">Audit log check failed</b>
            <p className="mt-0.5 text-gray-400">
              The log does not match its hashes from entry {chain.data.firstBadSeq}.{' '}
              <Link to="/activity" className={textLink}>
                Open Activity
              </Link>
            </p>
          </div>
        ) : null}
        {chain.status === 'error' ? (
          <div role="alert">
            <b>Couldn't check the audit log</b>
            <p className="mt-0.5 text-gray-400">{chain.error.message}</p>
          </div>
        ) : null}
      </div>
    </section>
  );
};

// ---------- Page ----------

const HomePage: React.FC = () => {
  const shell = useShell();
  const { user } = useAuth();
  const { count: pending, setCount } = usePendingApprovals();
  const stats = useResource(fetchHomeStats);
  const [waiting, reloadWaiting] = useReloadableResource(loadWaiting);
  const onboarding = useResource(loadOnboarding);
  const { date, greeting } = today();
  const next = nextStep(onboarding);

  // One count everywhere: each answer for the Waiting card sets the shell's badge, and when the badge's
  // own poll sees a different number (a request arrived or was answered elsewhere) the card reloads.
  const waitingCount = waiting.status === 'ready' ? waiting.data.pendingCount : null;
  React.useEffect(() => {
    if (waiting.status === 'ready') setCount(waiting.data.pendingCount);
  }, [waiting, setCount]);
  React.useEffect(() => {
    if (pending !== null && waitingCount !== null && pending !== waitingCount) void reloadWaiting();
    // Only a change of the badge's count asks again; the card's own answer settles it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending]);

  const requests24h = stats.status === 'ready' ? Object.values(stats.data.last24h).reduce((a, b) => a + b, 0) : null;
  const lede =
    requests24h === null
      ? undefined
      : requests24h === 0
        ? 'Your agents have not made any requests in the last 24 hours.'
        : `Your agents made ${plural(requests24h, 'request', 'requests')} in the last 24 hours.${
            pending === null ? '' : ` ${pending} ${pending === 1 ? 'is' : 'are'} waiting for your answer.`
          }`;

  return (
    <>
      <PageHead
        eyebrow={date}
        title={shell.user.firstName ? `${greeting}, ${shell.user.firstName}` : greeting}
        lede={lede}
        actions={
          <>
            <Link to="/activity" className={button()}>
              <Activity aria-hidden="true" />
              View activity
            </Link>
            {pending ? (
              <Link to="/approvals" className={button('primary')}>
                <Inbox aria-hidden="true" />
                Review {plural(pending, 'request', 'requests')}
              </Link>
            ) : null}
          </>
        }
      />

      <div className="grid items-start gap-6 min-[1101px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <OnboardingChecklist scope={`${user?.tenantId ?? 'default'}.${user?.email ?? ''}`} />
          <SummaryCard stats={stats} next={next} />
          <RecentCard />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <WaitingCard waiting={waiting} />
          <AgentsCard stats={stats} />
          <AuditCard />
        </div>
      </div>
    </>
  );
};

export default HomePage;
