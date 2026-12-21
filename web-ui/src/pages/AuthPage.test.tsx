// Sign-in with ?returnTo: the page sends return_to to the gateway and goes where the gateway
// echoes; an unsafe returnTo (open redirect attempt) is neither sent nor followed. The same holds
// for "Continue with Google", which navigates to the gateway's /v1/portal/google/start.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../context/AuthContext';
import { json, stubFetch } from '../test/fetchStub';
import { goTo } from '../utils/browserNavigation';
import DashboardPage from './DashboardPage';

vi.mock('../utils/browserNavigation', () => ({ goTo: vi.fn() }));

const Probe = () => {
  const location = useLocation();
  return <p data-testid="landed">{`${location.pathname}${location.search}`}</p>;
};

function renderLogin(path: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const loginResponse = (returnTo?: string) =>
  json(200, {
    tenant_id: 't-1',
    tenant_name: 'Acme',
    user_id: 'u-1',
    email: 'priya@acme.com',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...(returnTo ? { return_to: returnTo } : {}),
  });

async function signIn() {
  await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
  await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
  const form = screen.getByLabelText('Password').closest('form')!;
  await userEvent.click(within(form).getByRole('button', { name: 'Sign in' }));
}

describe('sign-in with returnTo', () => {
  const consentPath = '/connect/consent?request=req-1';

  it('sends return_to and returns to the consent screen afterwards', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/login': () => loginResponse(consentPath),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
    });
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    expect(screen.getByText(/finish connecting your app/)).toBeInTheDocument();
    await signIn();

    expect(await screen.findByTestId('landed')).toHaveTextContent(consentPath);
    expect(calls.find((call) => call.path === '/v1/portal/login')?.body).toMatchObject({ return_to: consentPath });
  });

  it.each(['//evil.example', 'https://evil.example/', '/\\evil.example'])(
    'ignores an unsafe returnTo (%s): not sent, not followed',
    async (unsafe) => {
      const { calls } = stubFetch({
        'POST /v1/portal/login': () => loginResponse(),
        'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
      });
      renderLogin(`/dashboard?returnTo=${encodeURIComponent(unsafe)}`);

      await signIn();

      expect(await screen.findByTestId('landed')).toHaveTextContent('/overview');
      const body = calls.find((call) => call.path === '/v1/portal/login')?.body as Record<string, unknown>;
      expect(body.return_to).toBeUndefined();
    },
  );

  it('an already signed-in user goes straight to the safe returnTo', async () => {
    document.cookie = 'gp_csrf=csrf-token-1; path=/';
    stubFetch({ 'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }) });
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(consentPath));
  });
});

describe('Continue with Google', () => {
  const consentPath = '/connect/consent?request=req-1';
  const googleStart = 'http://gateway.test/v1/portal/google/start';

  beforeEach(() => {
    vi.mocked(goTo).mockReset();
  });

  it('is offered on the sign-in page and starts Google sign-in with the returnTo', async () => {
    stubFetch({});
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(goTo).toHaveBeenCalledWith(`${googleStart}?return_to=${encodeURIComponent(consentPath)}`);
    expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled();
  });

  it('without a returnTo, starts Google sign-in without one', async () => {
    stubFetch({});
    renderLogin('/dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(goTo).toHaveBeenCalledWith(googleStart);
  });

  it.each(['//evil.example', 'https://evil.example/', '/\\evil.example'])(
    'drops an unsafe returnTo (%s) instead of passing it to the gateway',
    async (unsafe) => {
      stubFetch({});
      renderLogin(`/dashboard?returnTo=${encodeURIComponent(unsafe)}`);

      await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
      expect(goTo).toHaveBeenCalledWith(googleStart);
    },
  );

  it('shows why a Google sign-in failed, and keeps the returnTo for the next try', async () => {
    stubFetch({});
    renderLogin(`/dashboard?google_error=email_not_verified&returnTo=${encodeURIComponent(consentPath)}`);

    expect(screen.getByText(/hasn't verified this account's email address/)).toBeInTheDocument();
    expect(screen.getByText(/finish connecting your app/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(goTo).toHaveBeenCalledWith(`${googleStart}?return_to=${encodeURIComponent(consentPath)}`);
  });

  it('says this Gatepoint only accepts invited emails when Google sign-up is not allowed', () => {
    stubFetch({});
    renderLogin('/dashboard?google_error=signup_not_allowed');
    expect(screen.getByText('This Gatepoint only accepts invited emails.')).toBeInTheDocument();
  });

  it('shows a generic message for an unknown error code', () => {
    stubFetch({});
    renderLogin('/dashboard?google_error=something_new');
    expect(screen.getByText("We couldn't sign you in with Google. Try again.")).toBeInTheDocument();
  });

  it('drops google_error from the URL once shown, keeping returnTo', async () => {
    stubFetch({});
    const CurrentUrl = () => {
      const location = useLocation();
      return <p data-testid="url">{`${location.pathname}${location.search}`}</p>;
    };
    render(
      <AuthProvider>
        <MemoryRouter
          initialEntries={[`/dashboard?google_error=access_denied&returnTo=${encodeURIComponent(consentPath)}`]}
        >
          <Routes>
            <Route path="/dashboard" element={<DashboardPage />} />
          </Routes>
          <CurrentUrl />
        </MemoryRouter>
      </AuthProvider>,
    );

    expect(screen.getByText('Google sign-in was cancelled.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('url')).toHaveTextContent(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`),
    );
    expect(screen.getByTestId('url').textContent).not.toContain('google_error');
    // The message stays after the URL changes.
    expect(screen.getByText('Google sign-in was cancelled.')).toBeInTheDocument();
  });

  it("clears the previous user's stored identity before leaving for Google", async () => {
    stubFetch({});
    window.localStorage.setItem('gatepoint.portalEmail', 'previous@acme.com');
    window.localStorage.setItem('gatepoint.portalUserName', 'Previous User');
    window.localStorage.setItem('gatepoint.portalTenantId', 't-old');
    window.localStorage.setItem('gatepoint.portalTenantName', 'Old Co');
    renderLogin('/dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(goTo).toHaveBeenCalledWith(googleStart);
    for (const key of [
      'gatepoint.portalEmail',
      'gatepoint.portalUserName',
      'gatepoint.portalTenantId',
      'gatepoint.portalTenantName',
    ]) {
      expect(window.localStorage.getItem(key)).toBeNull();
    }
  });

  it('re-enables the button when the page is restored from the back-forward cache', async () => {
    stubFetch({});
    renderLogin('/dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled();

    const restored = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(restored, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(restored);
    });
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
  });
});

describe('sign-up allow-list', () => {
  it("shows the gateway's refusal when this Gatepoint only accepts invited emails", async () => {
    stubFetch({
      'POST /v1/portal/signup': () =>
        json(403, { error: { code: 'signup_not_allowed', message: 'This Gatepoint only accepts invited emails.' } }),
    });
    renderLogin('/dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'Create tenant' }));
    await userEvent.type(screen.getByLabelText('Tenant name'), 'Outsider Co');
    await userEvent.type(screen.getByLabelText('Email'), 'someone@elsewhere.test');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));

    expect(await screen.findByText('This Gatepoint only accepts invited emails.')).toBeInTheDocument();
    expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
  });
});

// A gateway that sends email signs no one in at sign-up, and refuses a password sign-in until the
// address is confirmed: both show "Check your email", which can send a new link.
describe('email verification', () => {
  const consentPath = '/connect/consent?request=req-1';

  it('after sign-up, asks to check email instead of signing in, and can send a new link', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/signup': () => json(202, { status: 'verification_sent', email: 'priya@acme.com' }),
      'POST /v1/portal/verify-email/resend': () => json(202, { status: 'verification_sent', email: 'priya@acme.com' }),
    });
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    await userEvent.click(screen.getByRole('button', { name: 'Create tenant' }));
    await userEvent.type(screen.getByLabelText('Tenant name'), 'Acme Support');
    await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));

    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByText('priya@acme.com')).toBeInTheDocument();
    expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create workspace' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Send a new link' }));
    expect(await screen.findByText(/A new link is on its way/)).toBeInTheDocument();
    expect(calls.find((call) => call.path === '/v1/portal/verify-email/resend')!.body).toEqual({
      email: 'priya@acme.com',
      return_to: consentPath,
    });
  });

  it('when sign-in is refused until the address is confirmed, asks to check email', async () => {
    stubFetch({
      'POST /v1/portal/login': () =>
        json(403, { error: { code: 'email_not_verified', message: 'Confirm your email address first.' } }),
    });
    renderLogin('/dashboard');

    await signIn();

    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument();
    expect(screen.getByText('priya@acme.com')).toBeInTheDocument();
    expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
  });

  it('links to resetting a forgotten password', () => {
    renderLogin('/dashboard');
    expect(screen.getByRole('link', { name: 'Forgot your password?' })).toHaveAttribute('href', '/reset-password');
  });
});

// A gateway with SIGNUP_ALLOWED_EMAILS needs a sign-up invitation for password sign-up.
// The operator's link is /dashboard#signup_invite=<secret>: the secret stays out of request URLs.
describe('sign-up invitation link', () => {
  const SECRET = `gpsi_${'a'.repeat(43)}`;

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    window.sessionStorage.clear();
  });

  const created = () =>
    json(201, {
      tenant_id: 't-1',
      tenant_name: 'Acme Support',
      user_id: 'u-1',
      email: 'priya@acme.com',
      expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    });

  async function fillSignup({ typeEmail = true } = {}) {
    await userEvent.type(screen.getByLabelText('Tenant name'), 'Acme Support');
    if (typeEmail) await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
    await userEvent.click(screen.getByRole('button', { name: 'Create workspace' }));
  }

  it('opens on sign-up and sends the invitation with the form', async () => {
    window.history.replaceState(null, '', `/dashboard#signup_invite=${SECRET}`);
    const { calls } = stubFetch({
      'POST /v1/portal/signup': () =>
        json(201, {
          tenant_id: 't-1',
          tenant_name: 'Acme Support',
          user_id: 'u-1',
          email: 'priya@acme.com',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        }),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme Support' } }),
    });
    renderLogin('/dashboard');

    expect(screen.getByText(/You were invited/)).toBeInTheDocument();
    // The secret leaves the address bar once read, and the form still sends it.
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/dashboard');
    await fillSignup();

    expect(await screen.findByTestId('landed')).toHaveTextContent('/overview');
    const signup = calls.find((call) => call.path === '/v1/portal/signup')!;
    expect(signup.body).toMatchObject({ email: 'priya@acme.com', invitation: SECRET });
    expect(calls.every((call) => !call.url.includes(SECRET))).toBe(true);
  });

  it('fills in and locks the invited address', async () => {
    window.history.replaceState(null, '', `/dashboard#signup_invite=${SECRET}&email=priya%40acme.com`);
    const { calls } = stubFetch({
      'POST /v1/portal/signup': created,
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme Support' } }),
    });
    renderLogin('/dashboard');

    const email = screen.getByLabelText('Email') as HTMLInputElement;
    expect(email.value).toBe('priya@acme.com');
    expect(email.readOnly).toBe(true);
    await fillSignup({ typeEmail: false });

    expect(await screen.findByTestId('landed')).toHaveTextContent('/overview');
    const signup = calls.find((call) => call.path === '/v1/portal/signup')!;
    expect(signup.body).toMatchObject({ email: 'priya@acme.com', invitation: SECRET });
  });

  it('keeps the invitation when the page is reloaded after the link was read', async () => {
    window.history.replaceState(null, '', `/dashboard#signup_invite=${SECRET}&email=priya%40acme.com`);
    const { calls } = stubFetch({
      'POST /v1/portal/signup': created,
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme Support' } }),
    });
    const first = renderLogin('/dashboard');
    expect(window.location.hash).toBe('');
    first.unmount();

    // The reload: same tab, the link's fragment is gone from the address bar.
    renderLogin('/dashboard');
    expect(screen.getByText(/You were invited/)).toBeInTheDocument();
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('priya@acme.com');
    await fillSignup({ typeEmail: false });

    expect(await screen.findByTestId('landed')).toHaveTextContent('/overview');
    expect(calls.find((call) => call.path === '/v1/portal/signup')!.body).toMatchObject({ invitation: SECRET });
    // Used up: the next visit in this tab is an ordinary sign-in page.
    expect(window.sessionStorage.length).toBe(0);
  });

  it('sends no invitation without a link, and shows the gateway refusal', async () => {
    window.history.replaceState(null, '', '/dashboard');
    const refusal =
      'This Gatepoint only accepts invited emails. Open the invitation link you were sent, or continue with Google if this is a Gmail or Google Workspace address.';
    const { calls } = stubFetch({
      'POST /v1/portal/signup': () => json(403, { error: { code: 'invitation_required', message: refusal } }),
    });
    renderLogin('/dashboard');

    await userEvent.click(screen.getByRole('button', { name: 'Create tenant' }));
    expect(screen.queryByText(/You were invited/)).not.toBeInTheDocument();
    await fillSignup();

    expect(await screen.findByText(refusal)).toBeInTheDocument();
    const body = calls.find((call) => call.path === '/v1/portal/signup')!.body as Record<string, unknown>;
    expect(body.invitation).toBeUndefined();
  });
});
