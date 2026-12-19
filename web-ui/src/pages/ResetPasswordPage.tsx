// /reset-password: asking for a link to choose a new password, and (with #token=<secret>, the emailed
// link) choosing it. The token is in the fragment, never sent to a server by the browser, and is
// dropped from the address bar once read. Choosing a password signs out every session, so the page
// then sends the person to sign in.
import React, { FormEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { authApi, emailTokenFromHash } from '../services/authApi';
import { LOGIN_PATH } from '../utils/returnTo';

const field =
  'w-full rounded-xl border border-gp-muted/60 bg-gp-field px-4 py-3 text-gp-fg-1 placeholder-gray-500 focus:border-gp-primary/60 focus:outline-none focus:ring-2 focus:ring-gp-primary/25';
const primary =
  'w-full rounded-xl bg-gp-primary px-4 py-3 font-semibold text-gp-on-primary hover:bg-gp-primary-hover disabled:cursor-not-allowed disabled:bg-gp-disabled';
const link = 'text-gp-link underline-offset-4 hover:underline';

type State = { kind: 'idle' } | { kind: 'busy' } | { kind: 'done' } | { kind: 'failed'; message: string };

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Try again.');

const RequestLinkForm: React.FC = () => {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ kind: 'busy' });
    try {
      await authApi.requestPasswordReset(email.trim());
      setState({ kind: 'done' });
    } catch (e) {
      setState({ kind: 'failed', message: errorText(e) });
    }
  };

  if (state.kind === 'done') {
    return (
      <p role="status" className="text-gray-300">
        If {email.trim()} has a Gatepoint account, we sent it a link to choose a new password. It works once and expires
        in 30 minutes.
      </p>
    );
  }
  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)}>
      <p className="text-gray-300">
        Enter the email you sign in with, and we will send you a link to choose a new password.
      </p>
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
      <button type="submit" className={primary} disabled={state.kind === 'busy' || email.trim() === ''}>
        {state.kind === 'busy' ? 'Sending…' : 'Send the link'}
      </button>
      {state.kind === 'failed' ? (
        <p role="alert" className="text-sm text-gp-block">
          {state.message}
        </p>
      ) : null}
    </form>
  );
};

const NewPasswordForm: React.FC<{ token: string }> = ({ token }) => {
  const [password, setPassword] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setState({ kind: 'busy' });
    try {
      await authApi.resetPassword(token, password);
      setState({ kind: 'done' });
    } catch (e) {
      setState({ kind: 'failed', message: errorText(e) });
    }
  };

  if (state.kind === 'done') {
    return (
      <p role="status" className="text-gray-300">
        Your password was changed, and every session was signed out.{' '}
        <Link className={link} to={LOGIN_PATH}>
          Sign in
        </Link>{' '}
        with the new one.
      </p>
    );
  }
  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)}>
      <label className="block text-sm text-gray-300">
        New password
        <input
          className={`${field} mt-2`}
          type="password"
          minLength={8}
          maxLength={128}
          required
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </label>
      <button type="submit" className={primary} disabled={state.kind === 'busy' || password.length < 8}>
        {state.kind === 'busy' ? 'Saving…' : 'Set the new password'}
      </button>
      {state.kind === 'failed' ? (
        <p role="alert" className="text-sm text-gp-block">
          {state.message}{' '}
          <Link className={link} to="/reset-password" reloadDocument>
            Ask for a new link
          </Link>
        </p>
      ) : null}
    </form>
  );
};

const ResetPasswordPage: React.FC = () => {
  const [token] = useState(() => emailTokenFromHash(window.location.hash));

  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [token]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-gp-background px-4 text-gp-fg-1">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-gp-muted/40 bg-gp-card p-8">
        <h1 className="text-2xl font-semibold">{token ? 'Choose a new password' : 'Reset your password'}</h1>
        {token ? <NewPasswordForm token={token} /> : <RequestLinkForm />}
        <p className="text-sm text-gray-400">
          Remembered it?{' '}
          <Link className={link} to={LOGIN_PATH}>
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
};

export default ResetPasswordPage;
