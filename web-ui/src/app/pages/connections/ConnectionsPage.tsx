// /connections ("Tools" in the page title) and /connections/:toolId. The catalog: every tool this
// Gatepoint supports as a tile with its logo, number of actions and what can be done with it here
// (Connect, Connected, Set up for instance admins, or not available yet), under All / Connected tabs
// with a search. A tile opens the tool's page: its description, Connect account, the accounts
// connected to it, and its actions with what every agent gets by default (changed on Permissions).
// Everything per tool comes from the gateway (GET /v1/dashboard/rules: the connector manifests'
// names, descriptions, connect flows, actions and rules; GET /v1/dashboard/connections: the
// accounts), so a new connector appears here with no change to this page. See ./connectors.ts.
//
// "Connect account" is a browser navigation to the connector's connect path on the gateway, which
// sends the person to the provider and back to the tool's page with ?connected=<tool> or
// ?error=<code>&connector=<tool>. Disconnect asks first, because it revokes the access at the
// provider. When the gateway lacks what a provider needs, instance admins (admins of the workspace
// that owns the server) get Set up on the tool, which opens that provider's form from the gateway's
// setup specs (./GatewaySetup.tsx), and Gateway setup under the catalog; everyone else is told who
// can fix it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, ChevronLeft, Plug, Plus, RefreshCw, Search, Settings, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { fetchPermissions } from '../../data/api';
import { lastUsedText } from '../../data/relativeTime';
import { ALL_AGENTS, type PermissionAction, type RuleSet, type Tool } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import BrandMark from '../../ui/BrandMark';
import { DECISION_META } from '../../ui/decisions';
import { LoadError, Notice, Panel, Status, Tabs } from '../../ui/kit';
import { card, cx, fieldControl, iconButton, textLink, toneText } from '../../ui/styles';
import { ruleOf } from '../permissions/rules';
import { disconnectConnection, fetchConnections, type Connection } from './api';
import {
  connectUrl,
  connectorIcon,
  grantedActions,
  providerOf,
  setupOf,
  toolsToShow,
  unlistedTool,
  type Provider,
} from './connectors';
import GatewaySetup, { ProviderSetup } from './GatewaySetup';
import { connectErrorMessage, connectionErrorMessage } from './messages';
import { fetchProviderSettings, type ProviderSettingsList } from './providerSettings';

/** A tool's page in the catalog. */
const toolPath = (tool: Pick<Tool, 'id'>) => `/connections/${encodeURIComponent(tool.id)}`;

/** Where the provider sends the person back to: the tool's page. */
const returnPathOf = toolPath;

/** What the gateway's callback put in the address, kept raw until the tools are known. */
type Callback = { kind: 'connected'; tool: string } | { kind: 'error'; code: string; tool: string | null };

function callbackFrom(params: URLSearchParams): Callback | null {
  const error = params.get('error');
  if (error) return { kind: 'error', code: error, tool: params.get('connector') };
  const connected = params.get('connected');
  return connected ? { kind: 'connected', tool: connected } : null;
}

const asError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

const load = async () => {
  const [connections, rules, providerSettings] = await Promise.all([
    fetchConnections(),
    // The tools, how each connects and its actions; the accounts still show if this fails.
    fetchPermissions().catch(asError),
    // The provider setup forms; null unless this person is an instance admin.
    fetchProviderSettings().catch(asError),
  ]);
  const supported = rules instanceof Error ? [] : rules.tools;
  return {
    connections,
    isAdmin: rules instanceof Error ? false : rules.canEdit,
    tools: toolsToShow(
      supported,
      connections.flatMap((connection) => connection.connectorIds),
    ),
    actions: rules instanceof Error ? null : rules.actions,
    rules: rules instanceof Error ? null : rules.rules,
    toolsError: rules instanceof Error ? rules : null,
    providerSettings,
  };
};

/** Whether people can connect an account for this tool here: it has a connect flow and the gateway has its provider set up. */
const canConnectOf = (tool: Tool) => setupOf(tool) === 'ready';

const sameEmail = (a: string | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

const ConnectionRow: React.FC<{
  connection: Connection;
  tool: Tool;
  actions: PermissionAction[] | null;
  isOwner: boolean;
  canDisconnect: boolean;
  canReconnect: boolean;
  canConnect: boolean;
  onDisconnect: (connection: Connection) => void;
}> = ({ connection, tool, actions, isOwner, canDisconnect, canReconnect, canConnect, onDisconnect }) => {
  const can = grantedActions(tool, actions, connection.scopes);
  const broken = connection.status === 'ERROR';
  const provider = providerOf(tool);
  const reconnectHref = connectUrl(tool, returnPathOf(tool));
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-3 border-t border-gp-line px-5 py-4 first:border-t-0 max-md:px-4">
      <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} />
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h3 className="break-all text-base/snug font-semibold text-white">{connection.accountEmail}</h3>
          <Status tone={broken ? 'block' : 'done'}>{broken ? 'Error' : 'Connected'}</Status>
        </div>
        <p className="mt-0.5 text-[13px]/normal text-gp-fg-3">
          Connected by {connection.ownerEmail}
          {isOwner ? ' (you)' : ''} · Last used {lastUsedText(connection.lastUsedAt).toLowerCase()}
        </p>
        {can.length ? (
          <ul
            aria-label={`What agents can do with ${connection.accountEmail}`}
            className="mt-2.5 flex flex-wrap gap-1.5"
          >
            {can.map((ability) => (
              <li
                key={ability}
                className="rounded-md border border-gp-line bg-white/[0.04] px-2 py-0.5 text-[12px]/normal text-gp-fg-2"
              >
                {ability}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm/normal text-gp-fg-2">
            Agents can do nothing yet. No {tool.name} permissions were granted.
          </p>
        )}
        {broken ? (
          <p role="note" className="mt-1.5 text-sm/normal text-gp-block">
            {connectionErrorMessage(connection.lastError, provider?.name ?? 'The provider')}
            {canReconnect ? ' Reconnect to fix it.' : ' Only the person who connected it can reconnect.'}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {broken && canReconnect && canConnect && reconnectHref ? (
          <Button asChild variant="primary" size="sm">
            <a href={reconnectHref} aria-label={`Reconnect ${connection.accountEmail}`}>
              <RefreshCw aria-hidden="true" />
              Reconnect
            </a>
          </Button>
        ) : null}
        {canDisconnect ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onDisconnect(connection)}
            aria-label={`Disconnect ${connection.accountEmail}`}
          >
            Disconnect
          </Button>
        ) : null}
      </div>
    </li>
  );
};

const DisconnectDialog: React.FC<{
  connection: Connection | null;
  /** Where the account lives, e.g. Google; null when the tool has no known provider. */
  provider: string | null;
  onClose: () => void;
  onDone: (upstreamRevoked: boolean) => void;
}> = ({ connection, provider, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh start each time it opens for a connection.
  const [openFor, setOpenFor] = useState(connection?.id);
  if (connection?.id !== openFor) {
    setOpenFor(connection?.id);
    setBusy(false);
    setError(null);
  }

  const confirm = async () => {
    if (!connection) return;
    setBusy(true);
    setError(null);
    try {
      const { upstreamRevoked } = await disconnectConnection(connection.id);
      onDone(upstreamRevoked);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not disconnect. Try again.');
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={connection !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={connection ? `Disconnect ${connection.accountEmail}?` : 'Disconnect'}
      description={`This revokes Gatepoint's access${provider ? ` at ${provider}` : ''} and deletes the saved sign-in from Gatepoint.`}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          <Button variant="danger" onClick={confirm} loading={busy}>
            Disconnect
          </Button>
        </>
      }
    >
      <p>
        Agents stop being able to use this account straight away, and requests waiting for a decision will fail. To use
        it again, connect the account again.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-gp-block">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
};

/**
 * One tool's setup, opened from its chip: only the provider that tool connects through, not every
 * provider's form. Once saved it says the tool is ready and offers Connect account right there.
 */
const SetupDialog: React.FC<{
  tool: Tool | null;
  settings: ProviderSettingsList;
  usedBy: Record<string, Tool[]>;
  onSaved: () => void;
  onClose: () => void;
}> = ({ tool, settings, usedBy, onSaved, onClose }) => {
  const [saved, setSaved] = useState(false);
  const providerId = tool?.connect?.provider ?? null;
  const provider = providerId ? settings.providers.find((item) => item.id === providerId) : undefined;
  const tools = providerId ? (usedBy[providerId] ?? []) : [];
  const others = tools.filter((item) => item.id !== tool?.id);
  const href = tool ? connectUrl(tool, returnPathOf(tool)) : null;
  return (
    <Dialog
      // Room for the callback URL on one line.
      className="!max-w-2xl"
      open={!!tool && !!provider}
      onOpenChange={(open) => {
        if (!open) {
          setSaved(false);
          onClose();
        }
      }}
      title={tool ? (saved ? `${tool.name} is ready` : `Set up ${tool.name}`) : 'Set up'}
      description={
        tool && provider
          ? saved
            ? `People can now connect their ${tool.name} accounts.`
            : `${provider.name === tool.name ? provider.purpose : `${tool.name} connects through ${provider.name}.`}${
                others.length ? ` This also sets up ${others.map((item) => item.name).join(', ')}.` : ''
              }`
          : undefined
      }
      footer={
        saved && href ? (
          <>
            <DialogClose asChild>
              <Button variant="secondary">Later</Button>
            </DialogClose>
            <Button asChild variant="primary">
              <a href={href}>
                <Plus aria-hidden="true" />
                Connect a {tool?.name} account
              </a>
            </Button>
          </>
        ) : undefined
      }
    >
      {provider && !saved ? (
        <ProviderSetup
          provider={provider}
          vaultConfigured={settings.vaultConfigured}
          tools={tools}
          bare
          onSaved={() => {
            setSaved(true);
            onSaved();
          }}
        />
      ) : saved ? (
        <p className="flex items-center gap-2 text-gp-allow">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          {provider?.name} is saved on this Gatepoint.
        </p>
      ) : null}
    </Dialog>
  );
};

/** What a tool's tile and page offer: connect an account, set it up first, or nothing yet. */
type ToolState = 'connected' | 'ready' | 'setup' | 'unavailable';

const stateOf = (tool: Tool, accounts: number): ToolState =>
  accounts > 0 ? 'connected' : canConnectOf(tool) ? 'ready' : tool.connect ? 'setup' : 'unavailable';

const actionCount = (actions: PermissionAction[] | null, toolId: string) =>
  actions ? actions.filter((action) => action.toolId === toolId).length : null;

/**
 * One tool in the catalog: its logo, name and number of actions, and what can be done with it here.
 * The name opens its page; Connect, and Set up for instance admins, act right from the tile.
 */
const ToolTile: React.FC<{
  tool: Tool;
  accounts: Connection[];
  actions: PermissionAction[] | null;
  onSetUp?: (tool: Tool) => void;
}> = ({ tool, accounts, actions, onSetUp }) => {
  const state = stateOf(tool, accounts.length);
  const count = actionCount(actions, tool.id);
  const href = connectUrl(tool, returnPathOf(tool));
  const broken = accounts.some((account) => account.status === 'ERROR');
  return (
    <li
      className={cx(
        card,
        'relative flex items-center gap-3.5 p-4 transition-colors focus-within:border-gp-line-strong hover:border-gp-line-strong',
      )}
    >
      <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} />
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-[15px]/snug font-semibold text-white">
          {/* The whole tile opens the tool's page; the buttons sit above that link. */}
          <Link
            to={toolPath(tool)}
            className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none"
          >
            {tool.name}
          </Link>
        </h3>
        <p className="mt-0.5 text-[13px]/normal text-gp-fg-2">
          {count !== null ? `${count} ${count === 1 ? 'action' : 'actions'}` : 'Actions unknown'}
        </p>
      </div>
      <div className="relative z-[1] shrink-0">
        {state === 'connected' ? (
          <Status tone={broken ? 'block' : 'done'} className="!text-[13px]">
            {broken ? 'Needs attention' : accounts.length > 1 ? `${accounts.length} connected` : 'Connected'}
          </Status>
        ) : state === 'ready' && href ? (
          <Button asChild variant="secondary" size="sm">
            <a href={href} aria-label={`Connect a ${tool.name} account`}>
              Connect
            </a>
          </Button>
        ) : state === 'setup' && onSetUp ? (
          <Button variant="secondary" size="sm" onClick={() => onSetUp(tool)} aria-label={`Set up ${tool.name}`}>
            Set up
          </Button>
        ) : (
          <span className="text-[13px]/normal text-gp-fg-3">{state === 'setup' ? 'Not set up' : 'Not available'}</span>
        )}
      </div>
    </li>
  );
};

type CatalogView = 'all' | 'connected';

/** Every tool this Gatepoint supports, as tiles: All or Connected, filtered by a search. */
const Catalog: React.FC<{
  tools: Tool[];
  connectionsOf: (tool: Tool) => Connection[];
  actions: PermissionAction[] | null;
  onSetUp?: (tool: Tool) => void;
}> = ({ tools, connectionsOf, actions, onSetUp }) => {
  const [view, setView] = useState<CatalogView>('all');
  const [query, setQuery] = useState('');
  const connected = tools.filter((tool) => connectionsOf(tool).length > 0);
  const needle = query.trim().toLowerCase();
  const shown = (view === 'connected' ? connected : tools).filter(
    (tool) => !needle || tool.name.toLowerCase().includes(needle) || tool.id.includes(needle),
  );
  return (
    <section aria-label="Tools" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-gp-line">
        <Tabs<CatalogView>
          label="Tool views"
          panelId="tool-catalog"
          value={view}
          onChange={setView}
          items={[
            { id: 'all', label: 'All', count: tools.length },
            { id: 'connected', label: 'Connected', count: connected.length },
          ]}
        />
        <label className="relative mb-2 w-64 max-md:w-full">
          <span className="sr-only">Search tools</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-3"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tools"
            className={cx(fieldControl, '!h-9 pl-9')}
          />
        </label>
      </div>
      <div id="tool-catalog" role="tabpanel" aria-label={view === 'all' ? 'All tools' : 'Connected tools'}>
        {shown.length ? (
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {shown.map((tool) => (
              <ToolTile key={tool.id} tool={tool} accounts={connectionsOf(tool)} actions={actions} onSetUp={onSetUp} />
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Plug}
            title={needle ? 'No tools match your search' : 'No tools connected yet'}
            description={needle ? 'Try another name.' : 'Connect an account on any tool in All, and it shows here.'}
            action={
              needle ? (
                <Button variant="secondary" size="sm" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              ) : (
                <Button variant="secondary" size="sm" onClick={() => setView('all')}>
                  Show all tools
                </Button>
              )
            }
          />
        )}
      </div>
    </section>
  );
};

/**
 * A tool's actions, each with what every agent gets by default (the All agents row on Permissions),
 * searchable. Changing a default happens on Permissions; this only shows it.
 */
const ActionsPanel: React.FC<{ tool: Tool; actions: PermissionAction[]; rules: RuleSet | null }> = ({
  tool,
  actions,
  rules,
}) => {
  const [query, setQuery] = useState('');
  const own = actions.filter((action) => action.toolId === tool.id);
  const needle = query.trim().toLowerCase();
  const shown = own.filter((action) => !needle || action.title.toLowerCase().includes(needle));
  return (
    <Panel
      title={`Actions (${own.length})`}
      headingId={`tool-${tool.id}-actions`}
      actions={
        <Link to="/permissions" className={textLink}>
          Change rules
        </Link>
      }
    >
      {own.length > 6 ? (
        <div className="border-b border-gp-line px-5 py-3 max-md:px-4">
          <label className="relative block">
            <span className="sr-only">Search {tool.name} actions</span>
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gp-fg-3"
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search actions"
              className={cx(fieldControl, '!h-9 pl-9')}
            />
          </label>
        </div>
      ) : null}
      {shown.length ? (
        <ul aria-label={`${tool.name} actions`}>
          {shown.map((action) => {
            const rule = rules ? ruleOf(rules, ALL_AGENTS, action.id) : null;
            const conditions = rule ? rule.conditions.length : 0;
            return (
              <li
                key={action.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-gp-line px-5 py-3 first:border-t-0 max-md:px-4"
              >
                <span className="min-w-0 flex-1 text-sm/normal text-white">{action.title}</span>
                {rule ? (
                  <span
                    className={cx('text-right text-[13px]/normal font-medium', toneText[rule.decision])}
                    aria-label={`By default: ${DECISION_META[rule.decision].label}${conditions ? ', with conditions' : ''}`}
                  >
                    {DECISION_META[rule.decision].label}
                    {conditions ? <span className="font-normal text-gp-fg-2">, with conditions</span> : null}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="px-5 py-5 text-sm/normal text-gp-fg-2 max-md:px-4">
          {own.length ? 'No actions match your search.' : `Gatepoint lists no actions for ${tool.name}.`}
        </p>
      )}
    </Panel>
  );
};

/** The accounts connected to one tool, on its page. */
const AccountsPanel: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  isAdmin: boolean;
  onDisconnect: (connection: Connection) => void;
}> = ({ tool, connections, actions, isAdmin, onDisconnect }) => {
  const { user } = useAuth();
  const canConnect = canConnectOf(tool);
  // A Google sign-in stores no email in the browser, so ownership is unknown there:
  // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
  const identityKnown = !!user?.email;
  return (
    <Panel title={`Accounts (${connections.length})`} headingId={`tool-${tool.id}-title`}>
      <ul aria-label={`Connected ${tool.name} accounts`}>
        {connections.map((connection) => {
          const isOwner = identityKnown && sameEmail(user?.email, connection.ownerEmail);
          const mayManage = isOwner || !identityKnown;
          return (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              tool={tool}
              actions={actions}
              isOwner={isOwner}
              canDisconnect={mayManage || isAdmin}
              canReconnect={mayManage}
              canConnect={canConnect}
              onDisconnect={onDisconnect}
            />
          );
        })}
      </ul>
    </Panel>
  );
};

/** A tool's page: what it is, Connect account, its accounts and its actions with their defaults. */
const ToolDetail: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  rules: RuleSet | null;
  isAdmin: boolean;
  onSetUp?: (tool: Tool) => void;
  onDisconnect: (connection: Connection) => void;
}> = ({ tool, connections, actions, rules, isAdmin, onSetUp, onDisconnect }) => {
  const state = stateOf(tool, connections.length);
  const href = connectUrl(tool, returnPathOf(tool));
  const provider = providerOf(tool);
  return (
    <>
      <div className="flex flex-col gap-4">
        <Link
          to="/connections"
          className={cx(textLink, 'inline-flex w-fit items-center gap-1 !text-gp-fg-2 hover:!text-white')}
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          All tools
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="flex min-w-0 flex-1 basis-80 items-start gap-4">
            <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} size="lg" />
            <div className="min-w-0">
              <h1 className="text-[28px]/tight font-semibold tracking-[-0.01em] text-white max-md:text-[26px]/tight">
                {tool.name}
              </h1>
              <p className="mt-1.5 max-w-2xl text-[15px]/normal text-gp-fg-2">
                {tool.description ?? `Connect a ${tool.name} account so your agents can use it, within your rules.`}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {(state === 'ready' || (state === 'connected' && canConnectOf(tool))) && href ? (
              <Button asChild variant={state === 'connected' ? 'secondary' : 'primary'}>
                <a href={href}>
                  <Plus aria-hidden="true" />
                  {state === 'connected' ? 'Connect another account' : 'Connect account'}
                  <span className="sr-only"> for {tool.name}</span>
                </a>
              </Button>
            ) : state === 'setup' && onSetUp ? (
              <Button variant="primary" onClick={() => onSetUp(tool)}>
                <Settings aria-hidden="true" />
                Set up {tool.name}
              </Button>
            ) : null}
          </div>
        </div>
        {state === 'setup' && !onSetUp ? (
          <p role="note" className="text-sm/normal text-gp-fg-2">
            {provider
              ? `Ask whoever runs this Gatepoint server to set up ${provider.requirement.memberNeeds}, then you can connect your account here.`
              : 'Ask whoever runs this Gatepoint server to set it up.'}
          </p>
        ) : state === 'unavailable' ? (
          <p role="note" className="text-sm/normal text-gp-fg-2">
            Connecting {tool.name} from this page isn&apos;t available yet. Its actions are already in Permissions.
          </p>
        ) : null}
      </div>

      {connections.length ? (
        <AccountsPanel
          tool={tool}
          connections={connections}
          actions={actions}
          isAdmin={isAdmin}
          onDisconnect={onDisconnect}
        />
      ) : null}

      {actions ? <ActionsPanel tool={tool} actions={actions} rules={rules} /> : null}
    </>
  );
};

const ConnectionsPage: React.FC = () => {
  const { toast } = useToast();
  const { toolId } = useParams<{ toolId?: string }>();
  const navigate = useNavigate();
  const [resource, reload] = useReloadableResource(load);
  const [params, setParams] = useSearchParams();
  const [callback, setCallback] = useState<Callback | null>(() => callbackFrom(params));
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const setupRef = useRef<HTMLDetailsElement>(null);
  const [settingUp, setSettingUp] = useState<Tool | null>(null);

  // The result is shown once (the provider's redirect is a full page load, so it is read when the page
  // opens), then the address loses its query so a reload does not repeat it.
  useEffect(() => {
    if (params.has('connected') || params.has('error') || params.has('connector')) {
      setParams({}, { replace: true });
    }
  }, [params, setParams]);

  const data = resource.status === 'ready' ? resource.data : null;
  const toolById = (id: string | null) =>
    id ? (data?.tools.find((tool) => tool.id === id) ?? unlistedTool(id)) : null;
  const disconnectingTool = disconnecting ? toolById(disconnecting.connectorIds[0] ?? disconnecting.provider) : null;

  const onDisconnected = useCallback(
    (upstreamRevoked: boolean) => {
      const provider = disconnectingTool ? providerOf(disconnectingTool) : null;
      setDisconnecting(null);
      toast(
        upstreamRevoked
          ? { title: 'Disconnected', description: 'Gatepoint no longer has access to this account.', tone: 'success' }
          : {
              title: `Disconnected, but ${provider?.name ?? 'the provider'} did not confirm`,
              description: provider?.revokeHint ?? 'Also remove Gatepoint from the account itself to be sure.',
              tone: 'warning',
              duration: 10000,
            },
      );
      void reload();
    },
    [disconnectingTool, reload, toast],
  );

  // Gateway setup lives under the catalog: from a tool's page, go there.
  const showSetup = useCallback(() => {
    const details = setupRef.current;
    if (!details) {
      navigate('/connections');
      return;
    }
    details.open = true;
    details.querySelector('summary')?.focus();
    details.scrollIntoView?.({ block: 'start' });
  }, [navigate]);

  // The callback's message, worded for its tool once the tools are known.
  let notice: { tone: 'success' | 'error'; text: string } | null = null;
  if (callback) {
    const tool = toolById(callback.tool);
    const toolName = tool?.name ?? 'The account';
    if (callback.kind === 'connected') {
      notice = { tone: 'success', text: `${toolName} is connected. Your agents can use it now, within your rules.` };
    } else {
      const provider = (tool && providerOf(tool)?.name) ?? 'the provider';
      notice = { tone: 'error', text: connectErrorMessage(callback.code, tool?.name ?? 'the account', provider) };
    }
  }

  const connectionsOf = (tool: Tool) =>
    data?.connections.filter((connection) => connection.connectorIds.includes(tool.id)) ?? [];

  // The tools that connect through each provider, and the providers of tools with accounts that no
  // one can connect through any more (say its app was removed after they were connected).
  const usedBy: Record<string, Tool[]> = {};
  const missing: Array<{ key: string; provider: Provider; tools: Tool[] }> = [];
  for (const tool of data?.tools ?? []) {
    const provider = providerOf(tool);
    if (!provider || !tool.connect) continue;
    const key = tool.connect.provider;
    (usedBy[key] ??= []).push(tool);
    if (setupOf(tool) !== 'missing' || !connectionsOf(tool).length) continue;
    const existing = missing.find((item) => item.key === key);
    if (existing) existing.tools.push(tool);
    else missing.push({ key, provider, tools: [tool] });
  }
  // Only an instance admin (an admin of the workspace that owns this server) gets the setup forms.
  const providerSettings =
    data?.providerSettings && !(data.providerSettings instanceof Error) ? data.providerSettings : null;
  // A tool whose provider has no setup form here opens Gateway setup, so the click is never dead.
  const pickTool = (tool: Tool) =>
    providerSettings?.providers.some((item) => item.id === tool.connect?.provider) ? setSettingUp(tool) : showSetup();
  const onSetUp = providerSettings ? pickTool : undefined;

  // On a tool's page: that tool, or null while loading or when this gateway has no such tool.
  const detailTool = toolId && data ? (data.tools.find((tool) => tool.id === toolId) ?? null) : null;

  let body: React.ReactNode;
  if (resource.status === 'error') {
    body = (
      <section className={card}>
        <LoadError what="the connections" error={resource.error} onRetry={() => void reload()} />
      </section>
    );
  } else if (!data) {
    body = (
      <section className={cx(card, 'flex flex-col gap-3 p-5')} aria-busy="true">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-1/2" />
      </section>
    );
  } else if (toolId) {
    body = detailTool ? (
      <>
        {data.toolsError ? (
          <section className={card}>
            <LoadError what="the tools this Gatepoint supports" error={data.toolsError} onRetry={() => void reload()} />
          </section>
        ) : null}
        <ToolDetail
          tool={detailTool}
          connections={connectionsOf(detailTool)}
          actions={data.actions}
          rules={data.rules}
          isAdmin={data.isAdmin}
          onSetUp={onSetUp}
          onDisconnect={setDisconnecting}
        />
      </>
    ) : (
      <section className={card}>
        <EmptyState
          icon={Plug}
          title="This tool isn't on this Gatepoint"
          description="It may have been removed, or the link is wrong."
          action={
            <Button asChild variant="secondary" size="sm">
              <Link to="/connections">See all tools</Link>
            </Button>
          }
        />
      </section>
    );
  } else {
    body = (
      <>
        {data.toolsError ? (
          <section className={card}>
            <LoadError what="the tools this Gatepoint supports" error={data.toolsError} onRetry={() => void reload()} />
          </section>
        ) : null}
        {/* First run: nothing can be connected yet. Say who can change that, and for an instance admin, where. */}
        {!data.toolsError && !data.connections.length && !data.tools.some(canConnectOf) ? (
          <Notice
            icon={Settings}
            title="No tools set up yet"
            action={
              providerSettings ? (
                <Button variant="primary" size="sm" onClick={showSetup}>
                  Open Gateway setup
                </Button>
              ) : undefined
            }
          >
            {providerSettings
              ? 'Set up a tool, then people can connect their accounts for agents to use. Pick one below or open Gateway setup.'
              : 'Ask whoever runs this Gatepoint server to set up the tools, then you can connect your accounts here.'}
          </Notice>
        ) : null}
        <Catalog tools={data.tools} connectionsOf={connectionsOf} actions={data.actions} onSetUp={onSetUp} />
      </>
    );
  }

  return (
    <>
      {toolId ? null : (
        <PageHead title="Tools" lede="Connect the accounts your agents can use. Every call follows your rules." />
      )}

      {notice ? (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cx(
            'flex items-start gap-3 rounded-lg border px-4 py-3 text-sm/normal',
            notice.tone === 'error'
              ? 'border-gp-block-tint/35 bg-gp-block-tint/10 text-gp-block'
              : 'border-gp-allow-tint/30 bg-gp-allow-tint/10 text-gp-allow',
          )}
        >
          {notice.tone === 'error' ? (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <p className="flex-1">{notice.text}</p>
          <button
            type="button"
            onClick={() => setCallback(null)}
            aria-label="Dismiss this message"
            className={cx(iconButton, '-my-1.5 text-current')}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {data
        ? missing
            .filter(({ tools }) => !detailTool || tools.includes(detailTool))
            .map(({ key, provider, tools }) => {
              const names = tools.map((tool) => tool.name).join(' and ');
              return (
                <Notice
                  key={key}
                  icon={Settings}
                  title={`Connecting ${names} isn't set up on this Gatepoint any more.`}
                  action={
                    providerSettings ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={
                          providerSettings.providers.some((item) => item.id === key)
                            ? () => setSettingUp(tools[0])
                            : showSetup
                        }
                      >
                        Set up
                      </Button>
                    ) : undefined
                  }
                >
                  {providerSettings
                    ? `The gateway needs ${provider.requirement.adminNeeds} before anyone can connect or reconnect an account.`
                    : `Ask whoever runs this Gatepoint server to set up ${provider.requirement.memberNeeds}.`}
                </Notice>
              );
            })
        : null}

      {body}

      {providerSettings && !toolId ? (
        <GatewaySetup ref={setupRef} settings={providerSettings} usedBy={usedBy} onSaved={() => void reload()} />
      ) : data?.providerSettings instanceof Error && !toolId ? (
        <section className={card}>
          <LoadError what="the gateway setup" error={data.providerSettings} onRetry={() => void reload()} />
        </section>
      ) : null}

      {providerSettings ? (
        <SetupDialog
          tool={settingUp}
          settings={providerSettings}
          usedBy={usedBy}
          onSaved={() => void reload()}
          onClose={() => setSettingUp(null)}
        />
      ) : null}

      <DisconnectDialog
        connection={disconnecting}
        provider={disconnectingTool ? (providerOf(disconnectingTool)?.name ?? null) : null}
        onClose={() => setDisconnecting(null)}
        onDone={onDisconnected}
      />
    </>
  );
};

export default ConnectionsPage;
