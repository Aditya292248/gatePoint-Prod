// /join#workspace_invite=<secret>&email=<address>: opening an admin's invitation to a workspace.
// The secret is in the fragment (never sent to a server by the browser); it is read once, dropped
// from the address bar and kept for this tab, so signing in first and coming back still has it.
// - Signed in: "Join <workspace>" accepts it for the signed-in account (the gateway checks the
//   address is the invited one) and switches to that workspace.
// - Signed out: a password sign-up that joins the workspace instead of creating one, or "Sign in"
//   (which comes back here). On a gateway that sends email, the new account confirms its address
//   from the emailed link first, which then signs it in to the workspace.
import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import CheckEmail from '../components/auth/CheckEmail';
import { useAuth } from '../context/AuthContext';
import { isVerificationSent, rememberedSignupInvitation, type VerificationSent } from '../services/authApi';
import {
  ROLE_LABELS,
  acceptInvite,
  lookupInvite,
  signUpWithInvite,
  workspaceInviteFromHash,
  type InviteLookup,
  type JoinedWorkspace,
} from '../app/data/people';

const STORAGE_KEY = 'gatepoint.workspaceInvite';

function rememberedInvite(): string | undefined {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function remember(secret: string | undefined): void {
  try {
    if (secret) window.sessionStorage.setItem(STORAGE_KEY, secret);
    else window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage blocked: the invitation still works until the page is reloaded.
  }
}

const field =
  'w-full rounded-xl border border-gp-muted/60 bg-gp-field px-4 py-3 text-gp-fg-1 placeholder-gray-500 focus:border-gp-primary/60 focus:outline-none focus:ring-2 focus:ring-gp-primary/25';
const primary =
  'w-full rounded-xl bg-gp-primary px-4 py-3 font-semibold text-gp-on-primary hover:bg-gp-primary-hover disabled:cursor-not-allowed disabled:bg-gp-disabled';

const JoinWorkspacePage: React.FC = () => {
  const { isAuthenticated, loading, user, setSession } = useAuth();
  const navigate = useNavigate();
  const [secret] = useState(() => workspaceInviteFromHash(window.location.hash)?.secret ?? rememberedInvite());
  const [invite, setInvite] = useState<InviteLookup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [checkEmail, setCheckEmail] = useState<string | null>(null);

  useEffect(() => {
    if (!workspaceInviteFromHash(window.location.hash)) return;
    remember(secret);
    window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [secret]);

  useEffect(() => {
    if (!secret) return;
    lookupInvite(secret).then(setInvite, (e: unknown) => {
      // A used, expired or revoked link never works again: forget it for this tab.
      remember(undefined);
      setError(e instanceof Error ? e.message : 'This invitation link does not work.');
    });
  }, [secret]);

  const joined = (workspace: JoinedWorkspace) => {
    remember(undefined);
    setSession({ tenantId: workspace.tenantId, tenantName: workspace.tenantName, email: workspace.email });
    navigate('/my-permissions', { replace: true });
  };

  const run = async (work: () => Promise<JoinedWorkspace | VerificationSent>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      if (isVerificationSent(result)) {
        // Kept for this tab: the same answer comes for an address that already has an account,
        // whose owner signs in and comes back here to accept.
        setCheckEmail(result.email);
        return;
      }
      joined(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not join. Try again.');
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (checkEmail) {
    body = <CheckEmail email={checkEmail} />;
  } else if (!secret) {
    body = <p className="text-gray-300">This page needs the invitation link your admin sent you.</p>;
  } else if (!invite) {
    body = error ? null : <p className="text-gray-400">Checking the invitation…</p>;
  } else if (loading) {
    body = null;
  } else if (isAuthenticated) {
    body = (
      <div className="space-y-4">
        <p className="text-gray-300">
          You are signed in as {user?.email}. The invitation is for {invite.email}.
        </p>
        <button type="button" className={primary} disabled={busy} onClick={() => void run(() => acceptInvite(secret))}>
          Join {invite.tenantName}
        </button>
      </div>
    );
  } else {
    body = (
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void run(() =>
            signUpWithInvite({
              secret,
              email: invite.email,
              password,
              name,
              signupInvitation: rememberedSignupInvitation()?.secret,
            }),
          );
        }}
      >
        <label className="block text-sm text-gray-300">
          Email
          <input className={`${field} mt-2`} value={invite.email} readOnly aria-readonly />
        </label>
        <label className="block text-sm text-gray-300">
          Your name (optional)
          <input className={`${field} mt-2`} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="block text-sm text-gray-300">
          Password
          <input
            className={`${field} mt-2`}
            type="password"
            minLength={8}
            required
            autoComplete="new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button type="submit" className={primary} disabled={busy || password.length < 8}>
          Create account and join
        </button>
        <p className="text-sm text-gray-400">
          Already have an account?{' '}
          <Link className="text-gp-link underline-offset-4 hover:underline" to="/dashboard?return_to=%2Fjoin">
            Sign in
          </Link>{' '}
          and come back to this page.
        </p>
      </form>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gp-background px-4 text-gp-fg-1">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-gp-muted/40 bg-gp-card p-8">
        <h1 className="text-2xl font-semibold">{invite ? `Join ${invite.tenantName}` : 'Join a workspace'}</h1>
        {invite ? (
          <p className="text-gray-300">
            You were invited as {invite.email}, with the {ROLE_LABELS[invite.role]} role. The link works once.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-lg border border-gp-block/40 px-4 py-3 text-sm text-gp-block">
            {error}
          </p>
        ) : null}
        {body}
      </div>
    </main>
  );
};

export default JoinWorkspacePage;
