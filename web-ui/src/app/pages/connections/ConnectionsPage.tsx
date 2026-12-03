// /connections: the tool accounts agents can use. One panel per tool the gateway supports, in its
// order, each with the accounts connected to it. Everything per tool comes from the gateway (GET
// /v1/dashboard/rules: the connector manifests' names, descriptions, connect flows and action scopes;
// GET /v1/dashboard/connections: the accounts), so a new connector appears here with no change to
// this page. See ./connectors.ts.
//
// "Connect account" is a browser navigation to the connector's connect path on the gateway, which
// sends the person to the provider and back here with ?connected=<tool> or ?error=<code>&connector=
// <tool>. A tool without a connect flow says connecting it here isn't available yet. Disconnect asks
// first, because it revokes the access at the provider. When the gateway lacks what a provider needs,
// admins get the setup steps and everyone else is told who can fix it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Plus, RefreshCw, Settings, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { fetchPermissions } from '../../data/api';
import { lastUsedText } from '../../data/relativeTime';
import type { PermissionAction, Tool } from '../../data/types';
import { useReloadableResource } from '../../data/useReloadableResource';
import PageHead from '../../shell/PageHead';
import { LoadError, Notice, Panel, Status, type StatusTone } from '../../ui/kit';
import { card, cx, iconButton, textLink } from '../../ui/styles';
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
  type Setup,
} from './connectors';
import { connectErrorMessage, connectionErrorMessage } from './messages';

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

const load = async () => {
  const [connections, rules] = await Promise.all([
    fetchConnections(),
    // The tools, how each connects and its actions; the accounts still show if this fails.
    fetchPermissions().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error)))),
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
  };
};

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
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-gp-line bg-gp-raised text-gp-fg-2 [&_svg]:h-[18px] [&_svg]:w-[18px]"
      >
        {React.createElement(connectorIcon(tool.icon))}
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="break-all text-base/snug font-semibold text-white">{connection.accountEmail}</h3>
        <p className="mt-0.5 text-[13px]/normal text-gp-fg-2">
          Connected by {connection.ownerEmail}
          {isOwner ? ' (you)' : ''} · Last used {lastUsedText(connection.lastUsedAt).toLowerCase()}
        </p>
        <p className="mt-1.5 text-sm/normal text-gp-fg-2">
          <span className="text-gp-fg-3">Agents can: </span>
          {can.length ? can.join(' · ') : `Nothing yet. No ${tool.name} permissions were granted.`}
        </p>
        {broken ? (
          <p role="note" className="mt-1.5 text-sm/normal text-gp-block">
            {connectionErrorMessage(connection.lastError, provider?.name ?? 'The provider')}
            {canReconnect ? ' Reconnect to fix it.' : ' Only the person who connected it can reconnect.'}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Status tone={broken ? 'block' : 'done'}>{broken ? 'Error' : 'Connected'}</Status>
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

/** The gateway settings Google sign-in needs, for admins. */
const GoogleSetupSteps: React.FC = () => (
  <>
    <p className="font-semibold text-white">Set these on the gateway, then restart it:</p>
    <ul className="mt-2 flex flex-col gap-1.5">
      <li>
        <code className="font-mono text-[13px] text-white">GOOGLE_CLIENT_ID</code> and{' '}
        <code className="font-mono text-[13px] text-white">GOOGLE_CLIENT_SECRET</code>: a Google OAuth web client with
        the connectors&apos; scopes and Gatepoint&apos;s redirect URIs.
      </li>
      <li>
        <code className="font-mono text-[13px] text-white">VAULT_KEK_V1</code>: 32 random bytes, base64 (
        <code className="font-mono text-[13px] text-white">openssl rand -base64 32</code>).
      </li>
    </ul>
    <p className="mt-2">
      With Docker Compose, put them in <code className="font-mono text-[13px] text-white">.env</code> with the{' '}
      <code className="font-mono text-[13px] text-white">GATEPOINT_</code> prefix. The README and{' '}
      <code className="font-mono text-[13px] text-white">docs/deploy.md</code> (step 5) walk through creating the Google
      client.
    </p>
  </>
);

/** The gateway settings the GitHub App needs, for admins. */
const GitHubSetupSteps: React.FC = () => (
  <>
    <p className="font-semibold text-white">Set these on the gateway, then restart it:</p>
    <ul className="mt-2 flex flex-col gap-1.5">
      <li>
        <code className="font-mono text-[13px] text-white">GITHUB_APP_ID</code>,{' '}
        <code className="font-mono text-[13px] text-white">GITHUB_APP_CLIENT_ID</code>,{' '}
        <code className="font-mono text-[13px] text-white">GITHUB_APP_CLIENT_SECRET</code> and{' '}
        <code className="font-mono text-[13px] text-white">GITHUB_APP_SLUG</code>: a GitHub App with Gatepoint&apos;s
        callback URL and the repository permissions agents need.
      </li>
      <li>
        <code className="font-mono text-[13px] text-white">VAULT_KEK_V1</code>: 32 random bytes, base64 (
        <code className="font-mono text-[13px] text-white">openssl rand -base64 32</code>).
      </li>
    </ul>
    <p className="mt-2">
      With Docker Compose, put them in <code className="font-mono text-[13px] text-white">.env</code> with the{' '}
      <code className="font-mono text-[13px] text-white">GATEPOINT_</code> prefix.{' '}
      <code className="font-mono text-[13px] text-white">docs/setup/GITHUB_APP.md</code> walks through creating the app.
    </p>
  </>
);

const SETUP_STATUS: Record<Setup, { tone: StatusTone; label: string }> = {
  ready: { tone: 'done', label: 'Configured' },
  missing: { tone: 'block', label: 'Not configured' },
  unknown: { tone: 'neutral', label: 'Unknown' },
};

/** One row per sign-in provider the tools use: Gmail, Calendar and Drive would share "google". */
interface ProviderSetup {
  key: string;
  provider: Provider;
  tools: Tool[];
  setup: Setup;
}

/** The gateway's settings behind each provider's Connect account, and (for admins) how to add them. */
const GatewaySetup = React.forwardRef<HTMLDetailsElement, { items: ProviderSetup[]; isAdmin: boolean }>(
  ({ items, isAdmin }, ref) => (
    <details ref={ref} className="group border-t border-gp-line pt-4">
      <summary className="inline-flex min-h-[44px] cursor-pointer items-center rounded-sm text-[15px]/normal font-semibold text-gp-link">
        Gateway setup
      </summary>
      <div className={cx(card, 'mt-3')}>
        {items.map(({ key, provider, tools, setup }) => {
          const status = SETUP_STATUS[setup];
          return (
            <div key={key} className="border-t border-gp-line first:border-t-0">
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 max-md:px-4">
                <div className="min-w-0 flex-1 basis-64">
                  <h3 className="text-base/snug font-semibold text-white">{provider.requirement.title}</h3>
                  <p className="mt-1 text-sm/normal text-gp-fg-2">
                    {provider.requirement.description} Used by {tools.map((tool) => tool.name).join(', ')}.
                  </p>
                </div>
                <Status tone={status.tone}>{status.label}</Status>
              </div>
              {setup !== 'ready' ? (
                <div className="border-t border-gp-line px-5 py-4 text-sm/normal text-gp-fg-2 max-md:px-4">
                  {isAdmin ? (
                    key === 'google' ? (
                      <GoogleSetupSteps />
                    ) : key === 'github' ? (
                      <GitHubSetupSteps />
                    ) : (
                      <p>See the README for the gateway settings {provider.name} sign-in needs.</p>
                    )
                  ) : (
                    <p>Only a workspace admin or whoever runs this Gatepoint server can change these settings.</p>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </details>
  ),
);
GatewaySetup.displayName = 'GatewaySetup';

/** One tool's panel: its Connect button (when it has a connect flow that is set up) and its accounts. */
const ToolPanel: React.FC<{
  tool: Tool;
  connections: Connection[];
  actions: PermissionAction[] | null;
  isAdmin: boolean;
  onDisconnect: (connection: Connection) => void;
}> = ({ tool, connections, actions, isAdmin, onDisconnect }) => {
  const { user } = useAuth();
  const setup = setupOf(tool);
  const href = connectUrl(tool, RETURN_PATH);
  const canConnect = !!href && setup !== 'missing';
  // A Google sign-in stores no email in the browser, so ownership is unknown there:
  // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
  const identityKnown = !!user?.email;
  return (
    <Panel
      title={tool.name}
      headingId={`tool-${tool.id}-title`}
      actions={
        canConnect && href ? (
          <Button asChild variant="primary" size="sm">
            <a href={href}>
              <Plus aria-hidden="true" />
              Connect account<span className="sr-only"> for {tool.name}</span>
            </a>
          </Button>
        ) : undefined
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
        <EmptyState
          icon={connectorIcon(tool.icon)}
          title="No accounts connected yet"
          description={
            !tool.connect
              ? `Connecting ${tool.name} from this page isn't available yet. Its actions are already listed in Permissions.`
              : canConnect
                ? (tool.description ?? `Connect a ${tool.name} account so your agents can use it, within your rules.`)
                : `Accounts can be connected once ${tool.name} is set up on this Gatepoint.`
          }
        />
      )}
    </Panel>
  );
};

const ConnectionsPage: React.FC = () => {
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(load);
  const [params, setParams] = useSearchParams();
  const [callback, setCallback] = useState<Callback | null>(() => callbackFrom(params));
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const setupRef = useRef<HTMLDetailsElement>(null);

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

  // One setup row per provider, for the tools that connect through it.
  const providerSetups: ProviderSetup[] = [];
  for (const tool of data?.tools ?? []) {
    const provider = providerOf(tool);
    if (!provider || !tool.connect) continue;
    const existing = providerSetups.find((item) => item.key === tool.connect!.provider);
    if (existing) existing.tools.push(tool);
    else providerSetups.push({ key: tool.connect.provider, provider, tools: [tool], setup: setupOf(tool) });
  }
  const missing = providerSetups.filter((item) => item.setup === 'missing');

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
        {data.tools.map((tool) => (
          <ToolPanel
            key={tool.id}
            tool={tool}
            connections={data.connections.filter((connection) => connection.connectorIds.includes(tool.id))}
            actions={data.actions}
            isAdmin={data.isAdmin}
            onDisconnect={setDisconnecting}
          />
        ))}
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
                  data.isAdmin ? (
                    <Button variant="secondary" size="sm" onClick={showSetup}>
                      Show setup steps
                    </Button>
                  ) : undefined
                }
              >
                {data.isAdmin
                  ? `The gateway needs ${provider.requirement.adminNeeds} before anyone can connect an account.`
                  : `Ask a workspace admin, or whoever runs this Gatepoint server, to set up ${provider.requirement.memberNeeds}.`}
              </Notice>
            );
          })
        : null}

      <div className="flex flex-col gap-4">
        {panels}
        <p className="text-[13px]/normal text-gp-fg-2">
          Rules for each tool&apos;s actions are managed in{' '}
          <Link to="/permissions" className={textLink}>
            Permissions
          </Link>
          .
        </p>
      </div>

      {providerSetups.length ? (
        <GatewaySetup ref={setupRef} items={providerSetups} isAdmin={data?.isAdmin ?? false} />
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
