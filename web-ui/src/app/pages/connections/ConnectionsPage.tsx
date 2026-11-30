// /connections: the tool accounts agents can use, one panel per tool (Gmail is the first). "Connect
// account" is a browser navigation to the gateway, which sends the person to Google and back here
// with ?connected=gmail or ?error=<code>. Disconnect asks first, because it revokes the access at
// Google. When the gateway has no Google client or vault key, admins get the setup steps and everyone
// else is told who can fix it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertCircle, CheckCircle2, Mail, Plus, RefreshCw, Settings, X } from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { consentApi } from '../../../services/consentApi';
import { dashboardApi } from '../../../services/dashboardApi';
import { Button, Dialog, DialogClose, EmptyState, Skeleton, useToast } from '../../../ui';
import { lastUsedText } from '../../data/relativeTime';
import { useReloadableResource } from '../../data/useReloadableResource';
import { fetchWorkspaceAccess } from '../../data/workspace';
import PageHead from '../../shell/PageHead';
import { LoadError, Notice, Panel, Status, type StatusTone } from '../../ui/kit';
import { card, cx, iconButton, textLink } from '../../ui/styles';
import { disconnectConnection, fetchConnections, type Connection } from './api';
import { CONNECT_ERROR_FALLBACK, connectErrorMessage, connectionErrorMessage, scopesInWords } from './messages';

/** Where Google sends the person back to. */
const RETURN_PATH = '/connections';

/** Whether this gateway can run "Connect account" for Gmail: unknown when onboarding could not be read. */
type Setup = 'ready' | 'missing' | 'unknown';

type CallbackNotice = { tone: 'success' | 'error'; text: string };

/** What the gateway's callback put in the address: ?connected=gmail, or ?error=<code>&connector=gmail. */
function noticeFrom(params: URLSearchParams): CallbackNotice | null {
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
    // Only to learn whether this gateway can connect Gmail; the page works without it.
    dashboardApi.getOnboarding().catch(() => null),
  ]);
  const setup: Setup = !onboarding ? 'unknown' : onboarding.gmail.can_connect ? 'ready' : 'missing';
  return { connections, isAdmin: access.isAdmin, setup };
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
    <li className="flex flex-wrap items-start gap-x-4 gap-y-3 border-t border-gp-line px-5 py-4 first:border-t-0 max-md:px-4">
      <span
        aria-hidden="true"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-gp-line bg-gp-raised text-gp-fg-2 [&_svg]:h-[18px] [&_svg]:w-[18px]"
      >
        <Mail />
      </span>
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="break-all text-base/snug font-semibold text-white">{connection.accountEmail}</h3>
        <p className="mt-0.5 text-[13px]/normal text-gp-fg-2">
          Connected by {connection.ownerEmail}
          {isOwner ? ' (you)' : ''} · Last used {lastUsedText(connection.lastUsedAt).toLowerCase()}
        </p>
        <p className="mt-1.5 text-sm/normal text-gp-fg-2">
          <span className="text-gp-fg-3">Agents can: </span>
          {scopes.length ? scopes.join(' · ') : 'Nothing yet. No Gmail permissions were granted.'}
        </p>
        {broken ? (
          <p role="note" className="mt-1.5 text-sm/normal text-gp-block">
            {connectionErrorMessage(connection.lastError)}
            {canReconnect ? ' Reconnect to fix it.' : ' Only the person who connected it can reconnect.'}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Status tone={broken ? 'block' : 'done'}>{broken ? 'Error' : 'Connected'}</Status>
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

const SETUP_STATUS: Record<Setup, { tone: StatusTone; label: string }> = {
  ready: { tone: 'done', label: 'Configured' },
  missing: { tone: 'block', label: 'Not configured' },
  unknown: { tone: 'neutral', label: 'Unknown' },
};

/** The gateway's settings behind Connect account, and (for admins) how to add them. */
const GatewaySetup = React.forwardRef<HTMLDetailsElement, { setup: Setup; isAdmin: boolean }>(
  ({ setup, isAdmin }, ref) => {
    const status = SETUP_STATUS[setup];
    return (
      <details ref={ref} className="group border-t border-gp-line pt-4">
        <summary className="inline-flex min-h-[44px] cursor-pointer items-center rounded-sm text-[15px]/normal font-semibold text-gp-link">
          Gateway setup
        </summary>
        <div className={cx(card, 'mt-3')}>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 max-md:px-4">
            <div className="min-w-0 flex-1 basis-64">
              <h3 className="text-base/snug font-semibold text-white">Google sign-in and credential vault</h3>
              <p className="mt-1 text-sm/normal text-gp-fg-2">
                Connect account needs a Google OAuth client and the vault key that encrypts saved sign-ins.
              </p>
            </div>
            <Status tone={status.tone}>{status.label}</Status>
          </div>
          {setup !== 'ready' ? (
            <div className="border-t border-gp-line px-5 py-4 text-sm/normal text-gp-fg-2 max-md:px-4">
              {isAdmin ? (
                <>
                  <p className="font-semibold text-white">Set these on the gateway, then restart it:</p>
                  <ul className="mt-2 flex flex-col gap-1.5">
                    <li>
                      <code className="font-mono text-[13px] text-white">GOOGLE_CLIENT_ID</code> and{' '}
                      <code className="font-mono text-[13px] text-white">GOOGLE_CLIENT_SECRET</code>: a Google OAuth web
                      client with the Gmail scopes and Gatepoint&apos;s redirect URIs.
                    </li>
                    <li>
                      <code className="font-mono text-[13px] text-white">VAULT_KEK_V1</code>: 32 random bytes, base64 (
                      <code className="font-mono text-[13px] text-white">openssl rand -base64 32</code>).
                    </li>
                  </ul>
                  <p className="mt-2">
                    With Docker Compose, put them in <code className="font-mono text-[13px] text-white">.env</code> with
                    the <code className="font-mono text-[13px] text-white">GATEPOINT_</code> prefix. The README&apos;s
                    Gmail section and <code className="font-mono text-[13px] text-white">docs/deploy.md</code> (step 5)
                    walk through creating the Google client.
                  </p>
                </>
              ) : (
                <p>Only a workspace admin or whoever runs this Gatepoint server can change these settings.</p>
              )}
            </div>
          ) : null}
        </div>
      </details>
    );
  },
);
GatewaySetup.displayName = 'GatewaySetup';

const ConnectionsPage: React.FC = () => {
  const { user } = useAuth();
  const { toast } = useToast();
  const [resource, reload] = useReloadableResource(load);
  const [params, setParams] = useSearchParams();
  const [notice, setNotice] = useState<CallbackNotice | null>(() => noticeFrom(params));
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const setupRef = useRef<HTMLDetailsElement>(null);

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

  const showSetup = () => {
    const details = setupRef.current;
    if (!details) return;
    details.open = true;
    details.querySelector('summary')?.focus();
    details.scrollIntoView?.({ block: 'start' });
  };

  const data = resource.status === 'ready' ? resource.data : null;
  const canConnect = data?.setup !== 'missing';
  const connectHref = consentApi.googleConnectUrl(RETURN_PATH);

  let body: React.ReactNode;
  if (resource.status === 'error') {
    body = <LoadError what="the connections" error={resource.error} onRetry={() => void reload()} />;
  } else if (!data) {
    body = (
      <div className="flex flex-col gap-3 p-5" aria-busy="true">
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  } else if (data.connections.length === 0) {
    body = (
      <EmptyState
        icon={Mail}
        title="No accounts connected yet"
        description={
          canConnect
            ? 'Connect a Gmail account so your agents can read, draft and send email, with every request going through your rules.'
            : 'Accounts can be connected once Gmail is set up on this Gatepoint.'
        }
      />
    );
  } else {
    // A Google sign-in stores no email in the browser, so ownership is unknown there:
    // offer the buttons and let the gateway refuse anyone who is not the owner or an admin.
    const identityKnown = !!user?.email;
    body = (
      <ul aria-label="Connected Gmail accounts">
        {data.connections.map((connection) => {
          const isOwner = identityKnown && sameEmail(user?.email, connection.ownerEmail);
          const mayManage = isOwner || !identityKnown;
          return (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              isOwner={isOwner}
              canDisconnect={mayManage || data.isAdmin}
              canReconnect={mayManage}
              canConnect={canConnect}
              onDisconnect={setDisconnecting}
            />
          );
        })}
      </ul>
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
            onClick={() => setNotice(null)}
            aria-label="Dismiss this message"
            className={cx(iconButton, '-my-1.5 text-current')}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {data?.setup === 'missing' ? (
        <Notice
          icon={Settings}
          title="Connecting Gmail isn't set up on this Gatepoint yet."
          action={
            data.isAdmin ? (
              <Button variant="secondary" size="sm" onClick={showSetup}>
                Show setup steps
              </Button>
            ) : undefined
          }
        >
          {data.isAdmin
            ? 'The gateway needs a Google OAuth client and a credential vault key before anyone can connect an account.'
            : 'Ask a workspace admin, or whoever runs this Gatepoint server, to set up Google sign-in and the credential vault.'}
        </Notice>
      ) : null}

      <div className="flex flex-col gap-4">
        <Panel
          title="Gmail"
          headingId="gmail-title"
          actions={
            canConnect ? (
              <Button asChild variant="primary" size="sm">
                <a href={connectHref}>
                  <Plus aria-hidden="true" />
                  Connect account<span className="sr-only"> for Gmail</span>
                </a>
              </Button>
            ) : undefined
          }
        >
          {body}
        </Panel>
        <p className="text-[13px]/normal text-gp-fg-2">
          Gmail is the first supported integration. Rules for its actions are managed in{' '}
          <Link to="/permissions" className={textLink}>
            Permissions
          </Link>
          .
        </p>
      </div>

      {data ? <GatewaySetup ref={setupRef} setup={data.setup} isAdmin={data.isAdmin} /> : null}

      <DisconnectDialog connection={disconnecting} onClose={() => setDisconnecting(null)} onDone={onDisconnected} />
    </>
  );
};

export default ConnectionsPage;
