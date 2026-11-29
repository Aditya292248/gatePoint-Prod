// The consent screen against a stubbed gateway: what it shows from the API's data, Allow and
// Deny, and the signed-out, no-Gmail, expired, already-answered and network-error states. A second
// request opened in the same tab never shows the first one's app, workspace or buttons while it loads.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import type { ConsentDetails } from '../../services/consentApi';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import { goTo } from '../../utils/browserNavigation';
import ConsentPage from './Consent';

vi.mock('../../utils/browserNavigation', () => ({ goTo: vi.fn() }));

const REQUEST_ID = 'req-1';
const CONSENT_API = `/v1/oauth/consent/${REQUEST_ID}`;
const CLIENT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

function details(overrides: Partial<ConsentDetails> = {}): ConsentDetails {
  return {
    request: { id: REQUEST_ID, expires_at: new Date(Date.now() + 600_000).toISOString() },
    client: {
      client_id: 'client-abc',
      name: 'Claude',
      logo_uri: null,
      client_uri: 'https://claude.ai',
      registration: 'dynamic',
      client_id_host: null,
      redirect_uri: CLIENT_REDIRECT,
      redirect_host: 'claude.ai',
      loopback_redirect: false,
    },
    workspace: { tenant_id: 't-1', name: 'Acme' },
    user: { id: 'u-1', email: 'priya@acme.com', display_name: 'Priya' },
    agent: { id: null, name: 'Claude · Priya', exists: false },
    tools: [
      {
        name: 'gmail_forward',
        action_id: 'gmail.forward',
        connector_id: 'gmail',
        connector_name: 'Gmail',
        title: 'Forward an email',
        risk_tier: 'WRITE',
        default_effect: 'require_approval',
        has_exceptions: true,
        blocked: false,
        available: true,
      },
      {
        name: 'gmail_search_messages',
        action_id: 'gmail.search_messages',
        connector_id: 'gmail',
        connector_name: 'Gmail',
        title: 'Search email',
        risk_tier: 'READ',
        default_effect: 'allow',
        has_exceptions: false,
        blocked: false,
        available: true,
      },
      {
        name: 'gmail_create_draft',
        action_id: 'gmail.create_draft',
        connector_id: 'gmail',
        connector_name: 'Gmail',
        title: 'Create a draft',
        risk_tier: 'WRITE',
        default_effect: 'deny',
        has_exceptions: false,
        blocked: true,
        available: true,
      },
    ],
    connections: { gmail: { connected: true, status: 'ACTIVE', email: 'priya@acme.com' } },
    ...overrides,
  };
}

const LoginProbe = () => {
  const location = useLocation();
  return <p data-testid="login">{`${location.pathname}${location.search}`}</p>;
};

function renderConsent(path = `/connect/consent?request=${REQUEST_ID}`) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/connect/consent" element={<ConsentPage />} />
          <Route path="/dashboard" element={<LoginProbe />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const signedIn = () => {
  document.cookie = 'gp_csrf=csrf-token-1; path=/';
};

const tenantMetadata = () => json(200, { tenant: { id: 't-1', name: 'Acme' } });

describe('Consent page', () => {
  beforeEach(() => {
    vi.mocked(goTo).mockReset();
  });

  it('shows the client, workspace and what each tool may do, from the API data', async () => {
    signedIn();
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, details()), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByRole('heading', { name: 'Claude wants to use Gatepoint' })).toBeInTheDocument();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.getByText('priya@acme.com')).toBeInTheDocument();

    const items = screen.getAllByRole('listitem').map((item) => item.textContent);
    // Allowed first, then ask, then blocked.
    expect(items[0]).toContain('Can search email');
    expect(items[0]).toContain('Reads');
    expect(items[1]).toContain('Will ask you before it can forward an email');
    expect(items[1]).toContain('Your rules treat some requests differently.');
    expect(items[2]).toContain("Can't create a draft");
    expect(screen.getByRole('heading', { name: 'Gmail' })).toBeInTheDocument();

    // Where the browser goes next, and that the name is self-asserted.
    expect(screen.getByText('claude.ai')).toBeInTheDocument();
    expect(screen.getByText(/comes from the app itself/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Connect Gmail/ })).not.toBeInTheDocument();
  });

  it('Allow posts the decision with the CSRF token, then sends the browser to the redirect', async () => {
    signedIn();
    const redirect = `${CLIENT_REDIRECT}?code=abc&state=xyz`;
    const { calls } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details()),
      [`POST ${CONSENT_API}`]: () => json(200, { decision: 'approve', redirect_to: redirect }),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(goTo).toHaveBeenCalledWith(redirect));
    const post = calls.find((call) => call.method === 'POST');
    expect(post?.body).toEqual({ decision: 'approve' });
    expect(post?.headers['x-csrf-token']).toBe('csrf-token-1');
    expect(screen.getByRole('status')).toHaveTextContent('Taking you back to Claude');
  });

  it('Deny posts deny and sends the browser back with the error redirect', async () => {
    signedIn();
    const redirect = `${CLIENT_REDIRECT}?error=access_denied&state=xyz`;
    const { calls } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details()),
      [`POST ${CONSENT_API}`]: () => json(200, { decision: 'deny', redirect_to: redirect }),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    await waitFor(() => expect(goTo).toHaveBeenCalledWith(redirect));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ decision: 'deny' });
  });

  it('refuses to follow a javascript: redirect', async () => {
    signedIn();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details()),
      [`POST ${CONSENT_API}`]: () => json(200, { decision: 'approve', redirect_to: 'javascript:alert(1)' }),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Allow' }));

    expect(await screen.findByRole('heading', { name: "We can't send you back to this app" })).toBeInTheDocument();
    expect(goTo).not.toHaveBeenCalled();
  });

  it('signed out (401): offers Continue with Google, returning to this request', async () => {
    stubFetch({ [`GET ${CONSENT_API}`]: () => apiError(401, 'unauthorized') });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&connected=gmail`);

    expect(await screen.findByRole('heading', { name: 'Sign in to continue' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));

    expect(goTo).toHaveBeenCalledWith(
      `http://gateway.test/v1/portal/google/start?return_to=${encodeURIComponent(
        `/connect/consent?request=${REQUEST_ID}`,
      )}`,
    );
  });

  it('signed out on the hosted demo: explains where to finish instead of offering sign-in the demo does not have', async () => {
    const user = userEvent.setup();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => apiError(401, 'unauthorized'),
      'GET /v1/demo/mode': () => json(200, { demo: true }),
    });
    renderConsent();

    expect(await screen.findByRole('heading', { name: 'Finish in your demo browser' })).toBeInTheDocument();
    expect(screen.getByText(/open your invitation link in this browser/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /email and password/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: "Copy this page's address" }));
    expect(await navigator.clipboard.readText()).toBe(window.location.href);
  });

  it('signed out (401): email sign-in goes to the sign-in page with a returnTo back to this request', async () => {
    stubFetch({ [`GET ${CONSENT_API}`]: () => apiError(401, 'unauthorized') });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Use email and password' }));

    const login = await screen.findByTestId('login');
    const url = new URL(login.textContent ?? '', 'http://web.test');
    expect(url.pathname).toBe('/dashboard');
    expect(url.searchParams.get('returnTo')).toBe(`/connect/consent?request=${REQUEST_ID}`);
    expect(goTo).not.toHaveBeenCalled();
  });

  it('a stale session (401 with a CSRF cookie) signs out first, so sign-in does not bounce back', async () => {
    signedIn();
    const { calls } = stubFetch({
      [`GET ${CONSENT_API}`]: () => apiError(401, 'unauthorized'),
      'POST /v1/portal/logout': () => new Response(null, { status: 204 }),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    expect(await screen.findByRole('heading', { name: 'Sign in to continue' })).toBeInTheDocument();
    expect(calls.some((call) => call.path === '/v1/portal/logout')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Use email and password' }));
    expect(await screen.findByTestId('login')).toHaveTextContent(
      `/dashboard?returnTo=${encodeURIComponent(`/connect/consent?request=${REQUEST_ID}`)}`,
    );
  });

  it('"Sign out" that the gateway does not confirm shows an error and keeps the user on this request', async () => {
    signedIn();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details()),
      'GET /v1/dashboard/tenant': tenantMetadata,
      'POST /v1/portal/logout': () => apiError(500, 'internal_error'),
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign out. You are still signed in.');
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('"Sign out" that the gateway confirms goes to the sign-in page', async () => {
    signedIn();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details()),
      'GET /v1/dashboard/tenant': tenantMetadata,
      'POST /v1/portal/logout': () => new Response(null, { status: 204 }),
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByTestId('login')).toHaveTextContent('/dashboard');
  });

  it('without Gmail: shows Connect Gmail, keeps Allow disabled, and starts Google with a return path', async () => {
    signedIn();
    const noGmail = details({
      connections: { gmail: { connected: false, status: null, email: null } },
      tools: details().tools.map((tool) => ({ ...tool, available: false })),
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noGmail), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const connect = await screen.findByRole('button', { name: 'Connect Gmail' });
    expect(screen.getByRole('heading', { name: 'Connect Gmail first' })).toBeInTheDocument();
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow).toBeDisabled();
    expect(allow).toHaveAccessibleDescription(/works with your email through Gatepoint/);
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();

    await userEvent.click(connect);

    expect(goTo).toHaveBeenCalledWith(
      `http://gateway.test/v1/connections/google/start?return_to=${encodeURIComponent(
        `/connect/consent?request=${REQUEST_ID}`,
      )}`,
    );
  });

  it('without Gmail on a server that has no Google OAuth: explains it instead of a dead Connect button', async () => {
    signedIn();
    const noGoogle = details({
      connections: { gmail: { connected: false, status: null, email: null, can_connect: false } },
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noGoogle), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByText(/can't connect Gmail yet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
  });

  it('back from Google: says Gmail is connected and Allow is available', async () => {
    signedIn();
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, details()), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&connected=gmail`);

    expect(await screen.findByText('Gmail is connected as priya@acme.com.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('back from Google with an error: explains it and offers Connect Gmail again', async () => {
    signedIn();
    const noGmail = details({ connections: { gmail: { connected: false, status: null, email: null } } });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noGmail), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&error=access_denied&connector=gmail`);

    expect(await screen.findByText(/You cancelled on Google/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Gmail' })).toBeInTheDocument();
  });

  it('"check again" reloads the request and enables Allow once Gmail is connected', async () => {
    signedIn();
    const noGmail = details({ connections: { gmail: { connected: false, status: null, email: null } } });
    const { routes } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, noGmail),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    const checkAgain = await screen.findByRole('button', { name: /check again/ });
    routes[`GET ${CONSENT_API}`] = () => json(200, details());
    await userEvent.click(checkAgain);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).not.toBeInTheDocument();
  });

  it('an expired request (410) shows what happened and what to do', async () => {
    signedIn();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => apiError(410, 'authorization_request_expired'),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading', { name: 'This request expired' })).toHaveFocus();
    expect(alert).toHaveTextContent('Go back to the app and connect again.');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  it('an unknown or foreign request (404) and an answered one (409) each get their own copy', async () => {
    signedIn();
    const { routes } = stubFetch({
      [`GET ${CONSENT_API}`]: () => apiError(404, 'authorization_request_not_found'),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    const view = renderConsent();
    expect(await screen.findByRole('heading', { name: "We couldn't find this request" })).toBeInTheDocument();
    view.unmount();

    routes[`GET ${CONSENT_API}`] = () => json(200, details());
    routes[`POST ${CONSENT_API}`] = () => apiError(409, 'authorization_request_decided');
    renderConsent();
    await userEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('heading', { name: 'This request was already answered' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('If Claude is still waiting');
    expect(goTo).not.toHaveBeenCalled();
  });

  it('a network failure offers Try again, which loads the request', async () => {
    signedIn();
    let attempts = 0;
    stubFetch({
      [`GET ${CONSENT_API}`]: () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError('Failed to fetch');
        return json(200, details());
      },
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    expect(await screen.findByRole('heading', { name: "We couldn't reach Gatepoint" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Claude wants to use Gatepoint' })).toBeInTheDocument();
  });

  it('a link without a request id says so without calling the API', async () => {
    const { calls } = stubFetch({});
    renderConsent('/connect/consent');

    expect(await screen.findByRole('heading', { name: 'This link is incomplete' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path.startsWith('/v1/oauth'))).toHaveLength(0);
  });

  it('warns when the redirect goes to a local app', async () => {
    signedIn();
    const local = details();
    local.client = {
      ...local.client,
      redirect_uri: 'http://127.0.0.1:33418/callback',
      redirect_host: '127.0.0.1:33418',
      loopback_redirect: true,
    };
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, local), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByText(/This app runs on your own computer \(127\.0\.0\.1:33418\)/)).toBeInTheDocument();
  });

  describe('a second request in the same tab', () => {
    it("shows nothing of the first request's app or buttons while the second one loads", async () => {
      signedIn();
      let answer: (response: Response) => void = () => undefined;
      const second = new Promise<Response>((done) => {
        answer = done;
      });
      stubFetch({
        [`GET ${CONSENT_API}`]: () => json(200, details()),
        'GET /v1/oauth/consent/req-2': () => second,
        'GET /v1/dashboard/tenant': tenantMetadata,
      });
      render(
        <AuthProvider>
          <MemoryRouter initialEntries={[`/connect/consent?request=${REQUEST_ID}`]}>
            <Routes>
              <Route
                path="/connect/consent"
                element={
                  <>
                    <ConsentPage />
                    <Link to="/connect/consent?request=req-2">Second request</Link>
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </AuthProvider>,
      );

      expect(await screen.findByRole('heading', { name: 'Claude wants to use Gatepoint' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('link', { name: 'Second request' }));

      expect(screen.queryByRole('heading', { name: 'Claude wants to use Gatepoint' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /allow/i })).not.toBeInTheDocument();
      expect(screen.getByText('Loading the request…')).toBeInTheDocument();

      const other = details({
        request: { id: 'req-2', expires_at: new Date(Date.now() + 600_000).toISOString() },
        client: { ...details().client, client_id: 'client-xyz', name: 'ChatGPT' },
      });
      await act(async () => answer(json(200, other)));
      expect(await screen.findByRole('heading', { name: 'ChatGPT wants to use Gatepoint' })).toBeInTheDocument();
    });
  });
});
