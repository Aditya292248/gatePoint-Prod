// Overview, the signed-in home: one headline and one next step, picked from what is set up (connect
// a tool, then add Gatepoint to an AI client, then whatever is waiting). Under it, the AI clients to
// add Gatepoint to, the tools with an account connected, and the server address to copy; approvals
// only while some wait, and a short list of recent requests. Counts, rules and the full logs live on
// their own pages (Activity, Permissions, Approvals), linked from here. Only tools with an account
// show: a tool nobody has set up or connected is in the Connections catalog, not here.
import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Cable, Check, MessageSquare, Plug } from 'lucide-react';
import { dashboardApi } from '../../../services/dashboardApi';
import { Skeleton } from '../../../ui';
import { fetchApprovals, fetchPermissions } from '../../data/api';
import { DECISION_STATUS, fetchRecentRequests, requestHref, type AgentRequest } from '../../data/requests';
import type { ApprovalsList, Tool } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import { useResource, type Resource } from '../../data/useResource';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import BrandMark from '../../ui/BrandMark';
import CopyField from '../../ui/CopyField';
import { Count, LoadError, Panel, Status } from '../../ui/kit';
import { button, cx, textLink } from '../../ui/styles';
import { timeAgo, useNow } from '../approvals/approvalView';
import { CONNECT_CHOICES } from '../connect/clients';
import { fetchConnections, type Connection } from '../connections/api';
import { connectorIcon, unlistedTool } from '../connections/connectors';

// Module-level so each loads once, not on every render.
const loadWaiting = () => fetchApprovals('pending', 3);
const loadRecent = () => fetchRecentRequests();
const loadOnboarding = () => dashboardApi.getOnboarding();
const loadTools = () => fetchPermissions().then((data) => data.tools);

const RECENT_SHOWN = 5;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A tool with the accounts connected to it, in the order the gateway lists tools. */
interface ConnectedTool {
  tool: Tool;
  connections: Connection[];
}

function connectedTools(connections: Connection[], tools: Tool[]): ConnectedTool[] {
  const ids = [...new Set(connections.flatMap((connection) => connection.connectorIds))];
  const order = (id: string) => {
    const index = tools.findIndex((tool) => tool.id === id);
    return index === -1 ? tools.length : index;
  };
  return ids
    .sort((a, b) => order(a) - order(b))
    .map((id) => ({
      tool: tools.find((tool) => tool.id === id) ?? unlistedTool(id),
      connections: connections.filter((connection) => connection.connectorIds.includes(id)),
    }));
}

// ---------- Headline ----------

type Stage = 'loading' | 'connect-tool' | 'add-client' | 'ready';

const HEADLINES: Record<Exclude<Stage, 'loading'>, { title: string; lede: string }> = {
  'connect-tool': {
    title: 'Put your AI agents behind Gatepoint',
    lede: 'Connect the tools your agents use, then add Gatepoint to Claude or ChatGPT. Every call follows your rules.',
  },
  'add-client': {
    title: 'Now add Gatepoint to your AI client',
    lede: 'Your tools are connected. Add the Gatepoint server to Claude, Claude Code or ChatGPT and sign in.',
  },
  ready: {
    title: 'Your agents work through Gatepoint',
    lede: 'Calls to your tools follow your rules, and the risky ones wait for you.',
  },
};

/** The two setup steps, ticked as they are done. Only shown until both are. */
const SetupSteps: React.FC<{ stage: 'connect-tool' | 'add-client' }> = ({ stage }) => {
  const steps = [
    { label: 'Connect a tool', done: stage === 'add-client' },
    { label: 'Add Gatepoint to your AI client', done: false },
  ];
  return (
    <ol aria-label="Setup" className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm/normal">
      {steps.map((step, index) => (
        <li
          key={step.label}
          aria-current={!step.done && (index === 0 || steps[index - 1].done) ? 'step' : undefined}
          className={cx('inline-flex items-center gap-2', step.done ? 'text-gp-fg-2' : 'text-white')}
        >
          <span
            aria-hidden="true"
            className={cx(
              'grid h-5 w-5 place-items-center rounded-full text-[12px] font-semibold',
              step.done ? 'bg-gp-allow-tint/20 text-gp-allow' : 'border border-gp-line-strong text-gp-fg-2',
            )}
          >
            {step.done ? <Check className="h-3 w-3" /> : index + 1}
          </span>
          {step.label}
          {step.done ? <span className="sr-only"> (done)</span> : null}
        </li>
      ))}
    </ol>
  );
};

const Headline: React.FC<{ stage: Stage; waiting: number }> = ({ stage, waiting }) => {
  if (stage === 'loading') {
    return (
      <div aria-busy="true" aria-label="Loading" className="flex flex-col items-center gap-4 py-4">
        <Skeleton className="h-9 w-[28rem] max-w-full" />
        <Skeleton className="h-5 w-[34rem] max-w-full" />
        <Skeleton className="h-10 w-40" />
      </div>
    );
  }
  const { title, lede } = HEADLINES[stage];
  const action =
    stage === 'connect-tool'
      ? { to: '/connections', label: 'Connect a tool', icon: Plug }
      : stage === 'add-client'
        ? { to: '/connect', label: 'Connect an agent', icon: Cable }
        : waiting
          ? { to: '/approvals', label: `Review ${plural(waiting, 'request', 'requests')}`, icon: ArrowRight }
          : { to: '/connect', label: 'Connect an agent', icon: Cable };
  return (
    <header className="flex flex-col items-center gap-4 py-4 text-center max-md:py-2">
      <h1 className="max-w-3xl text-[34px]/[1.15] font-semibold tracking-[-0.02em] text-white max-md:text-[28px]/tight">
        {title}
      </h1>
      <p className="max-w-[58ch] text-[15px]/normal text-gp-fg-2">{lede}</p>
      <Link to={action.to} className={cx(button('primary'), 'mt-1')}>
        {React.createElement(action.icon, { 'aria-hidden': true })}
        {action.label}
      </Link>
      {stage !== 'ready' ? (
        <div className="mt-2">
          <SetupSteps stage={stage} />
        </div>
      ) : null}
    </header>
  );
};

// ---------- Cards ----------

const rowLink =
  'flex items-center gap-3 border-t border-gp-line px-5 py-3 transition-colors first:border-t-0 hover:bg-white/[0.025] focus-visible:bg-white/[0.025] max-md:px-4';

/** The AI clients to add Gatepoint to, each opening its steps on Connect an agent. */
const ClientsCard: React.FC = () => (
  <Panel title="Add Gatepoint to your AI client" headingId="overview-clients">
    <ul>
      {CONNECT_CHOICES.map((client) => (
        <li key={client.id}>
          <Link to={`/connect?client=${client.id}`} className={rowLink}>
            <BrandMark id={client.id} fallback={MessageSquare} size="sm" />
            <span className="min-w-0 flex-1 text-[15px]/snug font-medium text-white">{client.name}</span>
            <span className="inline-flex items-center gap-1 text-sm/normal text-gp-fg-2">
              Set up
              <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
            </span>
          </Link>
        </li>
      ))}
      <li>
        <Link to="/connect?client=custom" className={rowLink}>
          <BrandMark id="custom" fallback={Cable} size="sm" />
          <span className="min-w-0 flex-1 text-[15px]/snug font-medium text-white">Another MCP client</span>
          <span className="inline-flex items-center gap-1 text-sm/normal text-gp-fg-2">
            Set up
            <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
          </span>
        </Link>
      </li>
    </ul>
  </Panel>
);

const CardLoading = () => (
  <div aria-busy="true" className="flex flex-col gap-3 p-5">
    <Skeleton className="h-8 w-2/3" />
    <Skeleton className="h-8 w-1/2" />
  </div>
);

/** The tools with an account connected; nothing for the tools nobody has connected. */
const ToolsCard: React.FC<{ connections: Resource<Connection[]>; tools: Resource<Tool[]>; onRetry: () => void }> = ({
  connections,
  tools,
  onRetry,
}) => {
  const list =
    connections.status === 'ready' ? connectedTools(connections.data, tools.status === 'ready' ? tools.data : []) : [];
  return (
    <Panel
      title="Your tools"
      headingId="overview-tools"
      actions={
        <Link to="/connections" className={textLink}>
          Browse tools
        </Link>
      }
    >
      {connections.status === 'loading' ? <CardLoading /> : null}
      {connections.status === 'error' ? (
        <LoadError what="your tools" error={connections.error} onRetry={onRetry} />
      ) : null}
      {connections.status === 'ready' && list.length === 0 ? (
        // The headline already offers Connect a tool; this only says why the list is empty.
        <p className="px-5 py-5 text-sm/normal text-gp-fg-2 max-md:px-4">
          No tools connected yet. Connect one so your agents can use it, within your rules.
        </p>
      ) : null}
      {list.length ? (
        <ul aria-label="Connected tools">
          {list.map(({ tool, connections: accounts }) => {
            const broken = accounts.some((account) => account.status === 'ERROR');
            return (
              <li key={tool.id}>
                <Link to={`/connections/${encodeURIComponent(tool.id)}`} className={rowLink}>
                  <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px]/snug font-medium text-white">{tool.name}</span>
                    <span className="block truncate text-[13px]/normal text-gp-fg-2">
                      {accounts.length === 1
                        ? accounts[0].accountEmail
                        : plural(accounts.length, 'account', 'accounts')}
                    </span>
                  </span>
                  <Status tone={broken ? 'block' : 'done'} className="!text-[13px]">
                    {broken ? 'Needs attention' : 'Connected'}
                  </Status>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
};

/** The /mcp address, to paste into any MCP client. */
const ServerCard: React.FC<{ mcpUrl: string | null; failed: boolean }> = ({ mcpUrl, failed }) => (
  <Panel title="Gatepoint server" headingId="overview-server">
    <div className="flex flex-col gap-2 p-5 max-md:p-4">
      {mcpUrl ? (
        <CopyField value={mcpUrl} label="Copy the server address" />
      ) : failed ? (
        <p className="text-sm/normal text-gp-block">Couldn&apos;t load the server address.</p>
      ) : (
        <Skeleton className="h-11 w-full" />
      )}
      <p className="text-[13px]/normal text-gp-fg-2">
        Paste it into any MCP client.{' '}
        <Link to="/connect" className={textLink}>
          Steps for each client
        </Link>
      </p>
    </div>
  </Panel>
);

/** Requests waiting for a decision: only rendered while some wait. */
const ApprovalsCard: React.FC<{ list: ApprovalsList }> = ({ list }) => {
  const now = useNow(30_000);
  return (
    <Panel
      title={
        <span className="inline-flex items-center gap-2">
          Waiting for you
          <Count n={list.pendingCount} tone="wait" label={`${list.pendingCount} waiting`} />
        </span>
      }
      headingId="overview-approvals"
      className="border-gp-ask-tint/30"
      actions={
        <Link to="/approvals" className={textLink}>
          Open approvals
        </Link>
      }
    >
      <ul aria-label="Requests waiting for approval">
        {list.approvals.map((item) => (
          <li key={item.id}>
            <Link
              to={requestHref({ id: item.toolCallId, approvalId: item.id })}
              className={rowLink}
              aria-label={`Review: ${item.summary}`}
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 block break-words text-sm/snug font-medium text-white">
                  {item.summary}
                </span>
                <span className="block text-[13px]/normal text-gp-fg-2">
                  {item.agentName ?? 'Unknown agent'} · {timeAgo(item.createdAt, now)}
                </span>
              </span>
              <span className="text-sm/normal font-medium text-gp-ask">Review</span>
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
};

/** The last few requests, each opening its record; the full log is Activity. */
const RecentCard: React.FC<{ recent: Resource<AgentRequest[]>; onRetry: () => void }> = ({ recent, onRetry }) => {
  const now = useNow(30_000);
  return (
    <Panel
      title="Recent activity"
      headingId="overview-recent"
      actions={
        <Link to="/activity" className={textLink}>
          Open activity
        </Link>
      }
    >
      {recent.status === 'loading' ? <CardLoading /> : null}
      {recent.status === 'error' ? <LoadError what="recent requests" error={recent.error} onRetry={onRetry} /> : null}
      {recent.status === 'ready' && recent.data.length === 0 ? (
        <p className="px-5 py-5 text-sm/normal text-gp-fg-2 max-md:px-4">
          No requests yet. They show here as soon as an agent uses a tool.
        </p>
      ) : null}
      {recent.status === 'ready' && recent.data.length ? (
        <ul aria-label="Recent requests">
          {recent.data.slice(0, RECENT_SHOWN).map((request) => {
            const decision = DECISION_STATUS[request.decision];
            return (
              <li key={request.id}>
                <Link to={requestHref(request)} className={rowLink}>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-1 block break-words text-sm/snug font-medium text-white">
                      {request.title}
                    </span>
                    <span className="block text-[13px]/normal text-gp-fg-2">
                      {request.agentName ?? 'Unknown agent'} · {timeAgo(request.at, now)}
                    </span>
                  </span>
                  <Status tone={decision.tone} className="!text-[13px]">
                    {decision.label}
                  </Status>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Panel>
  );
};

// ---------- Page ----------

const OverviewPage: React.FC = () => {
  const { count: badge, setCount } = usePendingApprovals();
  const onboarding = useResource(loadOnboarding);
  const tools = useResource(loadTools);
  const [connections, reloadConnections] = useReloadableResource(fetchConnections);
  const [waiting, reloadWaiting] = useReloadableResource(loadWaiting);
  const [recent, reloadRecent] = useReloadableResource(loadRecent);

  // One count everywhere: this page's answer sets the shell's badge, and when the badge's own poll
  // sees a different number (a request arrived or was answered elsewhere) both lists reload.
  const waitingCount = waiting.status === 'ready' ? waiting.data.pendingCount : null;
  useEffect(() => {
    if (waiting.status === 'ready') setCount(waiting.data.pendingCount);
  }, [waiting, setCount]);
  useEffect(() => {
    if (badge !== null && waitingCount !== null && badge !== waitingCount) {
      void reloadWaiting();
      void reloadRecent();
    }
    // Only a change of the badge's count asks again; this page's own answer settles it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [badge]);

  // Connected tools first, then an AI client. A failed load doesn't hold the page on a skeleton:
  // the cards say what failed, and the headline assumes the step is still to do.
  const hasTool =
    connections.status === 'ready' ? connections.data.length > 0 : connections.status === 'error' ? true : null;
  const hasClient =
    onboarding.status === 'ready' ? onboarding.data.client.connected : onboarding.status === 'error' ? true : null;
  const stage: Stage =
    hasTool === null || (hasTool && hasClient === null)
      ? 'loading'
      : !hasTool
        ? 'connect-tool'
        : !hasClient
          ? 'add-client'
          : 'ready';

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-8 max-md:gap-6">
      <Headline stage={stage} waiting={waitingCount ?? 0} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          {/* Until an AI client is added, adding one is the next step, so it comes first. */}
          {stage === 'add-client' ? <ClientsCard /> : null}
          <ToolsCard connections={connections} tools={tools} onRetry={() => void reloadConnections()} />
          {stage !== 'add-client' ? <ClientsCard /> : null}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          {waiting.status === 'ready' && waiting.data.pendingCount > 0 ? <ApprovalsCard list={waiting.data} /> : null}
          <ServerCard
            mcpUrl={onboarding.status === 'ready' ? onboarding.data.mcp_url : null}
            failed={onboarding.status === 'error'}
          />
          <RecentCard
            recent={recent}
            onRetry={() => {
              void reloadRecent();
              void reloadWaiting();
            }}
          />
        </div>
      </div>
    </div>
  );
};

export default OverviewPage;
