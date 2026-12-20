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
// can fix it. Once a tool is set up, instance admins get Edit setup on its page, and Connect has a way
// back from a provider that refuses the setup (./connectRecovery.tsx): a pre-flight with the callback
// URLs before the first connect, a "didn't finish" banner when the provider never sent the browser
// back, and the same fix next to a callback error that means the setup is wrong.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { Badge, Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { fetchPermissions } from '../../data/api';
import { lastUsedText } from '../../data/relativeTime';
import type { PermissionAction, PermissionAgent, RuleSet, Tool } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import BrandMark from '../../ui/BrandMark';
import RowMenu from '../../ui/RowMenu';
import { LoadError, Notice, Status, Tabs } from '../../ui/kit';
import { card, cx, fieldControl, iconButton, textLink } from '../../ui/styles';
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
import ToolActions from './ToolActions';
import {
  ConnectGateProvider,
  fetchUnfinishedAttempts,
  needsPreflight,
  useConnectGate,
  type ConnectGate,
} from './connectAttempts';
import { PreflightDialog, SetupFix, UnfinishedBanner, type Preflight } from './connectRecovery';
import { SETUP_ERROR_CODES, connectErrorMessage, connectionErrorMessage, setupErrorNextStep } from './messages';
import { fetchProviderSettings, type ProviderSettingsList } from './providerSettings';
import { asError } from '../../data/useResource';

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

const load = async () => {
  const [connections, rules, providerSettings, unfinished] = await Promise.all([
    fetchConnections(),
    // The tools, how each connects and its actions; the accounts still show if this fails.
    fetchPermissions().catch(asError),
    // The provider setup forms; null unless this person is an instance admin.
    fetchProviderSettings().catch(asError),
    // Connects that left for the provider and never came back; nothing to say if this fails.
    fetchUnfinishedAttempts().catch(() => []),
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
    // The agents that can have rules of their own, for "Claude · Priya has its own rule".
    agents: rules instanceof Error ? [] : rules.agents,
    toolsError: rules instanceof Error ? rules : null,
    providerSettings,
    unfinished,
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
    <li className="flex items-start gap-3 border-t border-gp-line px-4 py-3 first:border-t-0">
      <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} size="sm" className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <h3 className="min-w-0 break-all text-sm/6 font-medium text-gp-fg-1">{connection.accountEmail}</h3>
          <Status tone={broken ? 'block' : 'done'} className="!text-[12px]">
            {broken ? 'Needs attention' : 'In use'}
          </Status>
        </div>
        <p className="text-[12px]/5 text-gp-fg-3">
          Connected by {connection.ownerEmail}
          {isOwner ? ' (you)' : ''}
        </p>
        {broken ? (
          <p role="note" className="mt-0.5 text-[13px]/5 text-gp-block">
            {connectionErrorMessage(connection.lastError, provider?.name ?? 'The provider')}
            {canReconnect ? ' Reconnect to fix it.' : ' Only the person who connected it can reconnect.'}
          </p>
        ) : can.length ? (
          <div className="mt-0.5 line-clamp-2 text-[12px]/5 text-gp-fg-2">
            <span className="mr-1.5 text-gp-fg-3">Can</span>
            <ul aria-label={`What agents can do with ${connection.accountEmail}`} className="inline">
              {can.map((ability, index) => (
                <li
                  key={ability}
                  className={cx('inline', index > 0 && "before:mx-1.5 before:text-gp-fg-3 before:content-['·']")}
                >
                  {ability}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-0.5 text-[12px]/5 text-gp-fg-2">
            Agents can do nothing yet. No {tool.name} permissions were granted.
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="whitespace-nowrap text-[12px]/normal text-gp-fg-3">
          {connection.lastUsedAt ? `Last used ${lastUsedText(connection.lastUsedAt)}` : 'Not used yet'}
        </span>
        {broken && canReconnect && canConnect && reconnectHref ? (
          <Button asChild variant="primary" size="sm">
            <a href={reconnectHref} aria-label={`Reconnect ${connection.accountEmail}`}>
              <RefreshCw aria-hidden="true" />
              Reconnect
            </a>
          </Button>
        ) : null}
        {/* Everything else on the account is in its menu. Delete (remove the saved row too) joins it
            with the disconnect flow (claude/disconnect-flow-8dbfa3). */}
        <RowMenu
          label={`Actions for ${connection.accountEmail}`}
          items={[
            ...(!broken && canReconnect && canConnect && reconnectHref
              ? [{ label: 'Reconnect', href: reconnectHref, onSelect: () => undefined }]
              : []),
            ...(canDisconnect
              ? [{ label: 'Disconnect', tone: 'danger' as const, onSelect: () => onDisconnect(connection) }]
              : []),
          ]}
        />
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
  const gate = useConnectGate();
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
      title={
        tool
          ? saved
            ? `${tool.name} is ready`
            : provider?.source === 'env'
              ? `${provider.name} setup`
              : provider?.configured
                ? `Edit ${provider.name} setup`
                : `Set up ${tool.name}`
          : 'Set up'
      }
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
              <a
                href={href}
                onClick={(event) => {
                  // The pre-flight takes this dialog's place rather than opening over it, so its
                  // Edit setup brings the form back.
                  const preflight = tool ? gate(tool, href) : undefined;
                  if (!preflight) return;
                  preflight(event);
                  setSaved(false);
                  onClose();
                }}
              >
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
          // Removed: nothing is ready, so the dialog closes (the toast says it was removed).
          onRemoved={() => {
            setSaved(false);
            onSaved();
            onClose();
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
/** Marks a connector that has not been tested against its real service yet (manifest status "beta"). */
const BetaBadge: React.FC = () => (
  <Badge
    tone="info"
    className="shrink-0 !px-1.5 !py-0 !text-[11px]/[18px] uppercase tracking-wide"
    title="Not yet tested against the real service"
  >
    Beta
  </Badge>
);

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
  const gate = useConnectGate();
  return (
    <li
      className={cx(
        card,
        'relative flex items-center gap-3.5 p-4 transition-colors focus-within:border-gp-line-strong hover:border-gp-line-strong',
      )}
    >
      <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="truncate text-[15px]/snug font-semibold text-gp-fg-1">
            {/* The whole tile opens the tool's page; the buttons sit above that link. */}
            <Link
              to={toolPath(tool)}
              className="after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none"
            >
              {tool.name}
            </Link>
          </h3>
          {tool.status === 'beta' ? <BetaBadge /> : null}
        </div>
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
            <a href={href} aria-label={`Connect a ${tool.name} account`} onClick={gate(tool, href)}>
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

/** The accounts connected to one tool, on its page. */
const AccountsPanel: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  isAdmin: boolean;
  /** Where "Connect" goes for another account; null when no one can connect one here now. */
  connectHref: string | null;
  onDisconnect: (connection: Connection) => void;
}> = ({ tool, connections, actions, isAdmin, connectHref, onDisconnect }) => {
  const { user } = useAuth();
  const canConnect = canConnectOf(tool);
  const gate = useConnectGate();
  // A Google sign-in stores no email in the browser, so ownership is unknown there:
  // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
  const identityKnown = !!user?.email;
  const headingId = `tool-${tool.id}-title`;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-base/tight font-semibold text-gp-fg-1">
        Connected accounts
      </h2>
      {/* The ⋯ menu opens below its row; on the last row it must not be cut off. */}
      <div className={cx(card, '!overflow-visible')}>
        <div className="flex min-h-10 items-center justify-between gap-3 border-b border-gp-line px-4 py-1.5">
          <p className="inline-flex items-center gap-2 text-[13px]/normal text-gp-fg-2">
            <Users aria-hidden="true" className="h-3.5 w-3.5 text-gp-fg-3" />
            {connections.length} {connections.length === 1 ? 'account' : 'accounts'}
          </p>
          {connectHref ? (
            <Button asChild variant="ghost" size="sm">
              <a
                href={connectHref}
                aria-label={`Connect another account for ${tool.name}`}
                onClick={gate(tool, connectHref)}
              >
                <Plus aria-hidden="true" />
                Connect
              </a>
            </Button>
          ) : null}
        </div>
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
      </div>
    </section>
  );
};

/**
 * A tool's page, one narrow column: what it is, its accounts (with Connect for another), and its
 * tools with their rules.
 */
const ToolDetail: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  rules: RuleSet | null;
  agents: PermissionAgent[];
  isAdmin: boolean;
  /** May change rules: a workspace admin. */
  canEdit: boolean;
  onSetUp?: (tool: Tool) => void;
  /** Opens the tool's provider setup to change it: instance admins, once it is set up. */
  onEditSetup?: (tool: Tool) => void;
  /** The environment sets the tool's provider: its setup can be viewed here, not edited. */
  setupSetByEnv?: boolean;
  onDisconnect: (connection: Connection) => void;
  onSaved: () => void;
}> = ({
  tool,
  connections,
  actions,
  rules,
  agents,
  isAdmin,
  canEdit,
  onSetUp,
  onEditSetup,
  setupSetByEnv = false,
  onDisconnect,
  onSaved,
}) => {
  const state = stateOf(tool, connections.length);
  const href = connectUrl(tool, returnPathOf(tool));
  const provider = providerOf(tool);
  const gate = useConnectGate();
  return (
    <>
      <div className="flex flex-col gap-4">
        <Link
          to="/connections"
          className={cx(
            textLink,
            'inline-flex w-fit items-center gap-1 !text-[13px] !text-gp-fg-2 hover:!text-gp-fg-1',
          )}
        >
          <ChevronLeft aria-hidden="true" className="h-4 w-4" />
          All tools
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-1 basis-72 items-center gap-3.5">
            <BrandMark id={tool.id} fallback={connectorIcon(tool.icon)} />
            <h1 className="text-2xl/tight font-semibold tracking-[-0.01em] text-gp-fg-1">{tool.name}</h1>
            {tool.status === 'beta' ? <BetaBadge /> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onEditSetup && (state === 'ready' || state === 'connected') ? (
              <Button variant="secondary" size="sm" onClick={() => onEditSetup(tool)}>
                <Settings aria-hidden="true" />
                {setupSetByEnv ? 'View setup' : 'Edit setup'}
              </Button>
            ) : null}
            {state === 'ready' && href ? (
              <Button asChild variant="primary" size="sm">
                <a href={href} onClick={gate(tool, href)}>
                  <Plus aria-hidden="true" />
                  Connect account
                  <span className="sr-only"> for {tool.name}</span>
                </a>
              </Button>
            ) : state === 'setup' && onSetUp ? (
              <Button variant="primary" size="sm" onClick={() => onSetUp(tool)}>
                <Settings aria-hidden="true" />
                Set up {tool.name}
              </Button>
            ) : null}
          </div>
        </div>
        <p className="text-sm/normal text-gp-fg-2">
          {tool.description ?? `Connect a ${tool.name} account so your agents can use it, within your rules.`}
        </p>
        {tool.status === 'beta' ? (
          <p role="note" className="text-[13px]/normal text-gp-fg-3">
            Beta: this connector hasn&apos;t been tested against the real {tool.name} service yet.
          </p>
        ) : null}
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
          connectHref={state === 'connected' && canConnectOf(tool) ? href : null}
          onDisconnect={onDisconnect}
        />
      ) : null}

      {actions ? (
        <ToolActions tool={tool} actions={actions} rules={rules} agents={agents} canEdit={canEdit} onSaved={onSaved} />
      ) : null}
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
  const [preflight, setPreflight] = useState<Preflight | null>(null);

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
  const settingOf = (tool: Tool | null) =>
    tool?.connect ? providerSettings?.providers.find((item) => item.id === tool.connect?.provider) : undefined;
  // Edit setup on a tool's page, for an instance admin.
  const onEditSetup = providerSettings
    ? (tool: Tool) => (settingOf(tool) ? setSettingUp(tool) : showSetup())
    : undefined;
  // The provider's newest attempt that never came back: a setup problem is the provider's, so it gates
  // every tool's Connect; the banner names only the tool it was for (or all of the provider's).
  const unfinishedOf = (tool: Tool | null) =>
    tool?.connect ? data?.unfinished.find((attempt) => attempt.provider === tool.connect?.provider) : undefined;
  const unfinishedFor = (tool: Tool | null) => {
    const attempt = unfinishedOf(tool);
    return attempt && (attempt.connectorId === tool?.id || attempt.connectorId === attempt.provider)
      ? attempt
      : undefined;
  };
  // An instance admin's Connect stops at the pre-flight until the provider has worked once, and after
  // an attempt that never came back; everyone else's goes straight to the provider.
  const gate: ConnectGate = (tool, href) => {
    const setting = settingOf(tool);
    const unfinished = unfinishedOf(tool);
    if (!setting || !needsPreflight(setting, unfinished)) return undefined;
    return (event) => {
      event.preventDefault();
      setPreflight({ tool, href, setting, unfinished });
    };
  };

  // The callback's message, worded for its tool once the tools are known.
  let notice: { tone: 'success' | 'error'; text: string; fixFor?: Tool } | null = null;
  if (callback) {
    const tool = toolById(callback.tool);
    const toolName = tool?.name ?? 'The account';
    if (callback.kind === 'connected') {
      notice = { tone: 'success', text: `${toolName} is connected. Your agents can use it now, within your rules.` };
    } else {
      const setting = settingOf(tool);
      const provider = setting?.name ?? (tool && providerOf(tool)?.name) ?? 'the provider';
      notice = { tone: 'error', text: connectErrorMessage(callback.code, tool?.name ?? 'the account', provider) };
      // A setup problem (a callback URL or client the provider refuses): the fix goes with the message.
      if (tool && SETUP_ERROR_CODES.has(callback.code)) {
        notice.fixFor = tool;
        notice.text += ` ${setupErrorNextStep(
          callback.code,
          provider,
          setting ? { source: setting.source, callbackUrls: setting.callbackUrls.length } : null,
        )}`;
      }
    }
  }
  const noticeFix = notice?.fixFor ? settingOf(notice.fixFor) : undefined;

  // On a tool's page: that tool, or null while loading or when this gateway has no such tool.
  const detailTool = toolId && data ? (data.tools.find((tool) => tool.id === toolId) ?? null) : null;
  const detailAttempt = unfinishedFor(detailTool);
  const detailHref = detailTool && canConnectOf(detailTool) ? connectUrl(detailTool, returnPathOf(detailTool)) : null;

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
          agents={data.agents}
          isAdmin={data.isAdmin}
          canEdit={data.isAdmin}
          onSetUp={onSetUp}
          onEditSetup={onEditSetup}
          setupSetByEnv={settingOf(detailTool)?.source === 'env'}
          onDisconnect={setDisconnecting}
          onSaved={() => void reload()}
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

  const page = (
    <>
      {toolId ? null : (
        <PageHead title="Tools" lede="Connect the accounts your agents can use. Every call follows your rules." />
      )}

      {notice ? (
        // Only the message is announced (alert / status); the fix next to it is read when reached.
        <div
          role="group"
          aria-label={notice.tone === 'error' ? 'Connect error' : 'Connected'}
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
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <p role={notice.tone === 'error' ? 'alert' : 'status'}>{notice.text}</p>
            {noticeFix && notice.fixFor ? (
              <div className="text-gp-fg-2">
                <SetupFix
                  setting={noticeFix}
                  lead={`${noticeFix.callbackUrls.length > 1 ? 'Callback URLs' : 'Callback URL'} to register at ${noticeFix.name}:`}
                  onEditSetup={() => setSettingUp(notice?.fixFor ?? null)}
                />
              </div>
            ) : null}
          </div>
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

      {detailTool && detailAttempt && callback?.kind !== 'error' ? (
        <UnfinishedBanner
          // A newer attempt is a new banner, even after the last one was dismissed.
          key={detailAttempt.startedAt}
          attempt={detailAttempt}
          providerName={settingOf(detailTool)?.name ?? providerOf(detailTool)?.name ?? 'the provider'}
          setting={settingOf(detailTool) ?? null}
          onEditSetup={settingOf(detailTool) ? () => setSettingUp(detailTool) : undefined}
          retryHref={detailHref}
          onRetry={detailHref ? gate(detailTool, detailHref) : undefined}
        />
      ) : null}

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

      <PreflightDialog preflight={preflight} onEditSetup={setSettingUp} onClose={() => setPreflight(null)} />

      <DisconnectDialog
        connection={disconnecting}
        provider={disconnectingTool ? (providerOf(disconnectingTool)?.name ?? null) : null}
        onClose={() => setDisconnecting(null)}
        onDone={onDisconnected}
      />
    </>
  );
  // A tool's page is one narrow column, like a document; the catalog keeps the full width.
  return (
    <ConnectGateProvider value={gate}>
      {toolId ? <div className="mx-auto flex w-full max-w-[640px] flex-col gap-8">{page}</div> : page}
    </ConnectGateProvider>
  );
};

export default ConnectionsPage;
