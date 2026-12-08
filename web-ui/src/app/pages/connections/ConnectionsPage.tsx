// /connections: the tool accounts agents can use. One panel per tool that accounts can be connected
// to (its provider is set up) or that already has accounts, in the gateway's order, each with its
// accounts; the other tools are named in one line, and with no panel at all the page shows one empty
// state. Everything per tool comes from the gateway (GET
// /v1/dashboard/rules: the connector manifests' names, descriptions, connect flows and action scopes;
// GET /v1/dashboard/connections: the accounts), so a new connector appears here with no change to
// this page. See ./connectors.ts.
//
// "Connect account" is a browser navigation to the connector's connect path on the gateway, which
// sends the person to the provider and back here with ?connected=<tool> or ?error=<code>&connector=
// <tool>. A tool without a connect flow says connecting it here isn't available yet. Disconnect asks
// first, because it revokes the access at the provider. When the gateway lacks what a provider needs,
// instance admins (admins of the workspace that owns the server) get Gateway setup, one form per
// provider generated from the gateway's setup specs (./GatewaySetup.tsx), and everyone else is told
// who can fix it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Plug, Plus, RefreshCw, Settings, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { fetchPermissions } from '../../data/api';
import { lastUsedText } from '../../data/relativeTime';
import type { PermissionAction, Tool } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import { LoadError, Notice, Panel, Status } from '../../ui/kit';
import { card, cx, iconButton } from '../../ui/styles';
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

/** Where the provider sends the person back to. */
const RETURN_PATH = '/connections';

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
    toolsError: rules instanceof Error ? rules : null,
    providerSettings,
  };
};

/** Whether people can connect an account for this tool here: it has a connect flow and the gateway has its provider set up. */
const canConnectOf = (tool: Tool) => !!tool.connect && setupOf(tool) === 'ready';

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
  const reconnectHref = connectUrl(tool, RETURN_PATH);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-3 border-t border-gp-line px-5 py-4 first:border-t-0 max-md:px-4">
      <span
        aria-hidden="true"
        className="relative grid h-10 w-10 shrink-0 place-items-center rounded-md border border-gp-line bg-gp-raised text-gp-fg-2 [&_svg]:h-[18px] [&_svg]:w-[18px]"
      >
        {React.createElement(connectorIcon(tool.icon))}
        <span
          className={cx(
            'absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-gp-card',
            broken ? 'bg-gp-block' : 'bg-gp-allow',
          )}
        />
      </span>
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

/** One tool's panel: its Connect button (when it has a connect flow that is set up) and its accounts. */
const ToolPanel: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  isAdmin: boolean;
  onDisconnect: (connection: Connection) => void;
}> = ({ tool, connections, actions, isAdmin, onDisconnect }) => {
  const { user } = useAuth();
  const href = connectUrl(tool, RETURN_PATH);
  const canConnect = canConnectOf(tool);
  // A Google sign-in stores no email in the browser, so ownership is unknown there:
  // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
  const identityKnown = !!user?.email;
  return (
    <Panel
      title={
        <span className="inline-flex items-center gap-2.5 [&_svg]:h-[18px] [&_svg]:w-[18px] [&_svg]:text-gp-fg-2">
          {React.createElement(connectorIcon(tool.icon), { 'aria-hidden': true })}
          {tool.name}
        </span>
      }
      headingId={`tool-${tool.id}-title`}
      actions={
        <>
          {connections.length ? (
            <span className="text-[13px] text-gp-fg-3">
              {connections.length} {connections.length === 1 ? 'account' : 'accounts'}
            </span>
          ) : null}
          {canConnect && href ? (
            // Primary while the tool has no account; once it has one, the account is what matters.
            <Button asChild variant={connections.length ? 'secondary' : 'primary'} size="sm">
              <a href={href}>
                <Plus aria-hidden="true" />
                Connect account<span className="sr-only"> for {tool.name}</span>
              </a>
            </Button>
          ) : null}
        </>
      }
    >
      {connections.length ? (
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
      ) : (
        // Only a tool that is set up gets a panel with no accounts (see hasPanel).
        <EmptyState
          icon={connectorIcon(tool.icon)}
          title="No accounts connected yet"
          description={
            tool.description ?? `Connect a ${tool.name} account so your agents can use it, within your rules.`
          }
        />
      )}
    </Panel>
  );
};

/** Tools without a panel, named in one line as chips. */
const ToolList: React.FC<{
  label: string;
  tools: Tool[];
  action?: React.ReactNode;
  /** Centred under an empty state, with the label on its own line. */
  centered?: boolean;
  /** Makes each tool a button, for instance admins: it opens that tool's setup. */
  onPick?: (tool: Tool) => void;
}> = ({ label, tools, action, centered, onPick }) => (
  <div
    className={cx(
      'flex flex-wrap items-center gap-2 text-[13px]/normal text-gp-fg-2',
      centered && 'max-w-3xl justify-center',
    )}
  >
    <span className={centered ? 'basis-full text-center' : undefined}>{label}</span>
    <ul aria-label={label.replace(/:$/, '')} className="contents">
      {tools.map((tool) => {
        const chip =
          'inline-flex items-center gap-1.5 rounded-md border border-gp-line bg-gp-raised px-2 py-0.5 text-gp-fg-2 [&_svg]:h-3.5 [&_svg]:w-3.5';
        const content = (
          <>
            {React.createElement(connectorIcon(tool.icon), { 'aria-hidden': true })}
            {tool.name}
          </>
        );
        return (
          <li key={tool.id} className={onPick ? 'flex' : chip}>
            {onPick ? (
              <button
                type="button"
                onClick={() => onPick(tool)}
                aria-label={`Set up ${tool.name}`}
                className={cx(chip, 'cursor-pointer transition-colors hover:border-gp-line-strong hover:text-white')}
              >
                {content}
              </button>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ul>
    {action ? <span>{action}</span> : null}
  </div>
);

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
  const [savedFor, setSavedFor] = useState<string | null>(null);
  const providerId = tool?.connect?.provider ?? null;
  const provider = providerId ? settings.providers.find((item) => item.id === providerId) : undefined;
  const tools = providerId ? (usedBy[providerId] ?? []) : [];
  const others = tools.filter((item) => item.id !== tool?.id);
  const saved = !!tool && savedFor === tool.id;
  const href = tool ? connectUrl(tool, RETURN_PATH) : null;
  return (
    <Dialog
      // Room for the callback URL on one line.
      className="!max-w-2xl"
      open={!!tool && !!provider}
      onOpenChange={(open) => {
        if (!open) {
          setSavedFor(null);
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
            setSavedFor(tool?.id ?? null);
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

const ConnectionsPage: React.FC = () => {
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(load);
  const [params, setParams] = useSearchParams();
  const [callback, setCallback] = useState<Callback | null>(() => callbackFrom(params));
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const setupRef = useRef<HTMLDetailsElement>(null);
  const [settingUp, setSettingUp] = useState<Tool | null>(null);

  // The result is shown once (the provider's redirect is a full page load, so it is read when the page
  // opens), then the address goes back to plain /connections so a reload does not repeat it.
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

  const showSetup = () => {
    const details = setupRef.current;
    if (!details) return;
    details.open = true;
    details.querySelector('summary')?.focus();
    details.scrollIntoView?.({ block: 'start' });
  };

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
  // A tool gets a panel when accounts can be connected to it, or when some already are (say its
  // provider's app was removed after). The rest are named in one line, so a gateway with many
  // connectors and none set up shows one empty state, not a box per connector.
  const hasPanel = (tool: Tool) => canConnectOf(tool) || connectionsOf(tool).length > 0;
  const panelTools = data?.tools.filter(hasPanel) ?? [];
  const notSetUp = data?.tools.filter((tool) => !hasPanel(tool) && tool.connect) ?? [];
  const notAvailable = data?.tools.filter((tool) => !hasPanel(tool) && !tool.connect) ?? [];

  // The tools that connect through each provider, and the providers of shown tools no one can connect
  // through any more (the rest are in the not-set-up line).
  const usedBy: Record<string, Tool[]> = {};
  const missing: Array<{ key: string; provider: Provider; tools: Tool[] }> = [];
  for (const tool of data?.tools ?? []) {
    const provider = providerOf(tool);
    if (!provider || !tool.connect) continue;
    const key = tool.connect.provider;
    (usedBy[key] ??= []).push(tool);
    if (setupOf(tool) !== 'missing' || !hasPanel(tool)) continue;
    const existing = missing.find((item) => item.key === key);
    if (existing) existing.tools.push(tool);
    else missing.push({ key, provider, tools: [tool] });
  }
  // Only an instance admin (an admin of the workspace that owns this server) gets the setup forms.
  const providerSettings =
    data?.providerSettings && !(data.providerSettings instanceof Error) ? data.providerSettings : null;

  let panels: React.ReactNode;
  if (resource.status === 'error') {
    panels = (
      <section className={card}>
        <LoadError what="the connections" error={resource.error} onRetry={() => void reload()} />
      </section>
    );
  } else if (!data) {
    panels = (
      <section className={cx(card, 'flex flex-col gap-3 p-5')} aria-busy="true">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-1/2" />
      </section>
    );
  } else {
    panels = (
      <>
        {data.toolsError ? (
          <section className={card}>
            <LoadError what="the tools this Gatepoint supports" error={data.toolsError} onRetry={() => void reload()} />
          </section>
        ) : null}
        {panelTools.map((tool) => (
          <ToolPanel
            key={tool.id}
            tool={tool}
            connections={connectionsOf(tool)}
            actions={data.actions}
            isAdmin={data.isAdmin}
            onDisconnect={setDisconnecting}
          />
        ))}
        {!panelTools.length && !data.toolsError ? (
          // No card of its own: with nothing else on the page it sits straight on the page, and the
          // tools that could be set up are listed under it.
          <section aria-label="No tools set up yet" className="flex flex-col items-center gap-5 pb-6 pt-4">
            <EmptyState
              className="py-0"
              icon={Plug}
              title="No tools set up yet"
              description={
                providerSettings
                  ? 'Set up a tool in Gateway setup, then people can connect their accounts for agents to use.'
                  : 'Ask whoever runs this Gatepoint server to set up the tools, then you can connect your accounts here.'
              }
              action={
                providerSettings ? (
                  <Button variant="primary" size="sm" onClick={showSetup}>
                    <Settings aria-hidden="true" />
                    Open Gateway setup
                  </Button>
                ) : undefined
              }
            />
            {notSetUp.length ? (
              <ToolList
                label="Available to set up:"
                tools={notSetUp}
                centered
                onPick={providerSettings ? setSettingUp : undefined}
              />
            ) : null}
          </section>
        ) : null}
        {notSetUp.length && panelTools.length ? (
          <ToolList
            label="Also available to set up:"
            tools={notSetUp}
            onPick={providerSettings ? setSettingUp : undefined}
            action={providerSettings ? undefined : 'Ask whoever runs this Gatepoint server to set them up.'}
          />
        ) : null}
        {notAvailable.length ? (
          <ToolList
            label="Not connectable from this page yet:"
            tools={notAvailable}
            action="Their actions are already listed in Permissions."
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      <PageHead title="Connections" lede="The tool accounts your agents can use." />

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
        ? missing.map(({ key, provider, tools }) => {
            const names = tools.map((tool) => tool.name).join(' and ');
            return (
              <Notice
                key={key}
                icon={Settings}
                title={`Connecting ${names} isn't set up on this Gatepoint yet.`}
                action={
                  providerSettings ? (
                    <Button variant="secondary" size="sm" onClick={showSetup}>
                      Show setup steps
                    </Button>
                  ) : undefined
                }
              >
                {providerSettings
                  ? `The gateway needs ${provider.requirement.adminNeeds} before anyone can connect an account.`
                  : `Ask whoever runs this Gatepoint server to set up ${provider.requirement.memberNeeds}.`}
              </Notice>
            );
          })
        : null}

      <div className="flex flex-col gap-4">{panels}</div>

      {providerSettings ? (
        <GatewaySetup ref={setupRef} settings={providerSettings} usedBy={usedBy} onSaved={() => void reload()} />
      ) : data?.providerSettings instanceof Error ? (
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
