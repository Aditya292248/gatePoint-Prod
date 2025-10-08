import React, { FormEvent, useMemo, useState } from 'react';
import { authApi } from '../../services/authApi';
import { setAdminTokenCookie } from '../../utils/adminToken';

const isBrowser = typeof window !== 'undefined';

const getLocalStorageValue = (key: string) => {
  if (!isBrowser) {
    return '';
  }

  return window.localStorage.getItem(key) ?? '';
};

type AdminTokenSetupProps = {
  onTokenSet: (token: string) => void;
};

type AuthMode = 'login' | 'signup';

type LoginFormState = {
  tenantId: string;
  email: string;
  password: string;
};

type SignupFormState = {
  tenantName: string;
  tenantId: string;
  email: string;
  password: string;
  name: string;
};

const AdminTokenSetup: React.FC<AdminTokenSetupProps> = ({ onTokenSet }) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [loginForm, setLoginForm] = useState<LoginFormState>(() => ({
    tenantId: getLocalStorageValue('conduit.portalTenantId'),
    email: getLocalStorageValue('conduit.portalEmail'),
    password: '',
  }));
  const [signupForm, setSignupForm] = useState<SignupFormState>({
    tenantName: '',
    tenantId: '',
    email: '',
    password: '',
    name: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const canSubmit = useMemo(() => {
    if (mode === 'login') {
      return (
        loginForm.tenantId.trim().length > 0 &&
        loginForm.email.trim().length > 0 &&
        loginForm.password.trim().length > 0
      );
    }

    return (
      signupForm.tenantName.trim().length > 0 &&
      signupForm.email.trim().length > 0 &&
      signupForm.password.trim().length >= 8
    );
  }, [loginForm, mode, signupForm]);

  const handleLoginSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setError('');
    setSuccess('');

    try {
      const response = await authApi.login({
        tenantId: loginForm.tenantId.trim(),
        email: loginForm.email.trim(),
        password: loginForm.password,
      });

      setAdminTokenCookie(response.session_token);

      if (isBrowser) {
        window.localStorage.setItem('conduit.portalTenantId', response.tenant_id);
        window.localStorage.setItem('conduit.portalEmail', response.email);
        if (response.tenant_name) {
          window.localStorage.setItem('conduit.portalTenantName', response.tenant_name);
        } else {
          window.localStorage.removeItem('conduit.portalTenantName');
        }
      }

      setSuccess(`Signed in to ${response.tenant_name}`);
      onTokenSet(response.session_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignupSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isSubmitting) {
      return;
    }

    setIsSubmitting(true);
    setError('');
    setSuccess('');

    try {
      const response = await authApi.signup({
        tenantName: signupForm.tenantName.trim(),
        tenantId: signupForm.tenantId.trim() || undefined,
        email: signupForm.email.trim(),
        password: signupForm.password,
        name: signupForm.name.trim() || undefined,
      });

      setAdminTokenCookie(response.session_token);

      if (isBrowser) {
        window.localStorage.setItem('conduit.portalTenantId', response.tenant_id);
        window.localStorage.setItem('conduit.portalEmail', response.email);
        if (response.tenant_name) {
          window.localStorage.setItem('conduit.portalTenantName', response.tenant_name);
        } else {
          window.localStorage.removeItem('conduit.portalTenantName');
        }
      }

      setSuccess(`Welcome to ${response.tenant_name}! Your workspace is ready.`);
      onTokenSet(response.session_token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create your workspace.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const toggleMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError('');
    setSuccess('');
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-2xl bg-gray-900 border border-gray-800 rounded-2xl shadow-2xl p-8 md:p-10">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 mb-8">
          <div>
            <h2 className="text-2xl font-bold text-white">Human-in-the-loop Inbox</h2>
            <p className="text-gray-400 mt-1">
              Sign in with your tenant workspace or create a new one to review and approve tool calls.
            </p>
          </div>
          <div className="flex bg-gray-800 rounded-lg p-1">
            <button
              type="button"
              onClick={() => toggleMode('login')}
              className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
                mode === 'login' ? 'bg-purple-600 text-white' : 'text-gray-300 hover:text-white'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => toggleMode('signup')}
              className={`px-4 py-2 text-sm font-medium rounded-md transition-colors ${
                mode === 'signup' ? 'bg-purple-600 text-white' : 'text-gray-300 hover:text-white'
              }`}
            >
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

        {mode === 'login' ? (
          <form onSubmit={handleLoginSubmit} className="space-y-5">
            <div>
              <label htmlFor="tenantId" className="block text-sm font-medium text-gray-300 mb-2">
                Tenant ID
              </label>
              <input
                id="tenantId"
                name="tenantId"
                value={loginForm.tenantId}
                onChange={(event) =>
                  setLoginForm((prev) => ({ ...prev, tenantId: event.target.value }))
                }
                placeholder="acme-support"
                autoComplete="organization"
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <div>
              <label htmlFor="email" className="block text-sm font-medium text-gray-300 mb-2">
                Email
              </label>
              <input
                id="email"
                type="email"
                name="email"
                value={loginForm.email}
                onChange={(event) =>
                  setLoginForm((prev) => ({ ...prev, email: event.target.value }))
                }
                placeholder="you@example.com"
                autoComplete="email"
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-gray-300 mb-2">
                Password
              </label>
              <input
                id="password"
                type="password"
                name="password"
                value={loginForm.password}
                onChange={(event) =>
                  setLoginForm((prev) => ({ ...prev, password: event.target.value }))
                }
                placeholder="Enter your password"
                autoComplete="current-password"
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <button
              type="submit"
              disabled={!canSubmit || isSubmitting}
              className="w-full px-4 py-3 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg text-white font-semibold transition-colors"
            >
              {isSubmitting ? 'Signing in…' : 'Access inbox'}
            </button>
          </form>
        ) : (
          <form onSubmit={handleSignupSubmit} className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="col-span-1 md:col-span-2">
                <label htmlFor="tenantName" className="block text-sm font-medium text-gray-300 mb-2">
                  Tenant name
                </label>
                <input
                  id="tenantName"
                  name="tenantName"
                  value={signupForm.tenantName}
                  onChange={(event) =>
                    setSignupForm((prev) => ({ ...prev, tenantName: event.target.value }))
                  }
                  placeholder="Acme Support"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                  required
                />
              </div>

              <div>
                <label htmlFor="tenantSlug" className="block text-sm font-medium text-gray-300 mb-2">
                  Tenant ID (optional)
                </label>
                <input
                  id="tenantSlug"
                  name="tenantSlug"
                  value={signupForm.tenantId}
                  onChange={(event) =>
                    setSignupForm((prev) => ({ ...prev, tenantId: event.target.value }))
                  }
                  placeholder="acme-support"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                />
                <p className="mt-2 text-xs text-gray-500">
                  Lowercase letters, numbers, dashes, or underscores. Leave blank to auto-generate from the tenant name.
                </p>
              </div>

              <div>
                <label htmlFor="ownerName" className="block text-sm font-medium text-gray-300 mb-2">
                  Your name (optional)
                </label>
                <input
                  id="ownerName"
                  name="ownerName"
                  value={signupForm.name}
                  onChange={(event) =>
                    setSignupForm((prev) => ({ ...prev, name: event.target.value }))
                  }
                  placeholder="Ada Lovelace"
                  className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                />
              </div>
            </div>

            <div>
              <label htmlFor="signupEmail" className="block text-sm font-medium text-gray-300 mb-2">
                Email
              </label>
              <input
                id="signupEmail"
                type="email"
                name="signupEmail"
                value={signupForm.email}
                onChange={(event) =>
                  setSignupForm((prev) => ({ ...prev, email: event.target.value }))
                }
                placeholder="founder@acme.com"
                autoComplete="email"
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <div>
              <label htmlFor="signupPassword" className="block text-sm font-medium text-gray-300 mb-2">
                Password
              </label>
              <input
                id="signupPassword"
                type="password"
                name="signupPassword"
                value={signupForm.password}
                onChange={(event) =>
                  setSignupForm((prev) => ({ ...prev, password: event.target.value }))
                }
                placeholder="Create a password (min. 8 characters)"
                autoComplete="new-password"
                className="w-full px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500"
                required
              />
            </div>

            <button
              type="submit"
              disabled={!canSubmit || isSubmitting}
              className="w-full px-4 py-3 bg-purple-600 hover:bg-purple-700 disabled:bg-gray-700 disabled:cursor-not-allowed rounded-lg text-white font-semibold transition-colors"
            >
              {isSubmitting ? 'Creating tenant…' : 'Create workspace'}
            </button>
            <p className="text-xs text-gray-500">
              Private keys are generated client-side. After signup, you can manage agents, attach keys, and invite teammates from
              the dashboard.
            </p>
          </form>
        )}
      </div>
    </div>
  );
};

export default AdminTokenSetup;
