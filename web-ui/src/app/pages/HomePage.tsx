import React from 'react';
import { Link } from 'react-router-dom';
import { Activity, BadgeCheck, Check, CheckCircle2, Inbox } from 'lucide-react';
import { fetchHome, SAMPLE_DATA } from '../data/api';
import type { HomeData, SetupStep } from '../data/types';
import { useResource } from '../data/useResource';
import PageHead from '../shell/PageHead';
import { useShell } from '../shell/useShell';
import { ICONS } from '../ui/icons';
import SampleDataTag from '../ui/SampleDataTag';
import { Dot, Meter, Pill, Tile } from '../ui/primitives';
import { button, card, cardHead, cardPad, cardTitle, cx, textLink, toneText } from '../ui/styles';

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

/** On narrow screens the step action moves under the text. */
const stepAction = 'max-[560px]:col-start-2 max-[560px]:justify-self-start';

const StepRow: React.FC<{ step: SetupStep; index: number }> = ({ step, index }) => {
  const done = step.status === 'done';
  const current = step.status === 'current';
  const action = step.action;
  const ActionIcon = action?.icon ? ICONS[action.icon] : null;

  return (
    <li
      className={cx(
        'grid grid-cols-[34px_minmax(0,1fr)_auto] items-center gap-3.5 rounded-[14px] px-3 py-3.5 max-[560px]:grid-cols-[30px_minmax(0,1fr)]',
        current && 'border border-gp-primary/25 bg-gp-primary/[0.07]',
      )}
    >
      <span
        className={cx(
          'grid h-[30px] w-[30px] place-items-center rounded-full border-[1.5px] text-[13px] font-semibold',
          done && 'border-gp-allow-tint/30 bg-gp-allow-tint/10 text-gp-allow',
          current && 'border-gp-primary text-gp-primary',
          !done && !current && 'border-white/15 text-gray-500',
        )}
      >
        {done ? <Check className="h-4 w-4" strokeWidth={2.5} aria-label="Done" /> : index + 1}
      </span>
      <div>
        <div className={cx('text-base font-semibold', done && 'text-gray-400')}>{step.title}</div>
        <div className="mt-0.5 text-sm/normal text-gray-500">{step.help}</div>
      </div>
      {done && step.doneNote && !action ? (
        <span className={cx(stepAction, 'inline-flex items-center gap-1.5 text-[12.5px] text-gray-500')}>
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          {step.doneNote}
        </span>
      ) : action ? (
        <Link to={action.to} className={cx(stepAction, button(action.variant, 'sm'))}>
          {ActionIcon && action.iconPosition !== 'end' ? <ActionIcon aria-hidden="true" /> : null}
          {action.label}
          {ActionIcon && action.iconPosition === 'end' ? <ActionIcon aria-hidden="true" /> : null}
        </Link>
      ) : null}
    </li>
  );
};

const SetupCard: React.FC<{ setup: HomeData['setup'] }> = ({ setup }) => {
  const doneCount = setup.steps.filter((s) => s.status === 'done').length;
  const total = setup.steps.length;
  const percent = total ? (doneCount / total) * 100 : 0;

  return (
    <section
      className={cx(card, 'relative overflow-hidden !border-gp-primary/[0.22] shadow-gp-glow')}
      aria-labelledby="setup-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-5 px-6 pb-2 pt-6">
        <div>
          <p className="mt-1.5 max-w-[52ch] text-xs/normal font-medium uppercase tracking-[0.3em] text-gray-400">
            Getting started
          </p>
          <h2 id="setup-title" className="mt-1.5 text-balance text-xl/normal font-semibold leading-tight text-white">
            {setup.title}
          </h2>
          <p className="mt-1.5 max-w-[52ch] text-gray-400">{setup.help}</p>
        </div>
        <div
          className="grid h-16 w-16 shrink-0 place-items-center rounded-full"
          style={{ background: `conic-gradient(#3a8cff ${percent}%, #1f1f1f 0)` }}
          role="img"
          aria-label={`${doneCount} of ${total} steps done`}
        >
          <span className="grid h-[52px] w-[52px] place-items-center rounded-full bg-[#0e0e0e] text-[13px] font-semibold tabular-nums">
            {doneCount}/{total}
          </span>
        </div>
      </div>
      <ol className="flex flex-col gap-1 px-3 pb-3.5 pt-3">
        {setup.steps.map((step, i) => (
          <StepRow key={step.id} step={step} index={i} />
        ))}
      </ol>
    </section>
  );
};

const SummaryCard: React.FC<{ data: HomeData['last24h'] }> = ({ data }) => {
  const stats = [
    { n: data.allowed, label: 'Allowed', decision: 'allow' as const },
    { n: data.asked, label: 'Asked you', decision: 'ask' as const },
    { n: data.blocked, label: 'Blocked', decision: 'block' as const },
  ];
  return (
    <section className={card} aria-labelledby="sum-title">
      <div className={cardHead}>
        <h2 id="sum-title" className={cardTitle}>
          Last 24 hours
        </h2>
        <Link to="/activity" className={textLink}>
          All activity
        </Link>
      </div>
      <div className={cx(cardPad, 'flex flex-col gap-3')}>
        <Meter
          allow={data.allowed}
          ask={data.asked}
          block={data.blocked}
          label={`${data.allowed} allowed, ${data.asked} asked, ${data.blocked} blocked`}
        />
        <p className="text-sm/normal text-gray-400">{data.note}</p>
      </div>
      <div className="grid grid-cols-3 border-t border-gp-muted/60 max-[560px]:grid-cols-1">
        {stats.map((s, i) => (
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
    </section>
  );
};

const RecentCard: React.FC<{ data: HomeData }> = ({ data }) => (
  <section className={card} aria-labelledby="recent-title">
    <div className={cardHead}>
      <h2 id="recent-title" className={cardTitle}>
        Recent
      </h2>
      <span className="text-xs/normal text-gray-500">{data.recentTool}</span>
    </div>
    <ul className="p-1.5">
      {data.recent.map((item) => (
        <li key={item.id}>
          <Link to="/activity" className={cx(rowBase, rowLink)}>
            <Tile icon={item.agentIcon} />
            <span className="min-w-0 flex-1 text-sm/normal">
              <b className="font-semibold">{item.agentName}</b> {item.text}
              <span
                className={cx(
                  'mt-[3px] block text-xs/normal',
                  item.metaTone ? toneText[item.metaTone] : 'text-gray-500',
                )}
              >
                {item.meta}
              </span>
            </span>
            <span className="whitespace-nowrap text-xs/normal text-gray-500">{item.when}</span>
          </Link>
        </li>
      ))}
    </ul>
  </section>
);

const WaitingCard: React.FC<{ data: HomeData }> = ({ data }) => (
  <section className={card} aria-labelledby="wait-title">
    <div className={cardHead}>
      <h2 id="wait-title" className={cardTitle}>
        Waiting for you
      </h2>
      <Pill decision="ask" className="tabular-nums">
        {data.waiting.length}
      </Pill>
    </div>
    <ul className="p-1.5">
      {data.waiting.map((item) => (
        <li key={item.id}>
          <Link
            to="/approvals"
            className={cx(
              rowBase,
              rowLink,
              'my-1 rounded-l-none border-l-2 border-gp-ask bg-[linear-gradient(90deg,rgba(244,184,74,0.06),transparent_60%)]',
            )}
          >
            <Tile icon={item.agentIcon} />
            <span className="min-w-0 flex-1 text-sm/normal">
              <b className="font-semibold">{item.title}</b> {item.rest}
              <span className="mt-[3px] block text-xs/normal text-gray-500">{item.meta}</span>
            </span>
            <span className="whitespace-nowrap text-xs/normal text-gray-500">{item.when}</span>
          </Link>
        </li>
      ))}
    </ul>
    <div className="px-3.5 pb-4 pt-1">
      <Link to="/approvals" className={cx(button(), 'w-full')}>
        Open approvals
      </Link>
    </div>
  </section>
);

const AgentsCard: React.FC<{ data: HomeData }> = ({ data }) => (
  <section className={card} aria-labelledby="agents-title">
    <div className={cardHead}>
      <h2 id="agents-title" className={cardTitle}>
        Your agents
      </h2>
      <Link to="/agents" className={textLink}>
        Manage
      </Link>
    </div>
    <div className="flex flex-col gap-0.5 p-1.5">
      {data.agents.map((agent) => (
        <Link key={agent.id} to="/permissions" className={cx(rowBase, rowLink)}>
          <Tile icon={agent.icon} />
          <span className="min-w-0 flex-1 text-sm/normal">
            <b className="font-semibold">{agent.name}</b>
            <span className="mt-[3px] block text-xs/normal text-gray-500">
              Active {agent.lastActive} · {agent.requestsToday} requests today
            </span>
          </span>
          {agent.on ? (
            <Pill decision="allow">
              <Dot decision="allow" />
              On
            </Pill>
          ) : (
            <Pill>
              <Dot />
              Off
            </Pill>
          )}
        </Link>
      ))}
    </div>
  </section>
);

const AuditCard: React.FC<{ audit: HomeData['audit'] }> = ({ audit }) => (
  <section className={cx(card, cardPad, 'flex items-start gap-3.5')}>
    <Tile icon={BadgeCheck} className="!bg-gp-highlight/[0.08] !text-gp-highlight" />
    <div className="text-sm/normal">
      <b>Audit log is intact</b>
      <p className="mt-0.5 text-gray-400">
        {audit.entries.toLocaleString('en-US')} entries, each linked to the one before. Last checked {audit.lastChecked}
        .
      </p>
    </div>
  </section>
);

const HomePage: React.FC = () => {
  const shell = useShell();
  const home = useResource(fetchHome);
  const { date, greeting } = today();

  if (home.status !== 'ready') {
    return home.status === 'error' ? <p className="text-sm/normal text-gp-block">{home.error.message}</p> : null;
  }
  const data = home.data;
  const pending = shell.pendingApprovals;

  return (
    <>
      <PageHead
        eyebrow={date}
        title={`${greeting}, ${shell.user.firstName}`}
        lede={`Your agents made ${data.requests24h} requests in the last 24 hours. ${pending} are waiting for your answer.`}
        actions={
          <>
            {SAMPLE_DATA.home ? <SampleDataTag /> : null}
            <Link to="/activity" className={button()}>
              <Activity aria-hidden="true" />
              View activity
            </Link>
            <Link to="/approvals" className={button('primary')}>
              <Inbox aria-hidden="true" />
              Review {pending} requests
            </Link>
          </>
        }
      />

      <div className="grid items-start gap-6 min-[1101px]:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <SetupCard setup={data.setup} />
          <SummaryCard data={data.last24h} />
          <RecentCard data={data} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <WaitingCard data={data} />
          <AgentsCard data={data} />
          <AuditCard audit={data.audit} />
        </div>
      </div>
    </>
  );
};

export default HomePage;
