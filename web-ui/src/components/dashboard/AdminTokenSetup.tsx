import React, { FormEvent, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AuthSession } from '../../context/AuthContext';
import {
  AuthApiError,
  authApi,
  isVerificationSent,
  type PortalAuthResponse,
  type SignupInvitation,
  type VerificationSent,
} from '../../services/authApi';
import CheckEmail from '../auth/CheckEmail';
import { cx } from '../../ui';
import { PORTAL_STORAGE_KEYS } from '../../utils/portalStorage';

export type AdminAuthSession = AuthSession & { returnTo?: string };

type AdminTokenSetupProps = {
  /** Called once the gateway has signed someone in; the caller stores the session. */
  onAuthSuccess: (session: AdminAuthSession) => void;
  /** Sent with sign-in or sign-up; the gateway echoes it back (as returnTo) when it is safe. */
  returnTo?: string;
  /** Replaces the default description, e.g. "finish connecting your app". */
  notice?: string;
  /** Shown above the email forms, followed by an "or" divider (e.g. "Continue with Google"). */
  alternateSignIn?: React.ReactNode;
  /** An error to show when the page opens (e.g. a failed Google sign-in). */
  initialError?: string;
  /**
   * An operator's sign-up invitation: the page opens on sign-up, fills in (and locks) the address it
   * was issued for, and sends the secret with the form.
   */
  signupInvitation?: SignupInvitation;
};

type AuthMode = 'login' | 'signup';

const labelClass = 'block text-sm font-medium text-gray-300 mb-2';
const inputClass =
  'w-full rounded-xl border border-gp-muted/60 bg-gp-field px-4 py-3 text-gp-fg-1 placeholder-gray-500 transition focus:border-gp-primary/60 focus:outline-none focus:ring-2 focus:ring-gp-primary/25';
const submitClass =
  'w-full rounded-xl bg-gp-primary px-4 py-3 font-semibold text-gp-on-primary transition-all hover:-translate-y-0.5 hover:bg-gp-primary-hover disabled:translate-y-0 disabled:bg-gp-disabled disabled:text-gp-fg-1/60 disabled:cursor-not-allowed';
const modeClass = (selected: boolean) =>
  cx(
    'rounded-full px-4 py-2 text-sm font-medium transition-colors',
    selected
      ? 'bg-gp-primary text-gp-on-primary shadow-[0_20px_45px_-25px_rgba(58,140,255,0.6)]'
      : 'text-gray-300 hover:text-gp-fg-1',
  );

const AdminTokenSetup: React.FC<AdminTokenSetupProps> = ({
  onAuthSuccess,
  returnTo,
  notice,
  alternateSignIn,
  initialError,
  signupInvitation,
}) => {
  const [mode, setMode] = useState<AuthMode>(signupInvitation ? 'signup' : 'login');
  const [loginForm, setLoginForm] = useState(() => ({
    email: window.localStorage.getItem(PORTAL_STORAGE_KEYS.email) ?? '',
    password: '',
  }));
  const [signupForm, setSignupForm] = useState({
    tenantName: '',
    email: signupInvitation?.email ?? '',
    password: '',
    name: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(initialError ?? '');
  const [success, setSuccess] = useState('');
  // The address a confirmation link was sent to: after a sign-up, or a sign-in refused until it is confirmed.
  const [checkEmail, setCheckEmail] = useState<string | null>(null);

  const canSubmit =
    mode === 'login'
      ? loginForm.email.trim().length > 0 && loginForm.password.trim().length > 0
      : signupForm.tenantName.trim().length > 0 &&
        signupForm.email.trim().length > 0 &&
        signupForm.password.trim().length >= 8;

  const submit = async (
    event: FormEvent,
    request: () => Promise<PortalAuthResponse | VerificationSent>,
    welcome: (tenantName: string) => string,
    fallbackError: string,
  ) => {
    event.preventDefault();
    if (!canSubmit || isSubmitting) return;
    setIsSubmitting(true);
    setError('');
    setSuccess('');
    try {
      const response = await request();
      if (isVerificationSent(response)) {
        setCheckEmail(response.email);
        return;
      }
      setSuccess(welcome(response.tenant_name));
      onAuthSuccess({
        tenantId: response.tenant_id,
        tenantName: response.tenant_name,
        email: response.email,
        name: response.name,
        returnTo: response.return_to,
      });
    } catch (err) {
      if (err instanceof AuthApiError && err.code === 'email_not_verified') {
        setCheckEmail(loginForm.email.trim());
        return;
      }
      setError(err instanceof Error ? err.message : fallbackError);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = (event: FormEvent) =>
    submit(
      event,
      () => authApi.login({ email: loginForm.email.trim(), password: loginForm.password, returnTo }),
      (tenantName) => `Signed in to ${tenantName}`,
      'Unable to sign in. Please try again.',
    );

  const handleSignupSubmit = (event: FormEvent) =>
    submit(
      event,
      () =>
        authApi.signup({
          tenantName: signupForm.tenantName.trim(),
          email: signupForm.email.trim(),
          password: signupForm.password,
          name: signupForm.name.trim() || undefined,
          returnTo,
          invitation: signupInvitation?.secret,
        }),
      (tenantName) => `Welcome to ${tenantName}! Your workspace is ready.`,
      'Unable to create your workspace.',
    );

  const toggleMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setCheckEmail(null);
    setError('');
    setSuccess('');
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gp-background px-4 py-10 text-gp-fg-1">
      <div className="w-full max-w-2xl rounded-3xl border border-gp-neutral-border bg-gp-card/90 p-8 shadow-[0_35px_90px_-60px_rgba(0,0,0,0.75)] md:p-10">
        <div className="mb-8 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-2xl font-bold text-gp-fg-1">Sign up or log in</h2>
            <p className="text-gray-400 mt-1">
              {notice ?? 'Access your Gatepoint workspace to manage agents, issue API keys, and approve tool calls.'}
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-gp-neutral-border bg-gp-track p-1">
            <button type="button" onClick={() => toggleMode('login')} className={modeClass(mode === 'login')}>
              Sign in
            </button>
            <button type="button" onClick={() => toggleMode('signup')} className={modeClass(mode === 'signup')}>
              Create tenant
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-6 rounded-lg border border-red-500/50 bg-red-500/10 px-4 py-3 text-sm text-red-200">
            {error}
          </div>
        )}

        {success && (
          <div className="mb-6 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
            {success}
          </div>
        )}

        {checkEmail ? (
          <CheckEmail email={checkEmail} returnTo={returnTo} />
        ) : alternateSignIn ? (
          <>
            {alternateSignIn}
            <div className="my-6 flex items-center gap-3 text-xs uppercase tracking-wide text-gray-500">
              <span className="h-px flex-1 bg-gp-neutral-border" aria-hidden="true" />
              or use email
              <span className="h-px flex-1 bg-gp-neutral-border" aria-hidden="true" />
            </div>
          </>
        ) : null}

        {checkEmail ? null : mode === 'login' ? (
          <form onSubmit={handleLoginSubmit} className="space-y-5">
            <div>
              <label htmlFor="email" className={labelClass}>
                Email
              </label>
              <input
                id="email"
                type="email"
                name="email"
                value={loginForm.email}
                onChange={(event) => setLoginForm((prev) => ({ ...prev, email: event.target.value }))}
                placeholder="you@example.com"
                autoComplete="email"
                className={inputClass}
                required
              />
            </div>

            <div>
              <label htmlFor="password" className={labelClass}>
                Password
              </label>
              <input
                id="password"
                type="password"
                name="password"
                value={loginForm.password}
                onChange={(event) => setLoginForm((prev) => ({ ...prev, password: event.target.value }))}
                placeholder="Enter your password"
                autoComplete="current-password"
                className={inputClass}
                required
              />
              <Link
                to="/reset-password"
                className="mt-2 inline-block text-sm text-gp-link underline-offset-4 hover:underline"
              >
                Forgot your password?
              </Link>
            </div>

            <button type="submit" disabled={!canSubmit || isSubmitting} className={submitClass}>
              {isSubmitting ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleSignupSubmit} className="space-y-5">
            {signupInvitation ? (
              <p className="rounded-lg border border-gp-primary/40 bg-gp-primary/10 px-4 py-3 text-sm text-gray-200">
                {signupInvitation.email
                  ? `You were invited as ${signupInvitation.email}. The link works once.`
                  : 'You were invited. Sign up with the email address the invitation was sent to; the link works once.'}
              </p>
            ) : null}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="col-span-1 md:col-span-2">
                <label htmlFor="tenantName" className={labelClass}>
                  Tenant name
                </label>
                <input
                  id="tenantName"
                  name="tenantName"
                  value={signupForm.tenantName}
                  onChange={(event) => setSignupForm((prev) => ({ ...prev, tenantName: event.target.value }))}
                  placeholder="Acme Support"
                  className={inputClass}
                  required
                />
                <p className="mt-2 text-xs text-gray-500">We'll create a unique workspace ID for you automatically.</p>
              </div>

              <div>
                <label htmlFor="ownerName" className={labelClass}>
                  Your name (optional)
                </label>
                <input
                  id="ownerName"
                  name="ownerName"
                  value={signupForm.name}
                  onChange={(event) => setSignupForm((prev) => ({ ...prev, name: event.target.value }))}
                  placeholder="Ada Lovelace"
                  className={inputClass}
                />
              </div>
            </div>

            <div>
              <label htmlFor="signupEmail" className={labelClass}>
                Email
              </label>
              <input
                id="signupEmail"
                type="email"
                name="signupEmail"
                value={signupForm.email}
                onChange={(event) => setSignupForm((prev) => ({ ...prev, email: event.target.value }))}
                // The invitation works only for the address it was issued for.
                readOnly={Boolean(signupInvitation?.email)}
                aria-readonly={Boolean(signupInvitation?.email)}
                placeholder="founder@acme.com"
                autoComplete="email"
                className={inputClass}
                required
              />
            </div>

            <div>
              <label htmlFor="signupPassword" className={labelClass}>
                Password
              </label>
              <input
                id="signupPassword"
                type="password"
                name="signupPassword"
                value={signupForm.password}
                onChange={(event) => setSignupForm((prev) => ({ ...prev, password: event.target.value }))}
                placeholder="Create a password (min. 8 characters)"
                autoComplete="new-password"
                className={inputClass}
                required
              />
            </div>

            <button type="submit" disabled={!canSubmit || isSubmitting} className={submitClass}>
              {isSubmitting ? 'Creating tenant…' : 'Create workspace'}
            </button>
            <p className="text-xs text-gray-500">
              After signup, you can manage agents and invite teammates from the dashboard.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};

export default AdminTokenSetup;
