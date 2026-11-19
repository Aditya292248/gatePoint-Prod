// /connections: the workspace's connected accounts (Gmail). "Connect Gmail" is a browser
// navigation to the gateway, which sends the person to Google and back here with
// ?connected=gmail or ?error=<code>. Disconnect asks first, because it revokes the access at Google.
import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Mail, Plug, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { consentApi } from '../../../services/consentApi';
import { dashboardApi } from '../../../services/dashboardApi';
import { Badge, Button, Card, Dialog, DialogClose, EmptyState, Skeleton, cx, useToast } from '../../../ui';
import { lastUsedText } from '../../data/relativeTime';
import { useReloadableResource } from '../../data/useReloadableResource';
import { fetchWorkspaceAccess } from '../../data/workspace';
import PageHead from '../../shell/PageHead';
import { Tile } from '../../ui/primitives';
import { disconnectConnection, fetchConnections, type Connection } from './api';
import { CONNECT_ERROR_FALLBACK, connectErrorMessage, scopesInWords } from './messages';

/** Where Google sends the person back to. */
const RETURN_PATH = '/connections';

type Notice = { tone: 'success' | 'error'; text: string };

/** What the gateway's callback put in the address: ?connected=gmail, or ?error=<code>&connector=gmail. */
function noticeFrom(params: URLSearchParams): Notice | null {
  const error = params.get('error');
  if (error) {
    const connector = params.get('connector');
    return {
      tone: 'error',
      text: connector && connector !== 'gmail' ? CONNECT_ERROR_FALLBACK : connectErrorMessage(error),
    };
  }
  if (params.get('connected') === 'gmail') {
    return { tone: 'success', text: 'Gmail is connected. Your agents can use it now, within your rules.' };
  }
  return null;
}

const load = async () => {
  const [connections, access, onboarding] = await Promise.all([
    fetchConnections(),
    fetchWorkspaceAccess(),
    // Only to learn whether this gateway can run "Connect Gmail"; the page works without it.
    dashboardApi.getOnboarding().catch(() => null),
  ]);
  return { connections, isAdmin: access.isAdmin, canConnect: onboarding?.gmail.can_connect !== false };
};

const sameEmail = (a: string | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

const ConnectionRow: React.FC<{
  connection: Connection;
  isOwner: boolean;
  canDisconnect: boolean;
  canReconnect: boolean;
  canConnect: boolean;
  onDisconnect: (connection: Connection) => void;
}> = ({ connection, isOwner, canDisconnect, canReconnect, canConnect, onDisconnect }) => {
  const scopes = scopesInWords(connection.scopes);
  const broken = connection.status === 'ERROR';
  return (
    <li className="flex flex-wrap items-start gap-4 border-t border-gp-muted/60 px-6 py-5 first:border-t-0 max-[640px]:px-5">
      <Tile icon={Mail} />
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="break-all text-base/normal font-semibold text-white">{connection.accountEmail}</h3>
          {broken ? (
            <Badge tone="block" icon={AlertCircle}>
              Error
            </Badge>
          ) : (
            <Badge tone="allow" dot>
              Active
            </Badge>
          )}
        </div>
        <p className="mt-1 text-sm/normal text-gray-400">
          Gmail · Connected by {connection.ownerEmail}
          {isOwner ? ' (you)' : ''} · Last used {lastUsedText(connection.lastUsedAt).toLowerCase()}
        </p>
        <p className="mt-2 text-sm/normal text-gray-300">
          <span className="text-gray-500">Agents can: </span>
          {scopes.length ? scopes.join(' · ') : 'Nothing yet. No Gmail permissions were granted.'}
        </p>
        {broken ? (
          <p role="note" className="mt-2 text-sm/normal text-gp-block">
            Google stopped accepting this connection, so agents can&apos;t use it.
            {canReconnect ? ' Reconnect to fix it.' : ' Only the person who connected it can reconnect.'}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {broken && canReconnect && canConnect ? (
          <Button asChild variant="primary" size="sm">
            <a href={consentApi.googleConnectUrl(RETURN_PATH)} aria-label={`Reconnect ${connection.accountEmail}`}>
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
  onClose: () => void;
  onDone: (upstreamRevoked: boolean) => void;
}> = ({ connection, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fresh start each time it opens for a connection.
  useEffect(() => {
    setBusy(false);
    setError(null);
  }, [connection?.id]);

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
      description="This revokes Gatepoint's access at Google and deletes the saved sign-in from Gatepoint."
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
        Agents will stop being able to use this account straight away, and requests waiting for a decision will fail. To
        use it again, connect Gmail again.
      </p>
      {error ? (
        <p role="alert" className="mt-3 text-gp-block">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
};

const ConnectionsPage: React.FC = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(load);
  const [params, setParams] = useSearchParams();
  const [notice, setNotice] = useState<Notice | null>(() => noticeFrom(params));
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);

  // The result is shown once (Google's redirect is a full page load, so it is read when the page opens),
  // then the address goes back to plain /connections so a reload does not repeat it.
  useEffect(() => {
    if (params.has('connected') || params.has('error') || params.has('connector')) {
      setParams({}, { replace: true });
    }
  }, [params, setParams]);

  const onDisconnected = useCallback(
    (upstreamRevoked: boolean) => {
      setDisconnecting(null);
      toast(
        upstreamRevoked
          ? { title: 'Disconnected', description: 'Gatepoint no longer has access to this account.', tone: 'success' }
          : {
              title: 'Disconnected, but Google did not confirm',
              description: 'Also remove Gatepoint at myaccount.google.com/permissions to be sure.',
              tone: 'warning',
              duration: 10000,
            },
      );
      void reload();
    },
    [reload, toast],
  );

  const data = resource.status === 'ready' ? resource.data : null;
  const connectHref = consentApi.googleConnectUrl(RETURN_PATH);

  return (
    <>
      <PageHead
        title="Connections"
        lede="The accounts your agents work in. Gatepoint keeps the sign-in safe and makes each Gmail call for them, under your rules."
        actions={
          data?.canConnect === false ? undefined : (
            <Button asChild variant="primary">
              <a href={connectHref}>
                <Plug aria-hidden="true" />
                Connect Gmail
              </a>
            </Button>
          )
        }
      />

      {notice ? (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={cx(
            'flex items-start gap-3 rounded-xl border px-4 py-3 text-sm/normal',
            notice.tone === 'error'
              ? 'border-gp-block-tint/30 bg-gp-block-tint/10 text-gp-block'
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
            onClick={() => setNotice(null)}
            aria-label="Dismiss this message"
            className="shrink-0 rounded text-current opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {data?.canConnect === false ? (
        <p role="note" className="text-sm/normal text-gray-400">
          Connecting Gmail isn&apos;t set up on this Gatepoint yet. Whoever runs it needs to add a Google sign-in client
          and a vault key.
        </p>
      ) : null}

      {resource.status === 'error' ? (
        <p role="alert" className="text-sm/normal text-gp-block">
          Could not load the connections: {resource.error.message}
        </p>
      ) : data ? (
        data.connections.length === 0 ? (
          <EmptyState
            icon={Mail}
            title="No accounts connected yet"
            description="Connect Gmail so your agents can search, draft and send for you, with every request going through your rules."
            action={
              data.canConnect ? (
                <Button asChild variant="primary">
                  <a href={connectHref}>Connect Gmail</a>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Card>
            <ul aria-label="Connected accounts">
              {data.connections.map((connection) => {
                // A Google sign-in stores no email in the browser, so ownership is unknown there:
                // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
                const identityKnown = !!user?.email;
                const isOwner = identityKnown && sameEmail(user?.email, connection.ownerEmail);
                const mayManage = isOwner || !identityKnown;
                return (
                  <ConnectionRow
                    key={connection.id}
                    connection={connection}
                    isOwner={isOwner}
                    canDisconnect={mayManage || data.isAdmin}
                    canReconnect={mayManage}
                    canConnect={data.canConnect}
                    onDisconnect={setDisconnecting}
                  />
                );
              })}
            </ul>
          </Card>
        )
      ) : (
        <Card padded aria-busy="true">
          <Skeleton className="h-16 w-full rounded-xl" />
        </Card>
      )}

      <DisconnectDialog connection={disconnecting} onClose={() => setDisconnecting(null)} onDone={onDisconnected} />
    </>
  );
};

export default ConnectionsPage;
