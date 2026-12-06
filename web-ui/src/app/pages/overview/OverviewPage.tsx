// Overview: a compact daily summary, a notice when approvals wait, the workspace's requests in two
// views (Recent requests from the decision log, Needs approval from the approvals inbox) with an
// agent filter, and the connected agents, tool accounts and workspace defaults to the side. Every
// row opens the full request: its approval, or its record in Activity. Setup steps live in the
// setup flows (Add agent, Connections); this page only says what is left and links there.
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bot, Inbox, Plug, Plus } from 'lucide-react';
import { dashboardApi } from '../../../services/dashboardApi';
import { EmptyState, Skeleton } from '../../../ui';
import { actionLabel } from '../../data/actionLabels';
import { fetchApprovals, fetchHomeStats, fetchPermissions } from '../../data/api';
import { fetchAgentOptions } from '../../data/audit';
import {
  DECISION_STATUS,
  EXECUTION_STATUS,
  approvalExecution,
  fetchRecentRequests,
  requestHref,
  type AgentRequest,
} from '../../data/requests';
import { ALL_AGENTS, type ApprovalsList, type HomeStats, type PermissionsData } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import { useResource, type Resource } from '../../data/useResource';
import PageHead from '../../shell/PageHead';
import { usePendingApprovals } from '../../shell/pendingApprovals';
import { DECISION_META } from '../../ui/decisions';
import { LoadError, Notice, Select, Status, Tabs } from '../../ui/kit';
import { button, card, cellSub, cellTitle, cx, rowHover, table, tableScroll, td, textLink, th } from '../../ui/styles';
import { fetchConnections, type Connection } from '../connections/api';
import { connectorIcon, unlistedTool } from '../connections/connectors';
import { timeAgo, useNow } from '../approvals/approvalView';
import { resolveCell } from '../permissions/rules';

// Module-level so each loads once, not on every render.
const loadWaiting = () => fetchApprovals('pending', 50);
const loadRecent = () => fetchRecentRequests();
const loadOnboarding = () => dashboardApi.getOnboarding();
const loadAgents = () => fetchAgentOptions();

const ROWS_SHOWN = 8;

type View = 'recent' | 'pending';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A pending approval as a request row. */
function waitingRequests(list: ApprovalsList): AgentRequest[] {
  return list.approvals.map((item) => ({
    id: item.toolCallId,
    title: item.summary,
    agentName: item.agentName,
    agentId: item.agentId,
    at: item.createdAt,
    decision: 'ask',
    execution: approvalExecution(item),
    approvalId: item.id,
    entries: [],
  }));
}

// ---------- Summary ----------

const Summary: React.FC<{ stats: Resource<HomeStats>; waiting: number | null }> = ({ stats, waiting }) => {
  if (stats.status === 'loading') return <Skeleton className="h-5 w-80" />;
  if (stats.status === 'error') {
    return (
      <p className="text-sm/normal text-gp-block">Couldn&apos;t load today&apos;s summary: {stats.error.message}</p>
    );
  }
  const { allowed, asked, blocked } = stats.data.last24h;
  const items = [
    { n: allowed + asked + blocked, label: 'requests' },
    { n: waiting ?? 0, label: 'awaiting approval' },
    { n: blocked, label: 'blocked' },
  ];
  return (
    <p
      aria-label="Last 24 hours"
      className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[15px]/normal text-gp-fg-2"
    >
      <span className="font-semibold text-white">Last 24 hours</span>
      {items.map((item) => (
        <span key={item.label}>
          <b className="font-semibold tabular-nums text-white">{item.n.toLocaleString('en-US')}</b> {item.label}
        </span>
      ))}
    </p>
  );
};

// ---------- Requests ----------

const RequestRow: React.FC<{ request: AgentRequest; now: number }> = ({ request, now }) => {
  const navigate = useNavigate();
  const href = requestHref(request);
  const decision = DECISION_STATUS[request.decision];
  const execution = EXECUTION_STATUS[request.execution];
  const pending = request.execution === 'awaiting_approval';
  return (
    // The row is a big click target for the mouse; the button at its end is the accessible control.
    <tr className={cx(rowHover, 'cursor-pointer')} onClick={() => navigate(href)}>
      <td className={cx(td, 'md:min-w-[220px]')}>
        <span className={cx(cellTitle, 'line-clamp-2 break-words')}>{request.title}</span>
        <span className={cellSub}>
          {request.agentName ?? 'Unknown agent'}
          <span className="max-md:hidden xl:hidden"> · {timeAgo(request.at, now)}</span>
        </span>
        {/* On a phone the other columns fold into the request cell. */}
        <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 md:hidden">
          <Status tone={decision.tone}>{decision.label}</Status>
          <Status tone={execution.tone}>{execution.label}</Status>
          <span className="text-[13px] text-gp-fg-2">{timeAgo(request.at, now)}</span>
        </span>
      </td>
      <td className={cx(td, 'max-md:hidden')}>
        <Status tone={decision.tone}>{decision.label}</Status>
      </td>
      <td className={cx(td, 'max-md:hidden')}>
        <Status tone={execution.tone}>{execution.label}</Status>
      </td>
      <td className={cx(td, 'whitespace-nowrap text-gp-fg-2 max-xl:hidden')}>
        <time dateTime={request.at} title={new Date(request.at).toLocaleString()}>
          {timeAgo(request.at, now)}
        </time>
      </td>
      <td className={cx(td, 'text-right max-md:align-top')}>
        <Link
          to={href}
          onClick={(event) => event.stopPropagation()}
          className={button('default', 'sm')}
          aria-label={`${pending ? 'Review' : 'Inspect'}: ${request.title}`}
        >
          {pending ? 'Review' : 'Inspect'}
        </Link>
      </td>
    </tr>
  );
};

const RequestsPanel: React.FC<{
  recent: Resource<AgentRequest[]>;
  waiting: Resource<ApprovalsList>;
  agents: Array<{ id: string; name: string }>;
  hasAgents: boolean;
  onRetry: () => void;
}> = ({ recent, waiting, agents, hasAgents, onRetry }) => {
  const [view, setView] = useState<View>('recent');
  const [agentId, setAgentId] = useState('');
  const now = useNow(30_000);
  const source = view === 'recent' ? recent : waiting;
  const rows = useMemo(() => {
    const all =
      view === 'recent'
        ? recent.status === 'ready'
          ? recent.data
          : []
        : waiting.status === 'ready'
          ? waitingRequests(waiting.data)
          : [];
    return agentId ? all.filter((request) => request.agentId === agentId) : all;
  }, [view, recent, waiting, agentId]);
  const waitingCount = waiting.status === 'ready' ? waiting.data.pendingCount : undefined;
  const agentName = agents.find((agent) => agent.id === agentId)?.name;

  return (
    <section aria-label="Requests" className={cx(card, 'min-w-0 overflow-hidden')}>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-gp-line px-5 pt-2 max-md:px-4">
        <Tabs<View>
          label="Request views"
          panelId="overview-requests"
          value={view}
          onChange={setView}
          items={[
            { id: 'recent', label: 'Recent requests' },
            {
              id: 'pending',
              label: 'Needs approval',
              count: waitingCount,
              countTone: waitingCount ? 'wait' : 'neutral',
            },
          ]}
        />
        <Select
          aria-label="Filter requests by agent"
          wrapperClassName="mb-2 w-48 max-md:w-full"
          className="!h-9"
          value={agentId}
          onChange={(event) => setAgentId(event.target.value)}
        >
          <option value="">All agents</option>
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </Select>
      </div>

      <div id="overview-requests" role="tabpanel" aria-label={view === 'recent' ? 'Recent requests' : 'Needs approval'}>
        {source.status === 'loading' ? (
          <div aria-busy="true" aria-label="Loading requests" className="flex flex-col gap-3 p-5">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : null}
        {source.status === 'error' ? <LoadError what="requests" error={source.error} onRetry={onRetry} /> : null}
        {source.status === 'ready' && rows.length === 0 ? (
          agentId ? (
            <EmptyState
              title="No requests match this view"
              description={`${agentName ?? 'This agent'} has no ${view === 'recent' ? 'recent requests' : 'requests waiting for approval'}. Choose another agent${view === 'pending' ? ' or open Recent requests' : ''}.`}
              action={
                <button type="button" className={button('default', 'sm')} onClick={() => setAgentId('')}>
                  Show all agents
                </button>
              }
            />
          ) : view === 'pending' ? (
            <EmptyState
              icon={Inbox}
              title="Nothing needs approval"
              description="When a rule asks for approval, the request waits here until someone decides."
            />
          ) : (
            <EmptyState
              title="No requests yet"
              description="Requests appear here as soon as a connected agent uses a tool."
              action={
                hasAgents ? null : (
                  <Link to="/connect" className={button('primary', 'sm')}>
                    Add agent
                  </Link>
                )
              }
            />
          )
        ) : null}
        {rows.length > 0 ? (
          <div className={tableScroll}>
            <table className={table}>
              <caption className="sr-only">
                {view === 'recent' ? 'Recent requests' : 'Requests that need approval'}
                {agentName ? ` from ${agentName}` : ''}
              </caption>
              <thead>
                <tr>
                  <th scope="col" className={th}>
                    Request
                  </th>
                  <th scope="col" className={cx(th, 'max-md:hidden')}>
                    Policy decision
                  </th>
                  <th scope="col" className={cx(th, 'max-md:hidden')}>
                    Execution
                  </th>
                  <th scope="col" className={cx(th, 'max-xl:hidden')}>
                    Requested
                  </th>
                  <th scope="col" className={th}>
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, ROWS_SHOWN).map((request) => (
                  <RequestRow key={request.id} request={request} now={now} />
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      <div className="border-t border-gp-line px-5 py-3 max-md:px-4">
        <Link to={view === 'pending' ? '/approvals' : '/activity'} className={textLink}>
          {view === 'pending' ? 'Open approvals' : 'Open activity log'}
        </Link>
      </div>
    </section>
  );
};

// ---------- Side: agents, tool accounts, defaults ----------

const SideSection: React.FC<{ title: string; to: string; linkLabel: string; children: React.ReactNode }> = ({
  title,
  to,
  linkLabel,
  children,
}) => (
  <section aria-label={title} className="border-b border-gp-line pb-5 last:border-b-0">
    <div className="mb-2 flex items-center justify-between gap-3">
      <h2 className="text-base/snug font-semibold text-white">{title}</h2>
      <Link to={to} className={textLink} aria-label={`${linkLabel}: ${title.toLowerCase()}`}>
        {linkLabel}
      </Link>
    </div>
    {children}
  </section>
);

const SideLoading = () => (
  <div aria-busy="true" className="flex flex-col gap-2 py-2">
    <Skeleton className="h-4 w-2/3" />
    <Skeleton className="h-4 w-1/2" />
  </div>
);

const AgentsSection: React.FC<{ stats: Resource<HomeStats> }> = ({ stats }) => {
  const now = useNow(30_000);
  return (
    <SideSection title="Connected agents" to="/agents" linkLabel="Manage">
      {stats.status === 'loading' ? <SideLoading /> : null}
      {stats.status === 'error' ? <p className="text-sm/normal text-gp-block">Couldn&apos;t load agents.</p> : null}
      {stats.status === 'ready' && stats.data.agents.length === 0 ? (
        <p className="text-sm/normal text-gp-fg-2">
          No agents yet.{' '}
          <Link to="/connect" className={textLink}>
            Add agent
          </Link>
        </p>
      ) : null}
      {stats.status === 'ready' && stats.data.agents.length > 0 ? (
        <ul className="flex flex-col">
          {stats.data.agents.map((agent) => (
            <li key={agent.id} className="flex items-start gap-3 py-2.5">
              <span
                aria-hidden="true"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-gp-primary/20 text-gp-link"
              >
                <Bot className="h-4 w-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px]/snug font-semibold text-white">{agent.name}</span>
                <span className="block text-[13px]/normal text-gp-fg-2">
                  {agent.lastActiveAt
                    ? `Last request ${timeAgo(agent.lastActiveAt, now)} · ${plural(agent.requests24h, 'request', 'requests')} today`
                    : 'No requests yet'}
                </span>
              </span>
            </li>
          ))}
          {stats.data.agentCount > stats.data.agents.length ? (
            <li className="pt-1">
              <Link to="/agents" className={textLink}>
                See all {stats.data.agentCount} agents
              </Link>
            </li>
          ) : null}
        </ul>
      ) : null}
    </SideSection>
  );
};

const ToolAccountsSection: React.FC<{
  connections: Resource<Connection[]>;
  rules: Resource<PermissionsData>;
}> = ({ connections, rules }) => {
  // The tools a connection serves, from the gateway's connector list ("Gmail", or "Gmail and Google
  // Calendar" for one Google account); plain names from their ids until that has loaded.
  const toolsOf = (connection: Connection) =>
    connection.connectorIds.map(
      (id) =>
        (rules.status === 'ready' ? rules.data.tools.find((tool) => tool.id === id) : undefined) ?? unlistedTool(id),
    );
  const toolName = (connection: Connection) =>
    toolsOf(connection)
      .map((tool) => tool.name)
      .join(' and ') || connection.provider;
  return (
    <SideSection title="Tool accounts" to="/connections" linkLabel="Manage">
      {connections.status === 'loading' ? <SideLoading /> : null}
      {connections.status === 'error' ? (
        <p className="text-sm/normal text-gp-block">Couldn&apos;t load tool accounts.</p>
      ) : null}
      {connections.status === 'ready' && connections.data.length === 0 ? (
        <p className="text-sm/normal text-gp-fg-2">No tool account connected.</p>
      ) : null}
      {connections.status === 'ready' && connections.data.length > 0 ? (
        <ul className="flex flex-col gap-2.5">
          {connections.data.map((connection) => (
            <li key={connection.id} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-white/[0.06] text-gp-fg-2 [&_svg]:h-4 [&_svg]:w-4"
              >
                {React.createElement(connectorIcon(toolsOf(connection)[0]?.icon))}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px]/snug font-semibold text-white">{toolName(connection)}</span>
                <span className="block truncate text-[13px]/normal text-gp-fg-2">{connection.accountEmail}</span>
              </span>
              <Status tone={connection.status === 'ACTIVE' ? 'done' : 'block'} className="!text-[13px]">
                {connection.status === 'ACTIVE' ? 'Connected' : 'Error'}
              </Status>
            </li>
          ))}
        </ul>
      ) : null}
    </SideSection>
  );
};

/** "Read email: Allow", one line per action of each tool, for the workspace default row. */
function defaultsOf(data: PermissionsData) {
  return data.tools.flatMap((tool) =>
    data.verbs.flatMap((verb) => {
      const cell = resolveCell(data, data.rules, ALL_AGENTS, tool.id, verb.id);
      if (cell.decision === null) return [];
      return [
        {
          key: `${tool.id}.${verb.id}`,
          label: actionLabel(tool, verb.id, `${tool.name} ${verb.label.toLowerCase()}`),
          decision: cell.mixed ? null : cell.decision,
          conditions: cell.conditionCount > 0,
        },
      ];
    }),
  );
}

const DefaultsSection: React.FC<{ rules: Resource<PermissionsData> }> = ({ rules }) => {
  const lines = rules.status === 'ready' ? defaultsOf(rules.data) : [];
  return (
    <SideSection title="Workspace defaults" to="/permissions" linkLabel="Review">
      {rules.status === 'loading' ? <SideLoading /> : null}
      {rules.status === 'error' ? <p className="text-sm/normal text-gp-block">Couldn&apos;t load the rules.</p> : null}
      {rules.status === 'ready' ? (
        <ul className="flex flex-col gap-1.5">
          {lines.map((line) => (
            <li key={line.key} className="flex items-baseline justify-between gap-3 text-sm/normal">
              <span className="text-gp-fg-2">{line.label}</span>
              <span
                className={cx(
                  'text-right font-medium',
                  line.decision === 'ask' ? 'text-gp-ask' : line.decision === 'block' ? 'text-gp-block' : 'text-white',
                )}
              >
                {line.decision ? DECISION_META[line.decision].label : 'Varies by action'}
                {line.conditions ? ', with conditions' : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </SideSection>
  );
};

// ---------- Setup ----------

/**
 * What is left before agents can work: one notice that links to the flow that does it. No tool
 * account in the workspace yet: Connections, where every tool the gateway supports can be connected.
 * Then no AI client yet: Add agent.
 */
const SetupNotice: React.FC<{ connections: Resource<Connection[]> }> = ({ connections }) => {
  const onboarding = useResource(loadOnboarding);
  if (connections.status === 'ready' && connections.data.length === 0) {
    return (
      <Notice
        icon={Plug}
        title="Connect a tool account"
        action={
          <Link to="/connections" className={button('primary', 'sm')}>
            Open Connections
          </Link>
        }
      >
        Agents act in your tools through Gatepoint, so connect the accounts they should use.
      </Notice>
    );
  }
  if (onboarding.status === 'ready' && !onboarding.data.client.connected) {
    return (
      <Notice
        icon={Plus}
        title="Add your first agent"
        action={
          <Link to="/connect" className={button('primary', 'sm')}>
            Add agent
          </Link>
        }
      >
        Connect ChatGPT, Claude or Claude Code with your Gatepoint server address.
      </Notice>
    );
  }
  return null;
};

// ---------- Page ----------

const OverviewPage: React.FC = () => {
  const { count: badge, setCount } = usePendingApprovals();
  const stats = useResource(fetchHomeStats);
  const connections = useResource(fetchConnections);
  const rules = useResource(fetchPermissions);
  const agentOptions = useResource(loadAgents);
  const [waiting, reloadWaiting] = useReloadableResource(loadWaiting);
  const [recent, reloadRecent] = useReloadableResource(loadRecent);

  // One count everywhere: this page's answer sets the shell's badge, and when the badge's own poll
  // sees a different number (a request arrived or was answered elsewhere) both views reload.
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

  const agents = agentOptions.status === 'ready' ? agentOptions.data : [];
  const hasAgents = stats.status === 'ready' ? stats.data.agentCount > 0 : true;

  return (
    <>
      <PageHead
        title="Overview"
        lede="Review requests and manage your connected agents."
        actions={
          <Link to="/connect" className={button('primary')}>
            Add agent
          </Link>
        }
      />

      <Summary stats={stats} waiting={waitingCount} />

      {waitingCount ? (
        <Notice
          icon={Inbox}
          title={`${plural(waitingCount, 'request needs', 'requests need')} your approval`}
          action={
            <Link to="/approvals" className={button('default', 'sm')}>
              Review requests
            </Link>
          }
        >
          Check the recipient and the proposed action before allowing it to run.
        </Notice>
      ) : null}

      <SetupNotice connections={connections} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 min-[1180px]:grid-cols-[minmax(0,1fr)_280px]">
        <RequestsPanel
          recent={recent}
          waiting={waiting}
          agents={agents}
          hasAgents={hasAgents}
          onRetry={() => {
            void reloadRecent();
            void reloadWaiting();
          }}
        />
        <aside
          aria-label="Workspace"
          className="grid gap-5 min-[1180px]:flex min-[1180px]:flex-col md:max-[1179px]:grid-cols-3 md:max-[1179px]:gap-6 [&>section]:md:max-[1179px]:border-b-0"
        >
          <AgentsSection stats={stats} />
          <ToolAccountsSection connections={connections} rules={rules} />
          <DefaultsSection rules={rules} />
        </aside>
      </div>
    </>
  );
};

export default OverviewPage;
