// The Connections page against a stubbed gateway. Every tool, its connect flow and its actions come
// from GET /v1/dashboard/rules (the connector manifests), the accounts from GET /v1/dashboard/connections:
// one panel per tool listing its accounts (account, what agents can do, status, last used, owner);
// Connect account and Reconnect go to the connector's connect path with return_to=/connections; each
// error code from the callback shows its own message; Disconnect asks first, says it revokes at the
// provider, then calls DELETE /v1/dashboard/connections/:id. When the gateway can't run a provider's
// connect flow, admins get the setup steps and members are told who can fix it.
// Negative cases: Cancel sends nothing; a member who is neither the owner nor an admin sees no
// Disconnect (and only the owner gets Reconnect); a refused disconnect keeps the row and says why;
// an unknown or inherited error code (?error=constructor) gets the generic message, not a crash; a
// member never sees the admin setup action.
import type React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../../context/AuthContext';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import ConnectionsPage from './ConnectionsPage';

const START_URL = 'http://gateway.test/v1/connections/google/start?connector=gmail&return_to=%2Fconnections';
const GMAIL = 'https://www.googleapis.com/auth/gmail';

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const wire = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  connector_id: 'gmail',
  user_id: 'u-me',
  user_email: 'me@acme.test',
  external_email: 'priya@acme.test',
  granted_scopes: ['openid', 'email', `${GMAIL}.readonly`, `${GMAIL}.send`],
  status: 'ACTIVE',
  last_error: null,
  created_at: ago(30 * 86400_000),
  updated_at: ago(86400_000),
  last_used_at: ago(2 * 3600_000),
  ...over,
});

const OTHERS = wire({
  id: 'c2',
  user_id: 'u-sam',
  user_email: 'sam@acme.test',
  external_email: 'sam.shared@acme.test',
  granted_scopes: [`${GMAIL}.readonly`],
  last_used_at: null,
});

const action = (id: string, verb: string, title: string, scopes: string[]) => ({
  id,
  connector_id: id.split('.')[0],
  verb,
  title,
  risk_tier: 'READ',
  default_effect: 'ALLOW',
  args: [],
  scopes,
  condition_fields: [],
});

const GMAIL_CONNECTOR = (available: boolean) => ({
  id: 'gmail',
  name: 'Gmail',
  description: 'Agents can search and read email, write drafts and forward messages.',
  verb_labels: { read: 'Read email', create: 'Create draft', send: 'Forward email' },
  connect: { provider: 'google', path: '/v1/connections/google/start', available },
});

const GMAIL_ACTIONS = [
  action('gmail.search_messages', 'read', 'Search email', [`${GMAIL}.readonly`]),
  action('gmail.get_message', 'read', 'Read an email', [`${GMAIL}.readonly`]),
  action('gmail.create_draft', 'create', 'Create a draft', [`${GMAIL}.compose`]),
  action('gmail.forward', 'send', 'Forward an email', [`${GMAIL}.send`, `${GMAIL}.readonly`]),
];

/** GET /v1/dashboard/rules as the gateway sends it, with the given connectors and actions. */
const rules = ({
  admin = false,
  canConnect = true,
  connectors = [GMAIL_CONNECTOR(canConnect)] as unknown[],
  actions = GMAIL_ACTIONS as unknown[],
} = {}) => ({ can_edit: admin, organization_domains: [], connectors, agents: [], actions, cells: [] });

const Where: React.FC = () => <p data-testid="where">{useLocation().pathname + useLocation().search}</p>;

function renderPage({
  connections = [wire(), OTHERS],
  admin = false,
  canConnect = true,
  path = '/connections',
  routes = {},
}: {
  connections?: unknown[];
  admin?: boolean;
  canConnect?: boolean;
  path?: string;
  routes?: Parameters<typeof stubFetch>[0];
} = {}) {
  const api = stubFetch({
    'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't1', name: 'Acme' } }),
    'GET /v1/dashboard/connections': () => json(200, { connections }),
    'GET /v1/dashboard/rules': () => json(200, rules({ admin, canConnect })),
    'GET /v1/dashboard/onboarding': () =>
      json(200, {
        mcp_url: 'https://gatepoint.test/mcp',
        gmail: { connected: true, email: null, can_connect: canConnect },
        client: { connected: false },
      }),
    ...routes,
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <ToastProvider>
          <Routes>
            <Route path="/connections" element={<ConnectionsPage />} />
          </Routes>
          <Where />
        </ToastProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
  return api;
}

const CONNECT = 'Connect account for Gmail';

const row = async (email: string) =>
  (await screen.findByRole('heading', { name: email, level: 3 })).closest('li') as HTMLElement;

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  window.localStorage.setItem('gatepoint.portalEmail', 'Me@Acme.test');
});

describe('ConnectionsPage', () => {
  it('lists the connections with plain-word permissions, status, last used and owner', async () => {
    renderPage();

    const mine = within(await row('priya@acme.test'));
    expect(mine.getByText('Connected')).toBeInTheDocument();
    expect(mine.getByText(/Search email · Read an email · Forward an email/)).toBeInTheDocument();
    expect(mine.getByText(/Connected by me@acme\.test \(you\)/)).toBeInTheDocument();
    expect(mine.getByText(/Last used 2 h ago/)).toBeInTheDocument();
    // The sign-in scopes only identify the account: they are not listed as permissions.
    expect(mine.queryByText(/openid/i)).not.toBeInTheDocument();

    const theirs = within(await row('sam.shared@acme.test'));
    expect(theirs.getByText(/Connected by sam@acme\.test/)).toBeInTheDocument();
    expect(theirs.queryByText(/\(you\)/)).not.toBeInTheDocument();
    expect(theirs.getByText(/Last used never/)).toBeInTheDocument();
    // Read-only: no draft and no forward (which also needs the send scope).
    expect(theirs.getByText(/Search email · Read an email$/)).toBeInTheDocument();
  });

  it('hides disconnected accounts', async () => {
    renderPage({ connections: [wire(), wire({ id: 'gone', external_email: 'old@acme.test', status: 'REVOKED' })] });

    await row('priya@acme.test');
    expect(screen.queryByText('old@acme.test')).not.toBeInTheDocument();
  });

  it('shows an empty state inside the Gmail panel, with Connect account in its title row', async () => {
    renderPage({ connections: [] });

    const panel = await screen.findByRole('region', { name: 'Gmail' });
    expect(await within(panel).findByRole('heading', { name: 'No accounts connected yet' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: CONNECT })).toHaveAttribute('href', START_URL);
  });

  it('sends Connect account to the gateway start URL, returning to /connections', async () => {
    renderPage();

    await row('priya@acme.test');
    expect(screen.getAllByRole('link', { name: CONNECT })).toHaveLength(1);
    expect(screen.getByRole('link', { name: CONNECT })).toHaveAttribute('href', START_URL);
  });

  it('says rules for each tool live in Permissions', async () => {
    renderPage();

    await row('priya@acme.test');
    expect(screen.getByText(/Rules for each tool's actions are managed in/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Permissions' })).toHaveAttribute('href', '/permissions');
  });

  describe('tools come from the gateway, not from the page', () => {
    const withTools = (connectors: Array<{ id: string; name: string }>) => ({
      'GET /v1/dashboard/rules': () =>
        json(
          200,
          rules({
            connectors: connectors.map((tool) =>
              tool.id === 'gmail'
                ? GMAIL_CONNECTOR(true)
                : { ...tool, description: null, verb_labels: {}, connect: null },
            ),
          }),
        ),
    });

    it('shows one panel per tool the gateway supports, in its order', async () => {
      renderPage({
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      await row('priya@acme.test');
      const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
      expect(titles).toEqual(['Gmail', 'Google Calendar']);
    });

    it('says a tool this page cannot connect yet is not available here, with no Connect button (negative case)', async () => {
      renderPage({
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      await row('priya@acme.test');
      const calendar = screen.getByRole('region', { name: 'Google Calendar' });
      expect(
        within(calendar).getByText(/Connecting Google Calendar from this page isn't available yet/),
      ).toBeInTheDocument();
      expect(within(calendar).queryByRole('link', { name: /Connect account/ })).not.toBeInTheDocument();
      // Gmail keeps its own Connect account and its accounts.
      const gmail = screen.getByRole('region', { name: 'Gmail' });
      expect(within(gmail).getByRole('link', { name: 'Connect account for Gmail' })).toBeInTheDocument();
      expect(within(gmail).getByText('priya@acme.test')).toBeInTheDocument();
    });

    it('lists an account under its own tool, and still shows a tool the gateway no longer lists when an account uses it', async () => {
      renderPage({
        connections: [wire(), wire({ id: 'c-cal', connector_id: 'calendar', external_email: 'team@acme.test' })],
        routes: withTools([{ id: 'gmail', name: 'Gmail' }]),
      });

      await row('priya@acme.test');
      const calendar = screen.getByRole('region', { name: 'Calendar' });
      expect(within(calendar).getByText('team@acme.test')).toBeInTheDocument();
      expect(
        within(screen.getByRole('region', { name: 'Gmail' })).queryByText('team@acme.test'),
      ).not.toBeInTheDocument();
    });

    it('lists one Google account under every tool it serves', async () => {
      renderPage({
        connections: [
          wire({ id: 'c-google', connector_id: 'google', provider: 'google', connector_ids: ['gmail', 'calendar'] }),
        ],
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      expect(await screen.findAllByRole('heading', { name: 'priya@acme.test' })).toHaveLength(2);
      for (const name of ['Gmail', 'Google Calendar']) {
        expect(
          within(screen.getByRole('region', { name })).getByRole('heading', { name: 'priya@acme.test' }),
        ).toBeInTheDocument();
      }
      // The provider is not a tool of its own.
      expect(screen.queryByRole('region', { name: 'Google' })).not.toBeInTheDocument();
    });

    it('words the callback for the connected tool, and connects a new tool through its own connect path', async () => {
      renderPage({
        path: '/connections?connected=calendar',
        routes: {
          'GET /v1/dashboard/rules': () =>
            json(
              200,
              rules({
                connectors: [
                  GMAIL_CONNECTOR(true),
                  {
                    id: 'calendar',
                    name: 'Google Calendar',
                    description: 'Agents can read and add events.',
                    verb_labels: { read: 'Read events' },
                    connect: { provider: 'google', path: '/v1/connections/google-calendar/start', available: true },
                  },
                ],
              }),
            ),
        },
      });

      expect(
        await screen.findByText('Google Calendar is connected. Your agents can use it now, within your rules.'),
      ).toBeInTheDocument();
      const calendar = screen.getByRole('region', { name: 'Google Calendar' });
      expect(within(calendar).getByRole('link', { name: 'Connect account for Google Calendar' })).toHaveAttribute(
        'href',
        'http://gateway.test/v1/connections/google-calendar/start?connector=calendar&return_to=%2Fconnections',
      );
      expect(within(calendar).getByText('Agents can read and add events.')).toBeInTheDocument();
      // One Google setup row serves both tools.
      const setup = screen.getByText('Gateway setup').closest('details') as HTMLElement;
      expect(within(setup).getAllByRole('heading', { level: 3 })).toHaveLength(1);
      expect(setup).toHaveTextContent('Used by Gmail, Google Calendar');
    });
  });

  it('shows Gateway setup as configured when Gmail can be connected', async () => {
    renderPage();

    await row('priya@acme.test');
    const setup = screen.getByText('Gateway setup').closest('details') as HTMLElement;
    expect(within(setup).getByText('Configured')).toBeInTheDocument();
    expect(setup).not.toHaveTextContent('GOOGLE_CLIENT_ID');
  });

  it('shows an ERROR connection with its status and why it stopped working', async () => {
    renderPage({ connections: [wire({ status: 'ERROR', last_error: 'invalid_grant' })] });

    const mine = within(await row('priya@acme.test'));
    expect(mine.getByText('Error')).toBeInTheDocument();
    expect(mine.queryByText('Connected')).not.toBeInTheDocument();
    expect(mine.getByRole('note')).toHaveTextContent('sign-in for this account expired or was revoked');
    expect(mine.getByRole('note')).toHaveTextContent('Reconnect to fix it.');
    expect(mine.getByRole('note')).not.toHaveTextContent('invalid_grant');
  });

  it('offers Reconnect for an ERROR connection to its owner only', async () => {
    renderPage({
      admin: true,
      connections: [
        wire({ id: 'bad-mine', external_email: 'mine@acme.test', status: 'ERROR', last_error: 'invalid_grant' }),
        wire({ id: 'bad-theirs', user_email: 'sam@acme.test', external_email: 'theirs@acme.test', status: 'ERROR' }),
        wire({ id: 'ok', external_email: 'fine@acme.test' }),
      ],
    });

    const mine = within(await row('mine@acme.test'));
    expect(mine.getByText('Error')).toBeInTheDocument();
    expect(mine.getByRole('link', { name: 'Reconnect mine@acme.test' })).toHaveAttribute('href', START_URL);

    expect(within(await row('theirs@acme.test')).queryByRole('link', { name: /Reconnect/ })).not.toBeInTheDocument();
    expect(within(await row('fine@acme.test')).queryByRole('link', { name: /Reconnect/ })).not.toBeInTheDocument();
  });

  it('shows a success message after returning from Google, then clears the address', async () => {
    renderPage({ path: '/connections?connected=gmail' });

    expect(await screen.findByRole('status')).toHaveTextContent('Gmail is connected');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/connections$/));
  });

  it.each([
    ['access_denied', /chose not to allow access on Google/],
    ['scope_not_granted', /Gmail permissions were unticked/],
    ['no_refresh_token', /myaccount\.google\.com\/permissions, then connect again/],
    ['invalid_state', /Start again with Connect Gmail/],
    ['state_expired', /took too long/],
    ['google_error', /Google reported a problem/],
    ['token_exchange_failed', /didn't accept the sign-in/],
    ['invalid_id_token', /couldn't confirm which Google account/],
    ['something_new', /Gmail couldn't be connected/],
    ['constructor', /Gmail couldn't be connected/],
  ])('explains ?error=%s in plain words', async (code, message) => {
    renderPage({ path: `/connections?error=${code}&connector=gmail` });

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    // The code itself is not shown to the person.
    expect(screen.getByRole('alert')).not.toHaveTextContent(code);
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/connections$/));
  });

  it('shows a load failure instead of an empty list, with a retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderPage({
      routes: {
        'GET /v1/dashboard/connections': () =>
          fail ? apiError(500, 'internal_error', 'Server broke') : json(200, { connections: [wire()] }),
      },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the connections: Server broke");
    expect(screen.queryByText('No accounts connected yet')).not.toBeInTheDocument();
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await row('priya@acme.test')).toBeInTheDocument();
  });
});

describe('Missing gateway configuration', () => {
  it('tells a member who can fix it, with no admin setup action and no Connect account', async () => {
    renderPage({ connections: [], canConnect: false, admin: false });

    expect(await screen.findByText(/isn't set up on this Gatepoint yet/)).toBeInTheDocument();
    expect(screen.getByText(/Ask a workspace admin/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show setup steps' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: CONNECT })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('GOOGLE_CLIENT_ID');
    const setup = screen.getByText('Gateway setup').closest('details') as HTMLElement;
    expect(within(setup).getByText('Not configured')).toBeInTheDocument();
  });

  it('gives an admin the setup steps: the Google client and the vault key', async () => {
    const user = userEvent.setup();
    renderPage({ connections: [], canConnect: false, admin: true });

    await screen.findByText(/isn't set up on this Gatepoint yet/);
    expect(screen.queryByText(/Ask a workspace admin/)).not.toBeInTheDocument();
    const setup = screen.getByText('Gateway setup').closest('details') as HTMLDetailsElement;
    expect(setup.open).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Show setup steps' }));

    expect(setup.open).toBe(true);
    expect(within(setup).getByText('Gateway setup')).toHaveFocus();
    expect(setup).toHaveTextContent('GOOGLE_CLIENT_ID');
    expect(setup).toHaveTextContent('GOOGLE_CLIENT_SECRET');
    expect(setup).toHaveTextContent('VAULT_KEK_V1');
    expect(screen.queryByRole('link', { name: CONNECT })).not.toBeInTheDocument();
  });

  it('still lists the accounts when the tools cannot be read, and says so (negative case)', async () => {
    renderPage({ routes: { 'GET /v1/dashboard/rules': () => apiError(500, 'internal_error', 'Rules broke') } });

    await row('priya@acme.test');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the tools this Gatepoint supports: Rules broke");
    // Without the connector's connect flow there is nothing safe to link to.
    expect(screen.queryByRole('link', { name: CONNECT })).not.toBeInTheDocument();
    expect(screen.queryByText(/isn't set up on this Gatepoint yet/)).not.toBeInTheDocument();
  });
});

describe('Disconnect', () => {
  it('asks first, says it revokes at Google, then calls DELETE and refreshes the list', async () => {
    const user = userEvent.setup();
    let connections = [wire(), OTHERS];
    const api = renderPage({
      routes: {
        'GET /v1/dashboard/connections': () => json(200, { connections }),
        'DELETE /v1/dashboard/connections/c1': () => {
          connections = [OTHERS];
          return json(200, { revoked: true, status: 'REVOKED', upstream_revoked: true });
        },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Disconnect priya@acme.test' }));

    const dialog = await screen.findByRole('dialog', { name: 'Disconnect priya@acme.test?' });
    expect(dialog).toHaveTextContent("revokes Gatepoint's access at Google");
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(screen.queryByText('priya@acme.test')).not.toBeInTheDocument());
    const deletes = api.calls.filter((call) => call.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toBe('http://gateway.test/v1/dashboard/connections/c1');
    expect(deletes[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(await screen.findByText('Disconnected')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the list on screen when the refresh after a disconnect fails', async () => {
    const user = userEvent.setup();
    let reads = 0;
    renderPage({
      routes: {
        'GET /v1/dashboard/connections': () =>
          ++reads === 1
            ? json(200, { connections: [wire(), OTHERS] })
            : apiError(500, 'internal_error', 'Server broke'),
        'DELETE /v1/dashboard/connections/c1': () =>
          json(200, { revoked: true, status: 'REVOKED', upstream_revoked: true }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Disconnect priya@acme.test' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByText('sam.shared@acme.test')).toBeInTheDocument();
    expect(screen.queryByText(/Could not load the connections/)).not.toBeInTheDocument();
  });

  it('sends nothing when the person cancels', async () => {
    const user = userEvent.setup();
    const api = renderPage();

    await user.click(await screen.findByRole('button', { name: 'Disconnect priya@acme.test' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(screen.getByText('priya@acme.test')).toBeInTheDocument();
  });

  it('tells the person when Google did not confirm the revocation', async () => {
    const user = userEvent.setup();
    renderPage({
      routes: {
        'DELETE /v1/dashboard/connections/c1': () =>
          json(200, { revoked: true, status: 'REVOKED', upstream_revoked: false }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Disconnect priya@acme.test' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));

    // Radix briefly renders a second, screen-reader-only copy of a new toast, so allow either count.
    expect((await screen.findAllByText('Disconnected, but Google did not confirm')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/myaccount\.google\.com\/permissions to be sure/).length).toBeGreaterThan(0);
  });

  it('keeps the row and explains a refusal', async () => {
    const user = userEvent.setup();
    renderPage({
      routes: { 'DELETE /v1/dashboard/connections/c1': () => apiError(403, 'insufficient_role', 'nope') },
    });

    await user.click(await screen.findByRole('button', { name: 'Disconnect priya@acme.test' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Only the person who connected this account, or a workspace admin, can disconnect it.',
    );
    expect(screen.getByText('priya@acme.test')).toBeInTheDocument();
  });

  it('shows Disconnect only to the owner or an admin', async () => {
    // A member: only their own connection.
    renderPage({ admin: false });
    await row('priya@acme.test');
    expect(screen.getByRole('button', { name: 'Disconnect priya@acme.test' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect sam.shared@acme.test' })).not.toBeInTheDocument();
  });

  it("shows an admin Disconnect on everyone's connections", async () => {
    renderPage({ admin: true });

    await row('priya@acme.test');
    expect(screen.getByRole('button', { name: 'Disconnect priya@acme.test' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disconnect sam.shared@acme.test' })).toBeInTheDocument();
  });

  it('offers Disconnect and Reconnect when it cannot tell who the person is (Google sign-in stores no email); the gateway decides', async () => {
    window.localStorage.removeItem('gatepoint.portalEmail');
    renderPage({ admin: false, connections: [wire({ status: 'ERROR' })] });

    await row('priya@acme.test');
    expect(screen.getByRole('button', { name: 'Disconnect priya@acme.test' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reconnect priya@acme.test' })).toBeInTheDocument();
    expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
  });
});

describe('GitHub', () => {
  const GITHUB_CONNECTOR = (available: boolean) => ({
    id: 'github',
    name: 'GitHub',
    description: 'Agents can read code, open issues and pull requests in the repositories you pick.',
    verb_labels: {},
    connect: { provider: 'github', path: '/v1/connections/github/start', available },
  });
  const GITHUB_ACCOUNT = wire({
    id: 'gh1',
    connector_id: 'github',
    external_email: 'octo-priya',
    granted_scopes: ['contents:read', 'contents:write', 'issues:read', 'metadata:read'],
  });
  const withGitHub = (available: boolean, admin = false) => ({
    'GET /v1/dashboard/rules': () =>
      json(200, rules({ admin, connectors: [GMAIL_CONNECTOR(true), GITHUB_CONNECTOR(available)] })),
  });

  it('shows Connect account for GitHub and the connected login with what agents can do', async () => {
    renderPage({ connections: [wire(), GITHUB_ACCOUNT], routes: withGitHub(true) });

    const github = within(await screen.findByRole('region', { name: 'GitHub' }));
    expect(github.getByRole('link', { name: 'Connect account for GitHub' })).toHaveAttribute(
      'href',
      'http://gateway.test/v1/connections/github/start?connector=github&return_to=%2Fconnections',
    );
    const account = within(await row('octo-priya'));
    expect(account.getByText('Connected')).toBeInTheDocument();
    expect(account.getByText(/Read code · Change code and branches · Read issues/)).toBeInTheDocument();
  });

  it('says why a GitHub connection stopped working, without the code', async () => {
    renderPage({
      connections: [{ ...GITHUB_ACCOUNT, status: 'ERROR', last_error: 'bad_refresh_token' }],
      routes: withGitHub(true),
    });

    const account = within(await row('octo-priya'));
    expect(account.getByRole('note')).toHaveTextContent("GitHub's sign-in for this account expired or was revoked");
    expect(account.getByRole('note')).not.toHaveTextContent('bad_refresh_token');
  });

  it.each([
    ['app_not_installed', /wasn't installed on any GitHub account/],
    ['install_requested', /waiting for an owner of that GitHub organization/],
    ['access_denied', /chose not to allow access on GitHub/],
    ['no_refresh_token', /Expire user authorization tokens/],
    ['invalid_state', /Start again with Connect GitHub/],
  ])('explains ?error=%s&connector=github', async (code, message) => {
    renderPage({ path: `/connections?error=${code}&connector=github`, routes: withGitHub(true) });

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByRole('alert')).not.toHaveTextContent(code);
  });

  it('gives an admin the GitHub App setup steps when the gateway has no app', async () => {
    const user = userEvent.setup();
    renderPage({ connections: [wire()], admin: true, routes: withGitHub(false, true) });

    expect(await screen.findByText("Connecting GitHub isn't set up on this Gatepoint yet.")).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Connect account for GitHub' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show setup steps' }));
    const setup = screen.getByText('Gateway setup').closest('details') as HTMLElement;
    expect(setup).toHaveTextContent('GITHUB_APP_CLIENT_SECRET');
    expect(setup).toHaveTextContent('docs/setup/GITHUB_APP.md');
  });
});
