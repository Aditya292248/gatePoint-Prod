// The consent screen against a stubbed gateway: what it shows from the API's data, Allow and
// Deny, and the signed-out, expired, already-answered and network-error states. Connections:
// Gmail only, GitHub only (consent completes with Gmail absent), both, a revoked connection,
// partial scopes, no usable account (Allow still works, with a note), a connector the server can't connect, a connector added to
// the registry later, and the return from a provider's sign-in to this same request. A second
// request opened in the same tab never shows the first one's app, workspace or buttons while it loads.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import type { ConsentConnector, ConsentDetails, ConsentTool } from '../../services/consentApi';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import { goTo } from '../../utils/browserNavigation';
import ConsentPage from './Consent';

vi.mock('../../utils/browserNavigation', () => ({ goTo: vi.fn() }));

const REQUEST_ID = 'req-1';
const CONSENT_API = `/v1/oauth/consent/${REQUEST_ID}`;
const CLIENT_REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const SELF_PATH = encodeURIComponent(`/connect/consent?request=${REQUEST_ID}`);

const PROVIDERS: Record<string, { provider: string; path: string }> = {
  gmail: { provider: 'google', path: '/v1/connections/google/start' },
  github: { provider: 'github', path: '/v1/connections/github/start' },
};

/** A connector as the API reports it; `state` sets usable, and the tool counts are illustrative. */
function connector(
  id: 'gmail' | 'github',
  state: ConsentConnector['state'],
  overrides: Partial<ConsentConnector> = {},
) {
  const usable = state === 'connected' || state === 'partial';
  return {
    connector_id: id,
    name: id === 'gmail' ? 'Gmail' : 'GitHub',
    state,
    usable,
    status: state === 'not_connected' ? null : state === 'reconnect' ? 'ERROR' : 'ACTIVE',
    account: state === 'not_connected' ? null : id === 'gmail' ? 'priya@acme.com' : 'priya-acme',
    connect: { ...PROVIDERS[id], available: true },
    tools: {
      available: usable ? 2 : 0,
      needs_connection: usable || state === 'needs_scopes' ? 0 : 2,
      needs_scopes: state === 'partial' ? 1 : state === 'needs_scopes' ? 2 : 0,
      blocked: 0,
    },
    ...overrides,
  } satisfies ConsentConnector;
}

const githubTool = (overrides: Partial<ConsentTool> = {}): ConsentTool => ({
  name: 'github_get_file',
  action_id: 'github.get_file',
  connector_id: 'github',
  connector_name: 'GitHub',
  title: 'Read a file',
  risk_tier: 'READ',
  default_effect: 'allow',
  has_exceptions: false,
  blocked: false,
  available: true,
  availability: 'available',
  ...overrides,
});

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
    connectors: [connector('gmail', 'connected'), connector('github', 'not_connected')],
    ...overrides,
  };
}

/** Gmail's tools as a user without a Gmail account sees them. */
const gmailToolsWithout = (availability: ConsentTool['availability'] = 'needs_connection') =>
  details().tools.map((tool) => (tool.blocked ? tool : { ...tool, available: false, availability }));

/** GitHub connected, Gmail never connected: the case that used to leave Allow disabled. */
const githubOnly = (): ConsentDetails =>
  details({
    tools: [
      ...gmailToolsWithout(),
      githubTool(),
      githubTool({
        name: 'github_commit_file',
        action_id: 'github.commit_file',
        title: 'Commit a file',
        risk_tier: 'WRITE',
        default_effect: 'require_approval',
        limits: ['Can only use acme/web'],
      }),
    ],
    connectors: [connector('gmail', 'not_connected'), connector('github', 'connected')],
  });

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

    const items = within(screen.getByRole('list', { name: 'Gmail tools' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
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

  it('Gmail only: Allow works, and GitHub is offered as an optional Connect', async () => {
    signedIn();
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, details()), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const accounts = await screen.findByRole('list', { name: 'Accounts' });
    expect(screen.getByRole('heading', { name: 'Your accounts' })).toBeInTheDocument();
    expect(within(accounts).getByText('Connected as priya@acme.com.')).toBeInTheDocument();
    expect(within(accounts).getByRole('button', { name: 'Connect GitHub' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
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

  it('GitHub connected, Gmail absent: Allow is enabled and completes consent', async () => {
    signedIn();
    const redirect = `${CLIENT_REDIRECT}?code=gh-code&state=xyz`;
    const { calls } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, githubOnly()),
      [`POST ${CONSENT_API}`]: () => json(200, { decision: 'approve', redirect_to: redirect }),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    const allow = await screen.findByRole('button', { name: 'Allow' });
    expect(allow).toBeEnabled();
    // With a usable account there is no "no tools yet" note.
    expect(screen.queryByText(/won't have any tools until you connect an account/)).not.toBeInTheDocument();
    expect(allow).not.toHaveAttribute('aria-describedby');
    expect(allow).not.toHaveAccessibleDescription();
    expect(screen.queryByRole('heading', { name: /first/ })).not.toBeInTheDocument();

    // GitHub's tools are available (with their preset limits); Gmail's say what they need.
    const github = within(screen.getByRole('list', { name: 'GitHub tools' }));
    expect(github.getByText('Can read a file')).toBeInTheDocument();
    expect(github.getByText('Will ask you before it can commit a file')).toBeInTheDocument();
    expect(github.getByText('Can only use acme/web')).toBeInTheDocument();
    expect(github.queryByText(/^Needs /)).not.toBeInTheDocument();
    const gmail = within(screen.getByRole('list', { name: 'Gmail tools' }));
    expect(gmail.getAllByText('Needs Gmail connected')).toHaveLength(2);

    // Gmail stays on offer, as an optional step.
    const accounts = within(screen.getByRole('list', { name: 'Accounts' }));
    expect(accounts.getByText('Connected as priya-acme.')).toBeInTheDocument();
    expect(accounts.getByRole('button', { name: 'Connect Gmail' })).toBeEnabled();

    await userEvent.click(allow);

    await waitFor(() => expect(goTo).toHaveBeenCalledWith(redirect));
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ decision: 'approve' });
  });

  it('both connected: no Connect buttons and no "check again"', async () => {
    signedIn();
    const both = details({
      tools: [...details().tools, githubTool()],
      connectors: [connector('gmail', 'connected'), connector('github', 'connected')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, both), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const accounts = within(await screen.findByRole('list', { name: 'Accounts' }));
    expect(accounts.getByText('Connected as priya@acme.com.')).toBeInTheDocument();
    expect(accounts.getByText('Connected as priya-acme.')).toBeInTheDocument();
    expect(accounts.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /check again/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('revoked GitHub and no Gmail: offers Reconnect GitHub and still lets the app be allowed', async () => {
    signedIn();
    const revoked = details({
      tools: [...gmailToolsWithout(), githubTool({ available: false, availability: 'needs_connection' })],
      connectors: [connector('gmail', 'not_connected'), connector('github', 'reconnect', { status: 'REVOKED' })],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, revoked), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const accounts = within(await screen.findByRole('list', { name: 'Accounts' }));
    expect(
      accounts.getByText(/priya-acme was disconnected\. Reconnect it so Claude can use GitHub\./),
    ).toBeInTheDocument();
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow).toBeEnabled();
    expect(allow).toHaveAccessibleDescription(
      /Claude will connect now, but won't have any tools until you connect an account/,
    );
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();

    await userEvent.click(accounts.getByRole('button', { name: 'Reconnect GitHub' }));

    // Back to this very request after GitHub's sign-in.
    expect(goTo).toHaveBeenCalledWith(
      `http://gateway.test/v1/connections/github/start?connector=github&return_to=${SELF_PATH}`,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Opening GitHub');
  });

  it('a broken (ERROR) connection says Gatepoint lost access', async () => {
    signedIn();
    const broken = details({
      connectors: [connector('gmail', 'reconnect'), connector('github', 'not_connected')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, broken), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByText(/Gatepoint lost access to priya@acme\.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect Gmail' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('partial GitHub scopes: Allow works, and the tools that need more access say so', async () => {
    signedIn();
    const partial = details({
      tools: [
        ...gmailToolsWithout(),
        githubTool(),
        githubTool({
          name: 'github_commit_file',
          action_id: 'github.commit_file',
          title: 'Commit a file',
          available: false,
          availability: 'needs_scopes',
        }),
      ],
      connectors: [connector('gmail', 'not_connected'), connector('github', 'partial')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, partial), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const accounts = within(await screen.findByRole('list', { name: 'Accounts' }));
    expect(accounts.getByText(/Connected as priya-acme\. 1 tool needs more access/)).toBeInTheDocument();
    expect(accounts.getByRole('button', { name: 'Reconnect GitHub' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'GitHub tools' })).getByText('Needs more GitHub access'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('a GitHub connection with none of the access needed: Allow still works, with the no-tools note', async () => {
    signedIn();
    const noScopes = details({
      tools: gmailToolsWithout(),
      connectors: [connector('gmail', 'not_connected'), connector('github', 'needs_scopes')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noScopes), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByText(/but without the access Claude needs/)).toBeInTheDocument();
    expect(
      screen.getByText(/Claude will connect now, but won't have any tools until you connect an account/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('no usable account: Allow is enabled, a note says there are no tools yet, and Connect stays optional', async () => {
    signedIn();
    const none = details({
      tools: gmailToolsWithout(),
      connectors: [connector('gmail', 'not_connected'), connector('github', 'not_connected')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, none), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    const connect = await screen.findByRole('button', { name: 'Connect Gmail' });
    expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Connect an account first' })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /Claude will connect now, but won't have any tools until you connect an account\. You can do that here, or any time in Connections\./,
      ),
    ).toBeInTheDocument();
    // The negative case: no account must never disable Allow.
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(allow).toBeEnabled();
    expect(allow).not.toBeDisabled();

    await userEvent.click(connect);

    expect(goTo).toHaveBeenCalledWith(
      `http://gateway.test/v1/connections/google/start?connector=gmail&return_to=${SELF_PATH}`,
    );
  });

  it('a connector this server cannot connect: explains it instead of a dead Connect button', async () => {
    signedIn();
    const noGoogle = details({
      connectors: [
        connector('gmail', 'not_connected', { connect: { ...PROVIDERS.gmail, available: false } }),
        connector('github', 'connected'),
      ],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noGoogle), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent();

    expect(await screen.findByText(/can't connect Gmail yet: it needs Google sign-in/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect Gmail' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('a connector added to the gateway later gets its own row and Connect button', async () => {
    signedIn();
    const linear: ConsentConnector = {
      connector_id: 'linear',
      name: 'Linear',
      state: 'not_connected',
      usable: false,
      status: null,
      account: null,
      connect: { provider: 'linear', path: '/v1/connections/linear/start', available: true },
      tools: { available: 0, needs_connection: 3, needs_scopes: 0, blocked: 0 },
    };
    stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details({ connectors: [...details().connectors, linear] })),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: 'Connect Linear' }));
    expect(goTo).toHaveBeenCalledWith(
      `http://gateway.test/v1/connections/linear/start?connector=linear&return_to=${SELF_PATH}`,
    );
  });

  it('no tools and no connectors on this gateway: says so and still lets the app be allowed', async () => {
    signedIn();
    stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, details({ tools: [], connectors: [] })),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    expect(await screen.findByText(/No tools are set up for this app yet/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Accounts' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('back from Google: says Gmail is connected and Allow is available', async () => {
    signedIn();
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, details()), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&connected=gmail`);

    expect(await screen.findByText('Gmail is connected as priya@acme.com.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it('back from GitHub on the same request: says GitHub is connected and drops the result from the address', async () => {
    signedIn();
    const { calls } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, githubOnly()),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&connected=github`);

    expect(await screen.findByText('GitHub is connected as priya-acme.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    // The original request was loaded, not a new one.
    expect(calls.filter((call) => call.path.startsWith('/v1/oauth/consent/')).map((call) => call.path)).toEqual([
      CONSENT_API,
    ]);
  });

  it('back from GitHub with an error: explains it with GitHub wording and offers Connect GitHub again', async () => {
    signedIn();
    const none = details({
      tools: gmailToolsWithout(),
      connectors: [connector('gmail', 'not_connected'), connector('github', 'not_connected')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, none), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&error=app_not_installed&connector=github`);

    expect(await screen.findByText(/wasn't installed on any GitHub account/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeInTheDocument();
  });

  it('back from Google with an error: explains it and offers Connect Gmail again', async () => {
    signedIn();
    const noGmail = details({
      connectors: [connector('gmail', 'not_connected'), connector('github', 'not_connected')],
    });
    stubFetch({ [`GET ${CONSENT_API}`]: () => json(200, noGmail), 'GET /v1/dashboard/tenant': tenantMetadata });
    renderConsent(`/connect/consent?request=${REQUEST_ID}&error=access_denied&connector=gmail`);

    expect(await screen.findByText(/You chose not to allow access on Google/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect Gmail' })).toBeInTheDocument();
  });

  it('"check again" reloads the request and drops the no-tools note once GitHub is connected', async () => {
    signedIn();
    const noGmail = details({
      tools: gmailToolsWithout(),
      connectors: [connector('gmail', 'not_connected'), connector('github', 'not_connected')],
    });
    const { routes } = stubFetch({
      [`GET ${CONSENT_API}`]: () => json(200, noGmail),
      'GET /v1/dashboard/tenant': tenantMetadata,
    });
    renderConsent();

    const checkAgain = await screen.findByRole('button', { name: /check again/ });
    expect(screen.getByText(/won't have any tools until you connect an account/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    routes[`GET ${CONSENT_API}`] = () => json(200, githubOnly());
    await userEvent.click(checkAgain);

    await waitFor(() =>
      expect(screen.queryByText(/won't have any tools until you connect an account/)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Connect GitHub' })).not.toBeInTheDocument();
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
