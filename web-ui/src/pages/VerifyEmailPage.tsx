// /verify-email#token=<secret>: the link emailed at sign-up. With the password the account was created
// with, it confirms the address and signs in, then goes where sign-up was headed (e.g. back to the
// consent screen). The token is in the fragment (never sent to a server by the browser) and is
// dropped from the address bar once read.
import React, { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AuthApiError, authApi, emailTokenFromHash } from '../services/authApi';
import { LOGIN_PATH, safeReturnTo } from '../utils/returnTo';

const field =
  'w-full rounded-xl border border-gp-muted/60 bg-gp-field px-4 py-3 text-gp-fg-1 placeholder-gray-500 focus:border-gp-primary/60 focus:outline-none focus:ring-2 focus:ring-gp-primary/25';
const primary =
  'w-full rounded-xl bg-gp-primary px-4 py-3 font-semibold text-gp-on-primary hover:bg-gp-primary-hover disabled:cursor-not-allowed disabled:bg-gp-disabled';

/** Asks for a new confirmation link. The gateway answers the same whether or not it sent one. */
const ResendLinkForm: React.FC = () => {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState('sending');
    try {
      await authApi.resendVerification(email.trim());
      setState('sent');
    } catch {
      setState('failed');
    }
  };

  if (state === 'sent') {
    return (
      <p role="status" className="text-gray-300">
        If {email.trim()} has an account that is not confirmed yet, a new link is on its way.
      </p>
    );
  }
  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)}>
      <label className="block text-sm text-gray-300">
        Email
        <input
          className={`${field} mt-2`}
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <button type="submit" className={primary} disabled={state === 'sending' || email.trim() === ''}>
        {state === 'sending' ? 'Sending…' : 'Send a new link'}
      </button>
      {state === 'failed' ? (
        <p role="alert" className="text-sm text-gp-block">
          Could not send a new link. Try again in a minute.
        </p>
      ) : null}
    </form>
  );
};

const VerifyEmailPage: React.FC = () => {
  const { setSession } = useAuth();
  const navigate = useNavigate();
  const [token] = useState(() => emailTokenFromHash(window.location.hash));
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  // A wrong password leaves the link usable; any other refusal means it no longer works.
  const [error, setError] = useState<{ message: string; linkWorks: boolean } | null>(null);

  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [token]);

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (!token) return;
    setBusy(true);
    setError(null);
    try {
      const response = await authApi.verifyEmail(token, password);
      setSession({
        tenantId: response.tenant_id,
        tenantName: response.tenant_name,
        email: response.email,
        name: response.name,
      });
      navigate(safeReturnTo(response.return_to) ?? LOGIN_PATH, { replace: true });
    } catch (e) {
      setError({
        message: e instanceof Error ? e.message : 'This link does not work.',
        linkWorks: e instanceof AuthApiError && e.code === 'invalid_credentials',
      });
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode;
  if (token && (!error || error.linkWorks)) {
    body = (
      <form className="space-y-4" onSubmit={(event) => void confirm(event)}>
        <p className="text-gray-300">
          Enter the password you chose when you signed up to confirm your address and sign in.
        </p>
        <label className="block text-sm text-gray-300">
          Password
          <input
            className={`${field} mt-2`}
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button type="submit" className={primary} disabled={busy || password.length < 8}>
          {busy ? 'Confirming…' : 'Confirm and sign in'}
        </button>
        {error ? (
          <p role="alert" className="text-sm text-gp-block">
            {error.message}
          </p>
        ) : null}
        <p className="text-sm text-gray-400">
          Forgot it?{' '}
          <Link className="text-gp-link underline-offset-4 hover:underline" to="/reset-password">
            Choose a new password
          </Link>
          , which confirms your address too.
        </p>
      </form>
    );
  } else {
    body = (
      <>
        <p className="text-gray-300">
          {error?.message ?? 'This page needs the link from the email we sent you.'} Enter your email to get a new link.
        </p>
        <ResendLinkForm />
        <p className="text-sm text-gray-400">
          Already confirmed?{' '}
          <Link className="text-gp-link underline-offset-4 hover:underline" to={LOGIN_PATH}>
            Sign in
          </Link>
        </p>
      </>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gp-background px-4 text-gp-fg-1">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-gp-muted/40 bg-gp-card p-8">
        <h1 className="text-2xl font-semibold">Confirm your email address</h1>
        {body}
      </div>
    </main>
  );
};

export default VerifyEmailPage;
