// /connect/consent?request=<id>: the screen an MCP client (Claude, ChatGPT, Claude Code) sends
// the user to from the gateway's /authorize. It shows who is asking, in which workspace, and
// what the app could do (from the consent API's tool list), lists every connector the gateway runs
// with the user's account for it and an inline Connect or Reconnect, and posts Allow or Deny, then
// follows the gateway's redirect back to the app. Allow never waits for an account: with none
// usable, a note says the app connects without tools until the user connects one (here or in
// Connections), and the Connect buttons stay as optional shortcuts.
//
// Signed out (401): offers "Continue with Google" or email sign-in, both coming back here afterwards.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Ban, Check, Hand, Info, Laptop, Loader2, Mail, RefreshCw, ShieldCheck } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import GoogleSignInButton from '../../components/auth/GoogleSignInButton';
import GatepointBrand from '../../components/ui/GatepointBrand';
import { useAuth } from '../../context/AuthContext';
import { ConsentApiError, consentApi, type ConsentConnector, type ConsentDetails } from '../../services/consentApi';
import { demoApi } from '../../services/demoApi';
import { connectorIcon, providerOf } from '../../app/pages/connections/connectors';
import CopyField from '../../app/ui/CopyField';
import { button, card, cx, tone as toneClasses } from '../../app/ui/styles';
import { goTo } from '../../utils/browserNavigation';
import { LOGIN_PATH, loginPathFor } from '../../utils/returnTo';
import {
  connectErrorCopy,
  connectorCopy,
  connectReturnFrom,
  errorCopy,
  errorKindOf,
  groupTools,
  hasUsableAccount,
  isNavigableRedirect,
  type ConnectReturn,
  type ErrorKind,
  type Tone,
} from './consentCopy';

const CONSENT_PATH = '/connect/consent';

const TONE_ICON: Record<Tone, LucideIcon> = { allow: Check, ask: Hand, block: Ban };
const TONE_LABEL: Record<Tone, string> = { allow: 'Allowed', ask: 'Asks you first', block: 'Blocked' };

const focusRing =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gp-focus';

type Phase =
  | { kind: 'loading' }
  | { kind: 'ready'; details: ConsentDetails }
  | { kind: 'error'; error: ErrorKind; clientName?: string }
  /** to: 'app' goes back to the client; 'provider' to a connector's sign-in (providerName: "GitHub"). */
  | { kind: 'leaving'; to: 'app' | 'provider'; clientName?: string; providerName?: string }
  | { kind: 'signed_out' }
  /** demo: this gateway is the hosted demo, where the invitation is the only way in. */
  | { kind: 'sign_in'; demo: boolean };

function phaseForError(error: unknown, clientName?: string): Phase {
  if (error instanceof ConsentApiError && error.status === 401) return { kind: 'signed_out' };
  return { kind: 'error', error: error instanceof ConsentApiError ? errorKindOf(error) : 'unknown', clientName };
}

const Spinner: React.FC<{ className?: string }> = ({ className }) => (
  <Loader2 aria-hidden="true" className={cx('h-4 w-4 motion-safe:animate-spin', className)} />
);

const ClientLogo: React.FC<{ name: string; logoUri: string | null }> = ({ name, logoUri }) => {
  const [failed, setFailed] = useState(false);
  const safeLogo = useMemo(() => {
    if (!logoUri) return null;
    try {
      return new URL(logoUri).protocol === 'https:' ? logoUri : null;
    } catch {
      return null;
    }
  }, [logoUri]);

  if (safeLogo && !failed) {
    return (
      <img
        src={safeLogo}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-14 w-14 shrink-0 rounded-2xl border border-gp-muted/60 bg-gp-well object-contain p-1.5"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl border border-gp-muted/60 bg-gp-well text-xl font-semibold text-gp-primary"
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
};

const Notice: React.FC<{ tone: 'info' | 'warn' | 'ok' | 'error'; icon: LucideIcon; children: React.ReactNode }> = ({
  tone,
  icon: Icon,
  children,
}) => (
  <div
    className={cx(
      'flex gap-3 rounded-xl border px-4 py-3 text-sm/relaxed',
      tone === 'info' && 'border-gp-muted/60 bg-gp-well text-gray-300',
      tone === 'warn' && toneClasses.ask,
      tone === 'ok' && toneClasses.allow,
      tone === 'error' && toneClasses.block,
    )}
  >
    <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
    <div className="min-w-0">{children}</div>
  </div>
);

const Shell: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="relative min-h-screen bg-gp-background text-gp-fg-1">
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gp-grid bg-[length:120px_120px]" />
    <main className="relative z-10 mx-auto flex min-h-screen w-full max-w-xl flex-col px-4 py-8 sm:py-14">
      <div className="mb-6 flex justify-center sm:mb-8">
        <GatepointBrand compact />
      </div>
      {children}
      <p className="mt-6 text-center text-xs/relaxed text-gray-500">
        Gatepoint holds your account credentials and checks every request the app makes against your rules.
      </p>
    </main>
  </div>
);

/**
 * One connector: its name, the user's account and what is missing, and Connect or Reconnect (or why
 * this gateway can't connect it). Connecting is optional: Allow never waits for it.
 */
const ConnectorRow: React.FC<{
  connector: ConsentConnector;
  clientName: string;
  busy: boolean;
  onConnect: () => void;
}> = ({ connector, clientName, busy, onConnect }) => {
  const copy = connectorCopy(connector, clientName);
  const provider = connector.connect ? providerOf({ connect: connector.connect }) : null;
  // A missing or unavailable flow: say so rather than show a button that can't work.
  const cannotConnect = copy.action !== null && !connector.connect?.available;
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-xl border border-gp-muted/60 bg-gp-well px-4 py-3">
      {React.createElement(connectorIcon(connector.icon), {
        'aria-hidden': true,
        className: 'h-4 w-4 shrink-0 text-gp-primary',
      })}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-gp-fg-1">{connector.name}</p>
        <p
          className={cx(
            'text-xs/relaxed',
            copy.tone === 'ok' && 'text-gp-allow',
            copy.tone === 'warn' && 'text-gp-ask',
            copy.tone === 'muted' && 'text-gray-400',
          )}
        >
          {copy.status}
        </p>
        {cannotConnect ? (
          <p className="mt-1 text-xs/relaxed text-gp-ask">
            {provider
              ? `This Gatepoint server can't connect ${connector.name} yet: it needs ${provider.requirement.memberNeeds}. Ask whoever runs it to set that up, then check again.`
              : `This Gatepoint server has no way to connect ${connector.name} yet.`}
          </p>
        ) : null}
      </div>
      {copy.action && !cannotConnect ? (
        <button type="button" className={cx(button('default', 'sm'), focusRing)} onClick={onConnect} disabled={busy}>
          {copy.action}
        </button>
      ) : null}
    </li>
  );
};

const ConsentView: React.FC = () => {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { signOut, forgetSession } = useAuth();
  const requestId = params.get('request')?.trim() || '';
  const [connectReturn] = useState<ConnectReturn | null>(() => connectReturnFrom(params));
  const [phase, setPhase] = useState<Phase>(() =>
    requestId ? { kind: 'loading' } : { kind: 'error', error: 'missing_request' },
  );
  const [pending, setPending] = useState<'approve' | 'deny' | 'refresh' | null>(null);

  // Bumped to fetch the request again (Try again, "check again").
  const [loadCount, setLoadCount] = useState(0);
  const errorHeading = useRef<HTMLHeadingElement>(null);

  // This page without the connect result parameters: where sign-in and "Connect GitHub" return to.
  const selfPath = `${CONSENT_PATH}?${new URLSearchParams({ request: requestId }).toString()}`;

  useEffect(() => {
    if (!requestId) return;
    let current = true;
    consentApi.getDetails(requestId).then(
      (details) => {
        if (!current) return;
        setPhase({ kind: 'ready', details });
        setPending(null);
      },
      (error: unknown) => {
        if (!current) return;
        setPhase(phaseForError(error));
        setPending(null);
      },
    );
    return () => {
      current = false;
    };
  }, [requestId, loadCount]);

  // The session is gone (or never existed). Clear what the app thinks it knows first, so the
  // sign-in page does not bounce straight back here, then offer the ways to sign in.
  useEffect(() => {
    if (phase.kind !== 'signed_out') return;
    let current = true;
    // The gateway just said there is no session; if it cannot be told so (offline), forget it here anyway.
    void signOut()
      .catch(() => forgetSession())
      .then(() => demoApi.isDemoGateway())
      .then((demo) => {
        if (current) setPhase({ kind: 'sign_in', demo });
      });
    return () => {
      current = false;
    };
  }, [phase.kind, signOut, forgetSession]);

  // Drop ?connected / ?error once read, so a reload does not show the message again.
  useEffect(() => {
    if (connectReturn && requestId) setParams({ request: requestId }, { replace: true });
  }, [connectReturn, requestId, setParams]);

  useEffect(() => {
    if (phase.kind === 'error') errorHeading.current?.focus();
  }, [phase.kind]);

  const pageTitle =
    phase.kind === 'ready' ? `Allow ${phase.details.client.name}? · Gatepoint` : 'Connect an app · Gatepoint';
  useEffect(() => {
    const previous = document.title;
    document.title = pageTitle;
    // Leave the next page (e.g. sign-in) with the title it had.
    return () => {
      document.title = previous;
    };
  }, [pageTitle]);

  const decide = async (decision: 'approve' | 'deny') => {
    if (phase.kind !== 'ready' || pending) return;
    const clientName = phase.details.client.name;
    setPending(decision);
    try {
      const outcome = await consentApi.decide(requestId, decision);
      if (!isNavigableRedirect(outcome.redirect_to)) {
        setPhase({ kind: 'error', error: 'bad_redirect', clientName });
        return;
      }
      setPhase({ kind: 'leaving', to: 'app', clientName });
      goTo(outcome.redirect_to);
    } catch (error) {
      setPhase(phaseForError(error, clientName));
    } finally {
      setPending(null);
    }
  };

  const reload = (how: 'retry' | 'refresh') => {
    if (how === 'retry') setPhase({ kind: 'loading' });
    else setPending('refresh');
    setLoadCount((count) => count + 1);
  };

  const connect = (connector: ConsentConnector) => {
    const url = consentApi.connectUrl(connector, selfPath);
    if (!url) return;
    const providerName = connector.connect ? providerOf({ connect: connector.connect })?.name : undefined;
    setPhase({ kind: 'leaving', to: 'provider', providerName: providerName ?? connector.name });
    goTo(url);
  };

  const [switchFailed, setSwitchFailed] = useState(false);
  const switchAccount = async () => {
    setSwitchFailed(false);
    try {
      await signOut();
    } catch {
      // The gateway did not confirm: the user is still signed in as this account, so stay here.
      setSwitchFailed(true);
      return;
    }
    navigate(LOGIN_PATH, { replace: true });
  };

  if (phase.kind === 'loading' || phase.kind === 'leaving' || phase.kind === 'signed_out') {
    const label =
      phase.kind === 'loading'
        ? 'Loading the request…'
        : phase.kind === 'signed_out'
          ? 'Taking you to sign in…'
          : phase.to === 'provider'
            ? `Opening ${phase.providerName ?? 'sign-in'}…`
            : `Taking you back to ${phase.clientName ?? 'the app'}…`;
    return (
      <Shell>
        <section className={cx(card, 'p-8')} aria-busy="true">
          <p role="status" className="flex items-center justify-center gap-3 text-sm text-gray-300">
            <Spinner className="text-gp-primary" />
            {label}
          </p>
        </section>
      </Shell>
    );
  }

  if (phase.kind === 'sign_in' && phase.demo) {
    // The hosted demo has no sign-in: the visitor's session comes from their invitation, in the
    // browser that redeemed it. The chat app opened this screen in another browser.
    return (
      <Shell>
        <section className={cx(card, 'p-6 sm:p-8')} aria-labelledby="consent-demo-title">
          <h1 id="consent-demo-title" className="text-2xl font-bold text-gp-fg-1">
            Finish in your demo browser
          </h1>
          <p className="mt-2 text-sm/relaxed text-gray-300">
            This browser isn't signed in to your Gatepoint demo. Your AI app opened this screen in the browser you use
            it in, and your demo is open in a different one.
          </p>
          <ul className="mt-4 space-y-3 text-sm/relaxed text-gray-300">
            <li>
              <span className="font-semibold text-gp-fg-1">Easiest:</span> open your invitation link in this browser and
              connect again from the guide there. If you already used the link in another browser, ask the presenter for
              a new invitation.
            </li>
            <li>
              <span className="font-semibold text-gp-fg-1">Or</span> copy this page's address into the browser where
              your demo is open and press Allow there. Your AI app finishes connecting in that browser, so you may need
              to be signed in to it there too.
            </li>
          </ul>
          <CopyField value={window.location.href} label="Copy this page's address" className="mt-5" />
        </section>
      </Shell>
    );
  }

  if (phase.kind === 'sign_in') {
    return (
      <Shell>
        <section className={cx(card, 'p-6 sm:p-8')} aria-labelledby="consent-sign-in-title">
          <h1 id="consent-sign-in-title" className="text-2xl font-bold text-gp-fg-1">
            Sign in to continue
          </h1>
          <p className="mt-2 text-sm/relaxed text-gray-300">
            Sign in to Gatepoint, or create a workspace, to finish connecting your app. You'll come back here to review
            what it can do.
          </p>
          <div className="mt-6 flex flex-col gap-3">
            <GoogleSignInButton returnTo={selfPath} />
            <button
              type="button"
              className={cx(button(), focusRing, 'w-full')}
              onClick={() => navigate(loginPathFor(selfPath), { replace: true })}
            >
              <Mail aria-hidden="true" />
              Use email and password
            </button>
          </div>
        </section>
      </Shell>
    );
  }

  if (phase.kind === 'error') {
    const copy = errorCopy(phase.error, phase.clientName);
    return (
      <Shell>
        <section className={cx(card, 'p-6 sm:p-8')} role="alert" aria-labelledby="consent-error-title">
          <div className="mb-4 grid h-12 w-12 place-items-center rounded-xl border border-gp-block-tint/30 bg-gp-block-tint/10 text-gp-block">
            <AlertTriangle aria-hidden="true" className="h-6 w-6" />
          </div>
          <h1
            id="consent-error-title"
            ref={errorHeading}
            tabIndex={-1}
            className="text-2xl font-bold text-gp-fg-1 focus:outline-none"
          >
            {copy.title}
          </h1>
          <p className="mt-2 text-sm/relaxed text-gray-300">{copy.body}</p>
          {copy.retry ? (
            <button type="button" className={cx(button('primary'), focusRing, 'mt-6')} onClick={() => reload('retry')}>
              <RefreshCw aria-hidden="true" />
              Try again
            </button>
          ) : null}
        </section>
      </Shell>
    );
  }

  const { details } = phase;
  const { client, workspace, user, agent } = details;
  const connectors = details.connectors ?? [];
  const hasAccount = hasUsableAccount(details);
  const needsAction = connectors.some((connector) => connector.state !== 'connected');
  // Back from a provider's sign-in, for a connector this gateway lists.
  const returned = connectReturn
    ? connectors.find((connector) => connector.connector_id === connectReturn.connector)
    : undefined;
  const groups = groupTools(details.tools);
  const usableTools = details.tools.filter((tool) => !tool.blocked);
  const busy = pending !== null;

  return (
    <Shell>
      <section className={card} aria-labelledby="consent-title">
        <div className="flex items-start gap-4 border-b border-gp-muted/60 p-6 sm:p-8">
          <ClientLogo name={client.name} logoUri={client.logo_uri} />
          <div className="min-w-0">
            <h1 id="consent-title" className="break-words text-2xl font-bold leading-tight text-gp-fg-1 sm:text-3xl">
              {client.name} wants to use Gatepoint
            </h1>
            <p className="mt-2 text-sm/relaxed text-gray-400">
              In workspace <span className="font-semibold text-gray-200">{workspace.name}</span>, signed in as{' '}
              <span className="break-all text-gray-200">{user.email}</span>
            </p>
          </div>
        </div>

        <div className="space-y-6 p-6 sm:p-8">
          {connectReturn?.kind === 'connected' && returned?.usable ? (
            <Notice tone="ok" icon={Check}>
              {returned.name} is connected{returned.account ? ` as ${returned.account}` : ''}.
            </Notice>
          ) : null}
          {connectReturn?.kind === 'error' && returned && !returned.usable ? (
            <Notice tone="error" icon={AlertTriangle}>
              {connectErrorCopy(connectReturn.code, returned)}
            </Notice>
          ) : null}

          {connectors.length ? (
            <div className="rounded-xl border border-gp-muted/60 bg-gp-well p-5">
              <h2 className="text-base font-semibold text-gp-fg-1">Your accounts</h2>
              <p className="mt-1.5 text-sm/relaxed text-gray-300">
                {client.name} uses these through Gatepoint. Gatepoint keeps the credentials; {client.name} never sees
                them.
              </p>
              {hasAccount ? null : (
                <div className="mt-4">
                  <Notice tone="info" icon={Info}>
                    <p id="consent-no-accounts-note">
                      {client.name} will connect now, but won't have any tools until you connect an account. You can do
                      that here, or any time in Connections.
                    </p>
                  </Notice>
                </div>
              )}
              <ul className="mt-4 space-y-2" aria-label="Accounts">
                {connectors.map((connector) => (
                  <ConnectorRow
                    key={connector.connector_id}
                    connector={connector}
                    clientName={client.name}
                    busy={busy}
                    onConnect={() => connect(connector)}
                  />
                ))}
              </ul>
              {needsAction ? (
                <button
                  type="button"
                  className={cx(button('ghost'), focusRing, 'mt-3')}
                  onClick={() => reload('refresh')}
                  disabled={busy}
                >
                  {pending === 'refresh' ? <Spinner /> : <RefreshCw aria-hidden="true" />}I connected it, check again
                </button>
              ) : null}
            </div>
          ) : null}

          <div>
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
              What {client.name} could do
            </h2>
            {groups.length === 0 ? (
              <p className="mt-3 text-sm/relaxed text-gray-300">
                No tools are set up for this app yet. You can allow it now and choose what it may do in Permissions.
              </p>
            ) : (
              <div className="mt-3 space-y-4">
                {groups.map((group) => (
                  <div key={group.connector}>
                    <h3 className="mb-2 text-sm font-semibold text-gray-200">{group.connector}</h3>
                    <ul className="space-y-2" aria-label={`${group.connector} tools`}>
                      {group.lines.map((line) => {
                        const Icon = TONE_ICON[line.tone];
                        return (
                          <li
                            key={line.key}
                            className="flex items-start gap-3 rounded-xl border border-gp-muted/60 bg-gp-well px-4 py-3"
                          >
                            <span
                              className={cx(
                                'mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border',
                                toneClasses[line.tone],
                              )}
                            >
                              <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                              <span className="sr-only">{TONE_LABEL[line.tone]}:</span>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm/relaxed text-gp-fg-1">{line.text}</span>
                              {line.detail ? (
                                <span className="block text-xs/relaxed text-gray-400">{line.detail}</span>
                              ) : null}
                              {line.setup ? (
                                <span className="block text-xs/relaxed text-gp-ask">{line.setup}</span>
                              ) : null}
                              {line.limits.length ? (
                                <ul className="mt-1 space-y-0.5" aria-label="Limits">
                                  {line.limits.map((limit) => (
                                    <li key={limit} className="text-xs/relaxed text-gray-300">
                                      {limit}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </span>
                            <span className="shrink-0 rounded-md border border-gp-muted/60 px-1.5 py-px font-mono text-[11px] text-gray-400">
                              {line.risk}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
                {usableTools.length === 0 ? (
                  <p className="text-sm/relaxed text-gray-400">
                    Nothing is allowed yet. You can allow the app now and change its rules in Permissions.
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <div className="space-y-3">
            {client.loopback_redirect ? (
              <Notice tone="warn" icon={Laptop}>
                This app runs on your own computer ({client.redirect_host}). Only allow it if you just started
                connecting it yourself.
              </Notice>
            ) : null}
            <Notice tone="info" icon={client.client_id_host ? ShieldCheck : Info}>
              <p>
                {client.client_id_host
                  ? `This app's details are published by ${client.client_id_host}.`
                  : `The name "${client.name}" comes from the app itself; Gatepoint has not checked it.`}{' '}
                After you choose, you go back to{' '}
                <span className="font-semibold text-gp-fg-1">{client.redirect_host}</span>.
              </p>
              <p className="mt-1 text-gray-400">
                {agent.exists
                  ? `You allowed this app before. It keeps its rules as "${agent.name}".`
                  : `It appears in Gatepoint as "${agent.name}". You can change what it can do, or disconnect it, at any time.`}
              </p>
            </Notice>
          </div>
        </div>

        <div className="flex flex-col-reverse gap-3 border-t border-gp-muted/60 p-6 sm:flex-row sm:items-center sm:justify-end sm:p-8">
          <button
            type="button"
            className={cx(button('default'), focusRing, 'h-11 sm:h-[38px]')}
            onClick={() => void decide('deny')}
            disabled={busy}
          >
            {pending === 'deny' ? <Spinner /> : null}
            Deny
          </button>
          <button
            type="button"
            className={cx(
              button('primary'),
              focusRing,
              'h-11 disabled:cursor-not-allowed disabled:bg-gp-disabled disabled:text-gp-fg-1/60 sm:h-[38px]',
            )}
            onClick={() => void decide('approve')}
            disabled={busy}
            aria-describedby={hasAccount ? undefined : 'consent-no-accounts-note'}
          >
            {pending === 'approve' ? <Spinner /> : null}
            Allow
          </button>
        </div>
      </section>

      <p className="mt-4 text-center text-xs text-gray-500">
        Not the right account?{' '}
        <button
          type="button"
          className={cx('text-gp-primary underline-offset-2 hover:text-gp-highlight hover:underline', focusRing)}
          onClick={() => void switchAccount()}
        >
          Sign out
        </button>{' '}
        and connect again from {client.name}.
      </p>
      {switchFailed ? (
        <p role="alert" className="mt-2 text-center text-xs text-gp-block">
          Could not sign out. You are still signed in. Try again.
        </p>
      ) : null}
    </Shell>
  );
};

/**
 * /connect/consent?request=<id>. Each request gets its own state (keyed by its id), so opening another
 * request in the same tab never shows the previous app, workspace or Allow button while it loads.
 */
const ConsentPage: React.FC = () => {
  const [params] = useSearchParams();
  const requestId = params.get('request')?.trim() || '';
  return <ConsentView key={requestId} />;
};

export default ConsentPage;
