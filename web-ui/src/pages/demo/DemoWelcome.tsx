// /demo#invite=<secret>: the hosted demo's welcome screen (gateway DEMO_MODE). Opening the link
// only shows this page; nothing is redeemed until the visitor picks Claude or ChatGPT, so link
// previews and prefetches (which never run this page's buttons, and never see the fragment) cannot
// use the invitation. Picking one redeems it for this browser, which signs the browser in to its
// own demo workspace, then moves on to the guide (/demo/setup) for the chosen assistant.
//
// Without a fragment (a refresh after the link was redeemed, which removes it from the address
// bar), a signed-in visitor resumes their demo; anyone else is told to open their invitation link.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Loader2, Mail, ShieldCheck } from 'lucide-react';

import GatepointBrand from '../../components/ui/GatepointBrand';
import { useAuth } from '../../context/AuthContext';
import { button, card, cardPad, cx } from '../../app/ui/styles';
import {
  DemoApiError,
  browserKey,
  demoApi,
  invitationFromHash,
  type DemoClient,
  type InvitationStatus,
} from '../../services/demoApi';
import { hasPortalSession } from '../../utils/adminToken';
import { DEMO_SETUP_PATH } from '../../app/pages/demo/demoCopy';

const DEMO_PATH = '/demo';

const CLIENT_LABEL: Record<DemoClient, string> = { claude: 'Claude', chatgpt: 'ChatGPT' };

/** Where a signed-in visitor goes next: the guide, with the assistant they picked. */
const connectPathFor = (client: DemoClient) => `${DEMO_SETUP_PATH}?client=${client}`;

type Problem = { title: string; message: string };

type Phase =
  | { kind: 'loading' }
  | { kind: 'choose'; status: InvitationStatus }
  | { kind: 'resume'; client: DemoClient }
  | { kind: 'redeeming'; client: DemoClient }
  | { kind: 'problem'; problem: Problem; retry?: boolean }
  | { kind: 'no_invitation' };

const PROBLEMS: Record<string, Problem> = {
  invitation_not_found: {
    title: 'This link does not work',
    message: 'Check that you opened the whole link from your invitation, or ask the presenter for a new one.',
  },
  invitation_expired: {
    title: 'This invitation has expired',
    message: 'It was not used in time. Ask the presenter for a new invitation.',
  },
  demo_ended: {
    title: 'This demo has ended',
    message: 'Ask the presenter for a new invitation to try it again.',
  },
  invitation_used: {
    title: 'This invitation is already in use',
    message:
      'It was opened in another browser. Continue in the browser where you first started, or ask the presenter for a new invitation.',
  },
};

function problemFor(error: unknown): { problem: Problem; retry: boolean } {
  if (error instanceof DemoApiError && PROBLEMS[error.code]) return { problem: PROBLEMS[error.code], retry: false };
  return {
    problem: {
      title: 'Something went wrong',
      message: error instanceof DemoApiError ? error.message : 'Gatepoint could not be reached. Try again.',
    },
    retry: true,
  };
}

const PROBLEM_FOR_STATE: Partial<Record<InvitationStatus['state'], Problem>> = {
  claimed_elsewhere: PROBLEMS.invitation_used,
  expired: PROBLEMS.invitation_expired,
  ended: PROBLEMS.demo_ended,
};

const Spinner = () => <Loader2 aria-hidden="true" className="h-4 w-4 motion-safe:animate-spin" />;

const Frame: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="relative min-h-screen bg-gp-background text-gp-fg-1">
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gp-grid bg-[length:120px_120px]" />
    <main className="relative z-10 mx-auto flex min-h-screen w-full max-w-xl flex-col px-4 py-8 sm:py-14">
      <div className="mb-8">
        <GatepointBrand compact />
      </div>
      {children}
    </main>
  </div>
);

const DemoWelcome: React.FC = () => {
  const navigate = useNavigate();
  const { setSession } = useAuth();
  // Read once: the fragment is removed from the address bar after redemption.
  const [invitation] = useState(() => invitationFromHash(window.location.hash));
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const redeeming = useRef(false);

  // What to show for the link (or, without one, whether a signed-in visitor goes back to their demo).
  const resolve = useCallback(async (): Promise<Phase | null> => {
    if (!invitation) {
      if (!hasPortalSession()) return { kind: 'no_invitation' };
      try {
        const current = await demoApi.current();
        navigate(connectPathFor(current.client ?? 'claude'), { replace: true });
        return null;
      } catch {
        return { kind: 'no_invitation' };
      }
    }
    try {
      const status = await demoApi.status(invitation, browserKey());
      if (status.state === 'ready') return { kind: 'choose', status };
      if (status.state === 'claimed_here') return { kind: 'resume', client: status.client ?? 'claude' };
      return { kind: 'problem', problem: PROBLEM_FOR_STATE[status.state] ?? PROBLEMS.demo_ended };
    } catch (error) {
      return { kind: 'problem', ...problemFor(error) };
    }
  }, [invitation, navigate]);

  const show = (next: Phase | null) => {
    if (next) setPhase(next);
  };

  useEffect(() => {
    let current = true;
    void resolve().then((next) => {
      if (current && next) setPhase(next);
    });
    return () => {
      current = false;
    };
  }, [resolve]);

  const load = () => {
    setPhase({ kind: 'loading' });
    void resolve().then(show);
  };

  const start = async (client: DemoClient) => {
    if (!invitation || redeeming.current) return;
    redeeming.current = true;
    setPhase({ kind: 'redeeming', client });
    try {
      const demo = await demoApi.redeem(invitation, browserKey(), client);
      setSession({ tenantId: demo.tenant_id, tenantName: demo.tenant_name, email: demo.email, name: demo.name });
      // The secret has done its job: keep it out of the address bar, history and any copied URL.
      window.history.replaceState(window.history.state, '', DEMO_PATH);
      navigate(connectPathFor(demo.client), { replace: true });
    } catch (error) {
      setPhase({ kind: 'problem', ...problemFor(error) });
    } finally {
      redeeming.current = false;
    }
  };

  if (phase.kind === 'loading') {
    return (
      <Frame>
        <p role="status" className="flex items-center gap-2 text-sm text-gray-400">
          <Spinner /> Opening your invitation…
        </p>
      </Frame>
    );
  }

  if (phase.kind === 'no_invitation') {
    return (
      <Frame>
        <section className={cx(card, cardPad)}>
          <h1 className="text-xl font-semibold">Open your invitation link</h1>
          <p className="mt-2 text-sm text-gray-300">
            The Gatepoint demo starts from the invitation link the presenter sent you. Open that link in this browser.
          </p>
        </section>
      </Frame>
    );
  }

  if (phase.kind === 'problem') {
    return (
      <Frame>
        <section role="alert" className={cx(card, cardPad)}>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-gp-ask" />
            {phase.problem.title}
          </h1>
          <p className="mt-2 text-sm text-gray-300">{phase.problem.message}</p>
          {phase.retry && (
            <button type="button" className={cx(button('default'), 'mt-5')} onClick={() => void load()}>
              Try again
            </button>
          )}
        </section>
      </Frame>
    );
  }

  if (phase.kind === 'resume') {
    return (
      <Frame>
        <section className={cx(card, cardPad)}>
          <h1 className="text-xl font-semibold">Welcome back</h1>
          <p className="mt-2 text-sm text-gray-300">
            You already started this demo in this browser with {CLIENT_LABEL[phase.client]}.
          </p>
          <button type="button" className={cx(button('primary'), 'mt-5')} onClick={() => void start(phase.client)}>
            Continue the demo
          </button>
        </section>
      </Frame>
    );
  }

  const busy = phase.kind === 'redeeming' ? phase.client : null;
  const hours = phase.kind === 'choose' ? phase.status.demo_hours : null;
  return (
    <Frame>
      <section className={cx(card, cardPad)} aria-labelledby="demo-title">
        <p className="text-xs font-semibold uppercase tracking-wide text-gp-primary">You are invited</p>
        <h1 id="demo-title" className="mt-1 text-2xl font-semibold leading-tight">
          Try Gatepoint with your own AI assistant
        </h1>
        <p className="mt-3 text-sm text-gray-300">
          Gatepoint sits between an AI assistant and your email, and asks you before anything leaves. In this demo you
          connect Claude or ChatGPT to a sample inbox, ask it to forward an invoice, and decide whether it goes.
        </p>
        <ul className="mt-4 space-y-2 text-sm text-gray-300">
          <li className="flex gap-2">
            <Mail aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gp-primary" />
            The inbox is simulated: no Google account, and nothing is really sent.
          </li>
          <li className="flex gap-2">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-gp-primary" />
            You need a Claude or ChatGPT account that can add a custom connector. Nothing to install, no password.
          </li>
        </ul>
        <div className="mt-6 grid gap-3 sm:grid-cols-2">
          {(['claude', 'chatgpt'] as const).map((client) => (
            <button
              key={client}
              type="button"
              className={button(client === 'claude' ? 'primary' : 'default')}
              disabled={busy !== null}
              aria-busy={busy === client}
              onClick={() => void start(client)}
            >
              {busy === client && <Spinner />}
              Try with {CLIENT_LABEL[client]}
            </button>
          ))}
        </div>
        <p className="mt-4 text-xs text-gray-500">
          Open it in the browser you use for Claude or ChatGPT: the link is for you only and works in the first browser
          that starts it.
          {hours ? ` Your demo workspace lasts ${hours} hours.` : ''}
        </p>
      </section>
    </Frame>
  );
};

export default DemoWelcome;
