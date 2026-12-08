// Overview, the signed-in home. The same page whatever is set up: one headline and one button
// (Connect an agent), then the AI clients to add Gatepoint to, grouped by maker, each opening its steps
// on Connect an agent; and beside them the server address and the Claude Code command to copy, and the
// tools with an account connected. Approvals, activity, rules and accounts live on their own pages
// (the sidebar's Approvals count says when something waits); this page only gets agents connected.
// The one thing that comes and goes: a notice when an agent is connected but the user has no account
// it can use, since connecting a client never waits for one (see the consent screen).
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Cable, Info, MessageSquare, Plug, Terminal } from 'lucide-react';
import { dashboardApi, type OnboardingState } from '../../../services/dashboardApi';
import { Skeleton } from '../../../ui';
import { fetchPermissions } from '../../data/api';
import type { Tool } from '../../data/types';
import { useResource, type Resource } from '../../data/useResource';
import BrandMark from '../../ui/BrandMark';
import CopyField from '../../ui/CopyField';
import { Panel } from '../../ui/kit';
import { button, cx, textLink } from '../../ui/styles';
import { claudeCodeCommand } from '../connect/clients';
import { fetchConnections, type Connection } from '../connections/api';
import { connectorIcon, unlistedTool } from '../connections/connectors';

// Module-level so each loads once, not on every render.
const loadOnboarding = () => dashboardApi.getOnboarding();
const loadTools = () => fetchPermissions().then((data) => data.tools);

/** The AI clients, grouped by maker. Each opens its own steps on Connect an agent. */
const CLIENT_GROUPS: Array<{
  title: string;
  clients: Array<{ id: string; name: string; to: string; fallback: typeof MessageSquare }>;
}> = [
  {
    title: 'Claude',
    clients: [
      { id: 'claude', name: 'Claude', to: '/connect?client=claude', fallback: MessageSquare },
      { id: 'claude-code', name: 'Claude Code', to: '/connect?client=claude-code', fallback: Terminal },
    ],
  },
  {
    title: 'ChatGPT and Codex',
    clients: [
      { id: 'chatgpt', name: 'ChatGPT', to: '/connect?client=chatgpt', fallback: MessageSquare },
      // Codex adds remote MCP servers like any other client: the custom client's steps cover it.
      { id: 'codex', name: 'Codex', to: '/connect?client=custom', fallback: Terminal },
    ],
  },
  {
    title: 'Any other MCP client',
    clients: [{ id: 'custom', name: 'Cursor, VS Code and others', to: '/connect?client=custom', fallback: Cable }],
  },
];

/** Lets a card take its place in the home grid. */
type InGrid = { className?: string };

const ClientGroup: React.FC<(typeof CLIENT_GROUPS)[number] & InGrid> = ({ title, clients, className }) => (
  <Panel
    title={title}
    headingId={`overview-${title.replace(/\W+/g, '-').toLowerCase()}`}
    className={cx('h-full', className)}
  >
    <ul>
      {clients.map((client) => (
        <li
          key={client.id}
          className="flex items-center gap-3 border-t border-gp-line px-5 py-3 first:border-t-0 max-md:px-4"
        >
          <BrandMark id={client.id} fallback={client.fallback} size="sm" />
          <span className="min-w-0 flex-1 text-[15px]/snug font-medium text-gp-fg-1">{client.name}</span>
          <Link to={client.to} className={button('default', 'sm')} aria-label={`Set up ${client.name}`}>
            Set up
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  </Panel>
);

/** The /mcp address to copy. */
const ServerCard: React.FC<{ mcpUrl: string | null; failed: boolean } & InGrid> = ({ mcpUrl, failed, className }) => (
  <Panel title="MCP server" headingId="overview-server" className={cx('h-full', className)}>
    <div className="flex flex-col gap-2 p-5 max-md:p-4">
      <p className="text-[13px]/normal text-gp-fg-2">Paste this address into any MCP client.</p>
      {mcpUrl ? (
        <CopyField value={mcpUrl} label="Copy the server address" />
      ) : failed ? (
        <p className="text-sm/normal text-gp-block">Couldn&apos;t load the server address.</p>
      ) : (
        <Skeleton className="h-11 w-full" />
      )}
    </div>
  </Panel>
);

/** The one-line Claude Code command to copy. */
const CommandCard: React.FC<{ mcpUrl: string | null } & InGrid> = ({ mcpUrl, className }) => (
  <Panel title="From your terminal" headingId="overview-terminal" className={cx('h-full', className)}>
    <div className="flex flex-col gap-2 p-5 max-md:p-4">
      <p className="text-[13px]/normal text-gp-fg-2">Add Gatepoint to Claude Code in the project you work in.</p>
      {mcpUrl ? (
        <CopyField value={claudeCodeCommand(mcpUrl)} label="Copy the Claude Code command" />
      ) : (
        <Skeleton className="h-11 w-full" />
      )}
    </div>
  </Panel>
);

/** The tools with an account connected, as logos; the catalog has the rest. */
const ToolsCard: React.FC<{ connections: Resource<Connection[]>; tools: Resource<Tool[]> } & InGrid> = ({
  connections,
  tools,
  className,
}) => {
  const ids =
    connections.status === 'ready'
      ? [...new Set(connections.data.flatMap((connection) => connection.connectorIds))]
      : [];
  const toolOf = (id: string) =>
    (tools.status === 'ready' ? tools.data.find((tool) => tool.id === id) : undefined) ?? unlistedTool(id);
  return (
    <Panel
      title="Your tools"
      headingId="overview-tools"
      className={cx('h-full', className)}
      actions={
        <Link to="/connections" className={textLink}>
          Browse tools
        </Link>
      }
    >
      <div className="p-5 max-md:p-4">
        {connections.status === 'loading' ? <Skeleton className="h-8 w-2/3" /> : null}
        {connections.status === 'error' ? (
          <p className="text-sm/normal text-gp-block">Couldn&apos;t load your tools.</p>
        ) : null}
        {connections.status === 'ready' && !ids.length ? (
          <p className="text-sm/normal text-gp-fg-2">
            No tools connected yet.{' '}
            <Link to="/connections" className={textLink}>
              Connect Gmail, GitHub and more
            </Link>
          </p>
        ) : null}
        {ids.length ? (
          <ul aria-label="Connected tools" className="flex flex-wrap gap-2">
            {ids.map((id) => {
              const tool = toolOf(id);
              return (
                <li key={id}>
                  <Link
                    to={`/connections/${encodeURIComponent(id)}`}
                    className="inline-flex items-center gap-2 rounded-md border border-gp-line bg-gp-raised py-1 pl-1 pr-3 text-sm/normal text-gp-fg-1 transition-colors hover:border-gp-line-strong"
                  >
                    <BrandMark id={id} fallback={connectorIcon(tool.icon)} size="sm" className="!h-7 !w-7" />
                    {tool.name}
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </Panel>
  );
};

/**
 * An agent is connected but the user has no usable (ACTIVE) account of their own, so it sees no tools
 * (an agent acts as the user who allowed it). Waits for both loads, so it never flashes while loading.
 */
const NoToolsNotice: React.FC<{ onboarding: Resource<OnboardingState>; connections: Resource<Connection[]> }> = ({
  onboarding,
  connections,
}) => {
  if (onboarding.status !== 'ready' || connections.status !== 'ready') return null;
  if (!onboarding.data.client.connected) return null;
  // The user's own ACTIVE accounts; an older gateway without them falls back to the workspace's list.
  // A connection that errored can't serve calls.
  const hasAccount =
    onboarding.data.connectors?.some((connector) => connector.connected) ??
    connections.data.some((connection) => connection.status === 'ACTIVE');
  if (hasAccount) return null;
  const name = onboarding.data.client.name?.trim() || 'Your agent';
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-gp-line bg-gp-raised px-4 py-3 text-sm/normal text-gp-fg-2"
    >
      <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-gp-primary" />
      <span className="min-w-0 flex-1">
        <span className="font-medium text-gp-fg-1">{name}</span> is connected but has no tools yet.
      </span>
      <Link to="/connections" className={button('default', 'sm')}>
        Connect an account
        <ArrowUpRight aria-hidden="true" />
      </Link>
    </div>
  );
};

const OverviewPage: React.FC = () => {
  const onboarding = useResource(loadOnboarding);
  const connections = useResource(fetchConnections);
  const tools = useResource(loadTools);
  const mcpUrl = onboarding.status === 'ready' ? onboarding.data.mcp_url : null;

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-10 max-md:gap-6">
      <header className="flex flex-col items-center gap-4 pt-6 text-center max-md:pt-2">
        <h1 className="max-w-3xl text-balance text-[38px]/[1.12] font-semibold tracking-[-0.02em] text-gp-fg-1 max-md:text-[28px]/tight">
          Let your AI agents use your tools, within your rules.
        </h1>
        <p className="max-w-[56ch] text-balance text-[15px]/normal text-gp-fg-2">
          Add Gatepoint to Claude, ChatGPT or any MCP client. Every call goes through the rules you set.
        </p>
        <Link to="/connect" className={cx(button('primary'), 'mt-1')}>
          <Plug aria-hidden="true" />
          Connect an agent
        </Link>
      </header>

      <NoToolsNotice onboarding={onboarding} connections={connections} />

      {/* Cards pair up in rows (left: a client group; right: the server, the command, the tools), and
          each row's two cards share one height, so their edges line up. On a phone the client groups
          come first. */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ClientGroup {...CLIENT_GROUPS[0]} className="max-lg:order-1" />
        <ServerCard mcpUrl={mcpUrl} failed={onboarding.status === 'error'} className="max-lg:order-4" />
        <ClientGroup {...CLIENT_GROUPS[1]} className="max-lg:order-2" />
        <CommandCard mcpUrl={mcpUrl} className="max-lg:order-5" />
        <ClientGroup {...CLIENT_GROUPS[2]} className="max-lg:order-3" />
        <ToolsCard connections={connections} tools={tools} className="max-lg:order-6" />
      </div>
    </div>
  );
};

export default OverviewPage;
