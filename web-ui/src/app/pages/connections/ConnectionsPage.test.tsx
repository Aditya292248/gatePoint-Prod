// The Connections page against a stubbed gateway. Every tool, its connect flow and its actions come
// from GET /v1/dashboard/rules (the connector manifests), the accounts from GET /v1/dashboard/connections:
// the catalog (a tile per tool with its state, All / Connected tabs and a search) and each tool's page
// (its accounts: what agents can do, status, last used, owner; its actions with their default rule);
// Connect account and Reconnect go to the connector's connect path with return_to=the tool's page; each
// error code from the callback shows its own message; Disconnect asks first, says it revokes at the
// provider, then calls DELETE /v1/dashboard/connections/:id. When the gateway can't run a provider's
// connect flow, instance admins get Gateway setup (one form per provider, generated from GET
// /v1/admin/providers) and everyone else is told who can fix it. The form saves with PUT, shows a saved
// secret as "•••• set" with Replace (and does not send it unless replaced), and a provider the
// environment sets as read-only.
// Negative cases: Cancel sends nothing; a member who is neither the owner nor an admin sees no
// Disconnect (and only the owner gets Reconnect); a refused disconnect keeps the row and says why;
// an unknown or inherited error code (?error=constructor) gets the generic message, not a crash; a
// member, and a workspace admin who is not an instance admin (403), never see Gateway setup; a refused
// save keeps the form and says why.
import type React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../../context/AuthContext';
import { ALL_AGENTS } from '../../data/types';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import ConnectionsPage from './ConnectionsPage';

const START_URL = 'http://gateway.test/v1/connections/google/start?connector=gmail&return_to=%2Fconnections%2Fgmail';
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

const providerField = (key: string, label: string, env: string, secret = false) => ({ key, label, env, secret });

const PROVIDER_SPECS = {
  google: {
    name: 'Google',
    purpose: 'An OAuth client for connecting Google accounts.',
    fields: [
      providerField('clientId', 'Client ID', 'GOOGLE_CLIENT_ID'),
      providerField('clientSecret', 'Client secret', 'GOOGLE_CLIENT_SECRET', true),
    ],
    callback_urls: [
      'https://gatepoint.test/v1/connections/google/callback',
      'https://gatepoint.test/v1/portal/google/callback',
    ],
    docs_url: 'https://console.cloud.google.com/apis/credentials',
    create_app: null,
  },
  github: {
    name: 'GitHub',
    purpose: 'A GitHub App that people install on their repositories.',
    fields: [
      providerField('appId', 'App ID', 'GITHUB_APP_ID'),
      providerField('clientId', 'Client ID', 'GITHUB_APP_CLIENT_ID'),
      providerField('clientSecret', 'Client secret', 'GITHUB_APP_CLIENT_SECRET', true),
      providerField('slug', 'App slug', 'GITHUB_APP_SLUG'),
    ],
    callback_urls: ['https://gatepoint.test/v1/connections/github/callback'],
    docs_url: 'https://github.com/settings/apps/new',
    create_app: 'github',
  },
  slack: {
    name: 'Slack',
    purpose: 'A Slack app that posts approval requests.',
    fields: [
      providerField('clientId', 'Client ID', 'SLACK_CLIENT_ID'),
      providerField('clientSecret', 'Client secret', 'SLACK_CLIENT_SECRET', true),
      providerField('signingSecret', 'Signing secret', 'SLACK_SIGNING_SECRET', true),
    ],
    callback_urls: ['https://gatepoint.test/v1/dashboard/slack/callback'],
    docs_url: 'https://api.slack.com/apps',
    create_app: null,
  },
};

/** One provider as GET /v1/admin/providers sends it. */
const providerWire = (
  id: keyof typeof PROVIDER_SPECS,
  source: 'env' | 'dashboard' | 'none',
  values: Record<string, string | null | { set: boolean }> = {},
  extra: Record<string, unknown> = {},
) => {
  const spec = PROVIDER_SPECS[id];
  const empty = Object.fromEntries(spec.fields.map((f) => [f.key, f.secret ? { set: false } : null]));
  return {
    id,
    ...spec,
    status: { configured: source !== 'none', source },
    values: { ...empty, ...values },
    // As the gateway reports it; a test of an older gateway passes connect: undefined.
    connect: { connected: false, last_attempt_unfinished_at: null },
    ...extra,
  };
};

const providersList = (providers: unknown[], vaultConfigured = true) => ({
  vault_configured: vaultConfigured,
  providers,
});

const Where: React.FC = () => <p data-testid="where">{useLocation().pathname + useLocation().search}</p>;

function renderPage({
  connections = [wire(), OTHERS],
  admin = false,
  canConnect = true,
  path = '/connections/gmail',
  routes = {},
  providers = null,
}: {
  connections?: unknown[];
  admin?: boolean;
  canConnect?: boolean;
  path?: string;
  routes?: Parameters<typeof stubFetch>[0];
  /** GET /v1/admin/providers for an instance admin; null answers 403 not_instance_admin. */
  providers?: unknown[] | null;
} = {}) {
  const api = stubFetch({
    'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't1', name: 'Acme' } }),
    'GET /v1/dashboard/connections': () => json(200, { connections }),
    'GET /v1/dashboard/rules': () => json(200, rules({ admin, canConnect })),
    'GET /v1/admin/providers': () =>
      providers ? json(200, providersList(providers)) : apiError(403, 'not_instance_admin'),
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
            <Route path="/connections/:toolId" element={<ConnectionsPage />} />
          </Routes>
          <Where />
        </ToastProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
  return api;
}

const CONNECT = 'Connect account for Gmail';

/** One All agents rule as GET /v1/dashboard/rules sends it. */
const cell = (actionId: string, effect: 'ALLOW' | 'ASK' | 'BLOCK') => ({
  agent_key: ALL_AGENTS,
  action_id: actionId,
  effect,
  source: 'cell',
  decided_by: null,
  overridden_by: null,
  conditions: [],
  inherited_conditions: [],
  custom: false,
  policy_missing: false,
  policy_id: 'p-' + actionId,
  policy_version: 1,
  updated_by_user_id: null,
  updated_at: null,
});

/** What a connection row says agents can do, one chip per action. */
const abilities = (rowQueries: ReturnType<typeof within>, email: string) =>
  rowQueries
    .getAllByRole('listitem')
    .filter(
      (item: HTMLElement) => item.closest('ul')?.getAttribute('aria-label') === `What agents can do with ${email}`,
    )
    .map((item: HTMLElement) => item.textContent);

/** The value (dd) of one term (dt) in an open tool row. */
const definition = (rowQueries: ReturnType<typeof within>, term: string) =>
  rowQueries.getByText(term, { selector: 'dt' }).nextElementSibling as HTMLElement;

const row = async (email: string) =>
  (await screen.findByRole('heading', { name: email, level: 3 })).closest('li') as HTMLElement;

/** Opens an account's ⋯ menu and returns it. */
const menuOf = async (user: ReturnType<typeof userEvent.setup>, email: string) => {
  await user.click(await screen.findByRole('button', { name: `Actions for ${email}` }));
  return within(screen.getByRole('menu', { name: `Actions for ${email}` }));
};

const disconnect = async (user: ReturnType<typeof userEvent.setup>, email: string) =>
  user.click((await menuOf(user, email)).getByRole('menuitem', { name: 'Disconnect' }));

/** A tool's tile in the catalog. */
const tile = async (name: string) =>
  within(
    (await within(await screen.findByRole('tabpanel')).findByRole('heading', { name, level: 3 })).closest(
      'li',
    ) as HTMLElement,
  );

/** The tool names on the catalog's tiles, in order. */
const tileNames = () =>
  within(screen.getByRole('tabpanel'))
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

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
    expect(mine.getByText('In use')).toBeInTheDocument();
    expect(abilities(mine, 'priya@acme.test')).toEqual(['Search email', 'Read an email', 'Forward an email']);
    expect(mine.getByText(/Connected by me@acme\.test \(you\)/)).toBeInTheDocument();
    expect(mine.getByText('Last used 2 h ago')).toBeInTheDocument();
    // The sign-in scopes only identify the account: they are not listed as permissions.
    expect(mine.queryByText(/openid/i)).not.toBeInTheDocument();

    const theirs = within(await row('sam.shared@acme.test'));
    expect(theirs.getByText(/Connected by sam@acme\.test/)).toBeInTheDocument();
    expect(theirs.queryByText(/\(you\)/)).not.toBeInTheDocument();
    expect(theirs.getByText('Not used yet')).toBeInTheDocument();
    // Read-only: no draft and no forward (which also needs the send scope).
    expect(abilities(theirs, 'sam.shared@acme.test')).toEqual(['Search email', 'Read an email']);
  });

  it('hides disconnected accounts', async () => {
    renderPage({ connections: [wire(), wire({ id: 'gone', external_email: 'old@acme.test', status: 'REVOKED' })] });

    await row('priya@acme.test');
    expect(screen.queryByText('old@acme.test')).not.toBeInTheDocument();
  });

  it("shows a tool's page with its description and Connect account, and no accounts list before one is connected", async () => {
    renderPage({ connections: [] });

    expect(await screen.findByRole('heading', { name: 'Gmail', level: 1 })).toBeInTheDocument();
    expect(
      screen.getByText('Agents can search and read email, write drafts and forward messages.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: CONNECT })).toHaveAttribute('href', START_URL);
    expect(screen.queryByRole('list', { name: 'Connected Gmail accounts' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All tools' })).toHaveAttribute('href', '/connections');
  });

  it("sends Connect account to the gateway start URL, returning to the tool's page", async () => {
    renderPage();

    await row('priya@acme.test');
    const connect = screen.getAllByRole('link', { name: 'Connect another account for Gmail' });
    expect(connect).toHaveLength(1);
    expect(connect[0]).toHaveAttribute('href', START_URL);
  });

  it('lists every tool as a tile with its number of actions and what can be done with it', async () => {
    renderPage({ path: '/connections', connections: [] });

    const gmail = await tile('Gmail');
    expect(gmail.getByText('4 actions')).toBeInTheDocument();
    expect(gmail.getByRole('link', { name: 'Connect a Gmail account' })).toHaveAttribute('href', START_URL);
    expect(gmail.getByRole('link', { name: 'Gmail' })).toHaveAttribute('href', '/connections/gmail');
    expect(screen.getByRole('heading', { name: 'Tools', level: 1 })).toBeInTheDocument();
  });

  it('filters the catalog by Connected and by search, and says when nothing matches', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/connections',
      connections: [wire()],
      routes: {
        'GET /v1/dashboard/rules': () =>
          json(
            200,
            rules({
              connectors: [
                GMAIL_CONNECTOR(true),
                { id: 'notion', name: 'Notion', description: null, verb_labels: {}, connect: null },
              ],
            }),
          ),
      },
    });

    await tile('Gmail');
    expect(tileNames()).toEqual(['Gmail', 'Notion']);
    expect((await tile('Gmail')).getByText('Connected')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /Connected/ }));
    expect(tileNames()).toEqual(['Gmail']);
    await user.click(screen.getByRole('tab', { name: /All/ }));
    await user.type(screen.getByRole('searchbox', { name: 'Search tools' }), 'noti');
    expect(tileNames()).toEqual(['Notion']);
    await user.type(screen.getByRole('searchbox', { name: 'Search tools' }), 'xyz');
    expect(screen.getByRole('heading', { name: 'No tools match your search' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(tileNames()).toEqual(['Gmail', 'Notion']);
  });

  it('says a link to a tool this Gatepoint does not have is wrong, instead of a blank page', async () => {
    renderPage({ path: '/connections/nope', connections: [] });

    expect(await screen.findByRole('heading', { name: "This tool isn't on this Gatepoint" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See all tools' })).toHaveAttribute('href', '/connections');
  });

  it('has no note pointing to Permissions under the tools', async () => {
    renderPage();

    await row('priya@acme.test');
    expect(screen.queryByText(/Rules for each tool's actions are managed in/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Permissions' })).not.toBeInTheDocument();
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

    it('shows a tile per tool in the gateway order, each with its state', async () => {
      renderPage({
        path: '/connections',
        connections: [wire(), wire({ id: 'c-cal', connector_id: 'calendar', external_email: 'team@acme.test' })],
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      await tile('Gmail');
      expect(tileNames()).toEqual(['Gmail', 'Google Calendar']);
      expect((await tile('Google Calendar')).getByText('Connected')).toBeInTheDocument();
    });

    it('says a tool this page cannot connect yet is not available here, with no Connect button (negative case)', async () => {
      renderPage({
        path: '/connections',
        connections: [],
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      const calendar = await tile('Google Calendar');
      expect(calendar.getByText('Not available')).toBeInTheDocument();
      expect(calendar.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
      expect(calendar.queryByRole('button')).not.toBeInTheDocument();
      // Gmail keeps its own Connect.
      expect((await tile('Gmail')).getByRole('link', { name: 'Connect a Gmail account' })).toBeInTheDocument();
    });

    it('says so on the page of a tool this page cannot connect yet (negative case)', async () => {
      renderPage({
        path: '/connections/calendar',
        connections: [],
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      expect(await screen.findByRole('note')).toHaveTextContent(
        "Connecting Google Calendar from this page isn't available yet.",
      );
      expect(screen.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
    });

    it('lists an account under its own tool, and still shows a tool the gateway no longer lists when an account uses it', async () => {
      renderPage({
        path: '/connections/calendar',
        connections: [wire(), wire({ id: 'c-cal', connector_id: 'calendar', external_email: 'team@acme.test' })],
        routes: withTools([{ id: 'gmail', name: 'Gmail' }]),
      });

      expect(await row('team@acme.test')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Calendar', level: 1 })).toBeInTheDocument();
      expect(screen.queryByText('priya@acme.test')).not.toBeInTheDocument();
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

      expect(await row('priya@acme.test')).toBeInTheDocument();
    });

    it('marks every tool one Google account serves as connected in the catalog', async () => {
      renderPage({
        path: '/connections',
        connections: [
          wire({ id: 'c-google', connector_id: 'google', provider: 'google', connector_ids: ['gmail', 'calendar'] }),
        ],
        routes: withTools([
          { id: 'gmail', name: 'Gmail' },
          { id: 'calendar', name: 'Google Calendar' },
        ]),
      });

      for (const name of ['Gmail', 'Google Calendar']) {
        expect((await tile(name)).getByText('Connected')).toBeInTheDocument();
      }
      // The provider is not a tool of its own.
      expect(tileNames()).toEqual(['Gmail', 'Google Calendar']);
    });

    it('words the callback for the connected tool, and connects a new tool through its own connect path', async () => {
      renderPage({
        path: '/connections?connected=calendar',
        providers: [providerWire('google', 'env', { clientId: 'env-client' })],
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
      const calendar = await tile('Google Calendar');
      expect(calendar.getByRole('link', { name: 'Connect a Google Calendar account' })).toHaveAttribute(
        'href',
        'http://gateway.test/v1/connections/google-calendar/start?connector=calendar&return_to=%2Fconnections%2Fcalendar',
      );
      // One Google setup row serves both tools.
      const setup = screen.getByText('Gateway setup').closest('details') as HTMLElement;
      expect(within(setup).getAllByRole('heading', { level: 3 })).toHaveLength(1);
      expect(within(setup).getByRole('region', { name: 'Google setup' })).toHaveTextContent(
        'Used by Gmail, Google Calendar.',
      );
    });
  });

  it('shows a provider the environment sets as configured and read-only, with its callback URLs', async () => {
    renderPage({
      path: '/connections',
      admin: true,
      providers: [providerWire('google', 'env', { clientId: 'env-client', clientSecret: { set: true } })],
    });

    await screen.findByRole('region', { name: 'Google setup' });
    const google = within(screen.getByRole('region', { name: 'Google setup' }));
    expect(google.getByText('Set up — not yet connected')).toBeInTheDocument();
    expect(google.getByText('Set by environment (read-only)')).toBeInTheDocument();
    expect(google.getByText('GOOGLE_CLIENT_ID')).toBeInTheDocument();
    expect(google.getByText('env-client')).toBeInTheDocument();
    expect(google.getByText('•••• set')).toBeInTheDocument();
    expect(google.queryByRole('textbox')).not.toBeInTheDocument();
    expect(google.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
    for (const url of [
      'https://gatepoint.test/v1/connections/google/callback',
      'https://gatepoint.test/v1/portal/google/callback',
    ]) {
      expect(google.getByRole('button', { name: `Copy the Google callback URL ${url}` })).toBeInTheDocument();
    }
  });

  it('shows an ERROR connection with its status and why it stopped working', async () => {
    renderPage({ connections: [wire({ status: 'ERROR', last_error: 'invalid_grant' })] });

    const mine = within(await row('priya@acme.test'));
    expect(mine.getByText('Needs attention')).toBeInTheDocument();
    expect(mine.queryByText('In use')).not.toBeInTheDocument();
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
    expect(mine.getByText('Needs attention')).toBeInTheDocument();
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
    ['required_scope_missing', /didn't give Gatepoint a permission it needs/],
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
    renderPage({ path: '/connections', connections: [], canConnect: false, admin: false });

    expect(await screen.findByText('No tools set up yet')).toBeInTheDocument();
    expect((await tile('Gmail')).getByText('Not set up')).toBeInTheDocument();
    expect(screen.getByText(/Ask whoever runs this Gatepoint server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Gateway setup/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: CONNECT })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('GOOGLE_CLIENT_ID');
    expect(screen.queryByText('Gateway setup')).not.toBeInTheDocument();
  });

  it('gives a workspace admin who is not an instance admin no Gateway setup (negative case)', async () => {
    renderPage({ path: '/connections', connections: [], canConnect: false, admin: true, providers: null });

    expect(await screen.findByText(/Ask whoever runs this Gatepoint server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Gateway setup/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Gateway setup')).not.toBeInTheDocument();
  });

  it('gives an instance admin a form generated from the spec, and saves it with PUT', async () => {
    const user = userEvent.setup();
    let configured = false;
    const saved = () => providerWire('google', 'dashboard', { clientId: 'new-client', clientSecret: { set: true } });
    const api = renderPage({
      path: '/connections',
      connections: [],
      canConnect: false,
      admin: true,
      routes: {
        'GET /v1/admin/providers': () =>
          json(
            200,
            providersList([configured ? saved() : providerWire('google', 'none'), providerWire('slack', 'none')]),
          ),
        'PUT /v1/admin/providers/google': () => {
          configured = true;
          return json(200, { provider: saved() });
        },
      },
    });

    await screen.findByText('No tools set up yet');
    const setup = screen.getByText('Gateway setup').closest('details') as HTMLDetailsElement;
    expect(setup.open).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Open Gateway setup' }));
    expect(setup.open).toBe(true);
    expect(within(setup).getByText('Gateway setup')).toHaveFocus();

    const google = within(within(setup).getByRole('region', { name: 'Google setup' }));
    expect(google.getByText('Not set up')).toBeInTheDocument();
    expect(google.getByRole('link', { name: /console\.cloud\.google\.com/ })).toHaveAttribute(
      'href',
      'https://console.cloud.google.com/apis/credentials',
    );
    // Slack is listed too, though no tool on this page connects through it.
    expect(within(setup).getByRole('region', { name: 'Slack setup' })).toBeInTheDocument();

    await user.type(google.getByLabelText(/Client ID/), 'new-client');
    await user.type(google.getByLabelText(/Client secret/), 'new-secret');
    expect(google.getByLabelText(/Client secret/)).toHaveAttribute('type', 'password');
    await user.click(google.getByRole('button', { name: 'Save Google' }));

    await waitFor(() => expect(api.calls.some((call) => call.method === 'PUT')).toBe(true));
    const putCall = api.calls.find((call) => call.method === 'PUT');
    expect(putCall?.path).toBe('/v1/admin/providers/google');
    expect(putCall?.body).toEqual({ values: { clientId: 'new-client', clientSecret: 'new-secret' } });
    expect(putCall?.headers['x-csrf-token']).toBe('csrf-token');
    const after = within(screen.getByRole('region', { name: 'Google setup' }));
    expect(await after.findByText('Set up — not yet connected')).toBeInTheDocument();
    expect(after.getByText('•••• set')).toBeInTheDocument();
  });

  it('keeps a saved secret unless Replace is used, and can remove the saved values', async () => {
    const user = userEvent.setup();
    const api = renderPage({
      path: '/connections',
      admin: true,
      providers: [
        providerWire('github', 'dashboard', {
          appId: '42',
          clientId: 'Iv1.saved',
          clientSecret: { set: true },
          slug: 'saved-app',
        }),
      ],
      routes: {
        'PUT /v1/admin/providers/github': () => json(200, { provider: providerWire('github', 'dashboard') }),
        'DELETE /v1/admin/providers/github': () => json(200, { provider: providerWire('github', 'none') }),
      },
    });

    const github = within(await screen.findByRole('region', { name: 'GitHub setup' }));
    expect(github.getByLabelText(/App ID/)).toHaveValue('42');
    expect(github.getByText('•••• set')).toBeInTheDocument();
    expect(github.queryByRole('textbox', { name: /Client secret/ })).not.toBeInTheDocument();

    await user.clear(github.getByLabelText(/Client ID/));
    await user.type(github.getByLabelText(/Client ID/), 'Iv1.new');
    await user.click(github.getByRole('button', { name: 'Save GitHub' }));
    await waitFor(() => expect(api.calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(api.calls.find((call) => call.method === 'PUT')?.body).toEqual({
      values: { appId: '42', clientId: 'Iv1.new', slug: 'saved-app' },
    });

    await user.click(github.getByRole('button', { name: 'Replace Client secret' }));
    await user.type(github.getByLabelText(/Client secret/), 'rotated');
    await user.click(github.getByRole('button', { name: 'Save GitHub' }));
    await waitFor(() => expect(api.calls.filter((call) => call.method === 'PUT')).toHaveLength(2));
    expect(api.calls.filter((call) => call.method === 'PUT')[1].body).toMatchObject({
      values: { clientSecret: 'rotated' },
    });

    await user.click(github.getByRole('button', { name: 'Remove provider' }));
    // It asks once more before anything is removed.
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);
    await user.click(github.getByRole('button', { name: 'Remove GitHub' }));
    await waitFor(() => expect(api.calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(api.calls.find((call) => call.method === 'DELETE')?.path).toBe('/v1/admin/providers/github');
  });

  it('keeps the form and says why when the gateway refuses a save (negative case)', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/connections',
      admin: true,
      providers: [providerWire('google', 'none')],
      routes: {
        'PUT /v1/admin/providers/google': () => apiError(400, 'missing_field', 'Google needs Client secret.'),
      },
    });

    const google = within(await screen.findByRole('region', { name: 'Google setup' }));
    await user.type(google.getByLabelText(/Client ID/), 'only-the-id');
    await user.click(google.getByRole('button', { name: 'Save Google' }));
    expect(await google.findByRole('alert')).toHaveTextContent('Google needs Client secret.');
    expect(google.getByLabelText(/Client ID/)).toHaveValue('only-the-id');
  });

  it('says the vault key is missing and disables saving without it', async () => {
    renderPage({
      path: '/connections',
      admin: true,
      routes: {
        'GET /v1/admin/providers': () => json(200, providersList([providerWire('google', 'none')], false)),
      },
    });

    expect(await screen.findByText('The credential vault has no key')).toBeInTheDocument();
    expect(screen.getByText('Gateway setup').closest('details')).toHaveTextContent('VAULT_KEK_V1');
    expect(screen.getByRole('button', { name: 'Save Google' })).toBeDisabled();
  });

  describe('only tools that are set up, or have accounts, can be connected', () => {
    const CONNECTORS = (gmail: boolean, github: boolean) => [
      GMAIL_CONNECTOR(gmail),
      {
        id: 'github',
        name: 'GitHub',
        description: null,
        verb_labels: {},
        connect: { provider: 'github', path: '/v1/connections/github/start', available: github },
      },
      {
        id: 'notion',
        name: 'Notion',
        description: null,
        verb_labels: {},
        connect: { provider: 'notion', path: '/v1/connections/notion/start', available: false },
      },
    ];
    const withConnectors = (gmail: boolean, github: boolean, admin = false) => ({
      'GET /v1/dashboard/rules': () => json(200, rules({ admin, connectors: CONNECTORS(gmail, github) })),
    });

    it('shows one first-run note and every tool as a tile to set up when nothing is set up (negative case)', async () => {
      const user = userEvent.setup();
      renderPage({
        path: '/connections',
        connections: [],
        admin: true,
        providers: [providerWire('google', 'none'), providerWire('github', 'none')],
        routes: withConnectors(false, false, true),
      });

      expect(await screen.findByText('No tools set up yet')).toBeInTheDocument();
      expect(screen.getAllByText('No tools set up yet')).toHaveLength(1);
      expect(tileNames()).toEqual(['Gmail', 'GitHub', 'Notion']);
      for (const name of ['Gmail', 'GitHub', 'Notion']) {
        expect((await tile(name)).getByRole('button', { name: `Set up ${name}` })).toBeInTheDocument();
      }
      expect(screen.queryByRole('link', { name: /^Connect/ })).not.toBeInTheDocument();
      expect(screen.queryByText(/isn't set up on this Gatepoint/)).not.toBeInTheDocument();

      const setup = screen.getByText('Gateway setup').closest('details') as HTMLDetailsElement;
      await user.click(screen.getByRole('button', { name: 'Open Gateway setup' }));
      expect(setup.open).toBe(true);
    });

    it('opens Gateway setup for a tool whose provider has no setup form here, not a dead click', async () => {
      const user = userEvent.setup();
      renderPage({
        path: '/connections',
        connections: [],
        admin: true,
        providers: [providerWire('google', 'none'), providerWire('github', 'none')],
        routes: withConnectors(false, false, true),
      });

      await user.click(await screen.findByRole('button', { name: 'Set up Notion' }));
      expect((screen.getByText('Gateway setup').closest('details') as HTMLDetailsElement).open).toBe(true);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('offers Connect only on the tool that is set up, and tells a member the rest are not set up', async () => {
      renderPage({ path: '/connections', connections: [], routes: withConnectors(false, true) });

      expect((await tile('GitHub')).getByRole('link', { name: 'Connect a GitHub account' })).toBeInTheDocument();
      for (const name of ['Gmail', 'Notion']) {
        const other = await tile(name);
        expect(other.getByText('Not set up')).toBeInTheDocument();
        expect(other.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
      }
      expect(screen.queryByText('No tools set up yet')).not.toBeInTheDocument();
      // A member gets no setup action.
      expect(screen.queryByRole('button', { name: /Set up/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Gateway setup/ })).not.toBeInTheDocument();
    });

    it('tells a member on a tool page who can set it up, with no Connect account', async () => {
      renderPage({ path: '/connections/gmail', connections: [], routes: withConnectors(false, true) });

      expect(await screen.findByRole('note')).toHaveTextContent(
        'Ask whoever runs this Gatepoint server to set up Google sign-in and the credential vault',
      );
      expect(screen.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
    });

    it('still shows the accounts of a tool that is not set up any more, and says why no one can connect another', async () => {
      renderPage({ connections: [wire()], routes: withConnectors(false, false) });

      expect(await row('priya@acme.test')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
      expect(screen.getByText("Connecting Gmail isn't set up on this Gatepoint any more.")).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Gmail', level: 1 })).toBeInTheDocument();
    });
  });

  it('still lists the accounts when the tools cannot be read, and says so (negative case)', async () => {
    renderPage({ routes: { 'GET /v1/dashboard/rules': () => apiError(500, 'internal_error', 'Rules broke') } });

    await row('priya@acme.test');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the tools this Gatepoint supports: Rules broke");
    // Without the connector's connect flow there is nothing safe to link to.
    expect(screen.queryByRole('link', { name: CONNECT })).not.toBeInTheDocument();
    expect(screen.queryByText(/isn't set up on this Gatepoint/)).not.toBeInTheDocument();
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

    await disconnect(user, 'priya@acme.test');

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

    await disconnect(user, 'priya@acme.test');
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(reads).toBe(2));
    expect(screen.getByText('sam.shared@acme.test')).toBeInTheDocument();
    expect(screen.queryByText(/Could not load the connections/)).not.toBeInTheDocument();
  });

  it('sends nothing when the person cancels', async () => {
    const user = userEvent.setup();
    const api = renderPage();

    await disconnect(user, 'priya@acme.test');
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

    await disconnect(user, 'priya@acme.test');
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

    await disconnect(user, 'priya@acme.test');
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Only the person who connected this account, or a workspace admin, can disconnect it.',
    );
    expect(screen.getByText('priya@acme.test')).toBeInTheDocument();
  });

  it('lets the account menu open past the accounts panel instead of being cut off', async () => {
    renderPage();
    await row('priya@acme.test');
    // The card around the rows, the one that would clip, lets the menu out.
    expect(screen.getByRole('list', { name: 'Connected Gmail accounts' }).parentElement).toHaveClass(
      '!overflow-visible',
    );
  });

  it('shows Disconnect only to the owner or an admin', async () => {
    const user = userEvent.setup();
    // A member: only their own connection, which they can also reconnect.
    renderPage({ admin: false });
    await row('priya@acme.test');
    const mine = await menuOf(user, 'priya@acme.test');
    expect(mine.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Reconnect', 'Disconnect']);
    expect(mine.getByRole('menuitem', { name: 'Reconnect' })).toHaveAttribute('href', START_URL);
    // Someone else's account has nothing this member may do, so no menu at all.
    expect(screen.queryByRole('button', { name: 'Actions for sam.shared@acme.test' })).not.toBeInTheDocument();
  });

  it("shows an admin Disconnect on everyone's connections", async () => {
    const user = userEvent.setup();
    renderPage({ admin: true });

    await row('priya@acme.test');
    expect((await menuOf(user, 'priya@acme.test')).getByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    const theirs = await menuOf(user, 'sam.shared@acme.test');
    expect(theirs.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Disconnect']);
  });

  it('offers Disconnect and Reconnect when it cannot tell who the person is (Google sign-in stores no email); the gateway decides', async () => {
    const user = userEvent.setup();
    window.localStorage.removeItem('gatepoint.portalEmail');
    renderPage({ admin: false, connections: [wire({ status: 'ERROR' })] });

    await row('priya@acme.test');
    expect(screen.getByRole('link', { name: 'Reconnect priya@acme.test' })).toBeInTheDocument();
    expect((await menuOf(user, 'priya@acme.test')).getByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByText(/\(you\)/)).not.toBeInTheDocument();
  });
});

describe("A tool's tools list", () => {
  type Effect = 'ALLOW' | 'ASK' | 'BLOCK';
  const tiered = (id: string, verb: string, title: string, tier: string, effect: Effect) => ({
    ...action(id, verb, title, []),
    description: `${title} (what it does).`,
    risk_tier: tier,
    default_effect: effect,
    args: id === 'gmail.forward' ? ['messageId', 'to'] : [],
  });
  const ACTIONS = (readDefault: Effect = 'ALLOW') => [
    tiered('gmail.search_messages', 'read', 'Search email', 'READ', readDefault),
    tiered('gmail.get_message', 'read', 'Read an email', 'READ', readDefault),
    tiered('gmail.create_draft', 'create', 'Create a draft', 'WRITE', 'ASK'),
    tiered('gmail.forward', 'send', 'Forward an email', 'WRITE', 'ASK'),
  ];

  /**
   * A gateway that keeps the All agents cells: GET /v1/dashboard/rules answers from them, and
   * PATCH /v1/dashboard/rules/* writes them, as the grid save does.
   */
  function gateway({
    admin = true,
    readDefault = 'ALLOW' as Effect,
    start = {} as Record<string, Effect>,
    agents = [] as Array<{ key: string; name: string; kind: 'SDK' | 'MCP_CLIENT' | null }>,
    agentCells = [] as unknown[],
    extra = {} as Record<string, Record<string, unknown>>,
  } = {}) {
    const actions = ACTIONS(readDefault);
    const cells: Record<string, Effect> = Object.fromEntries(actions.map((a) => [a.id, a.default_effect]));
    Object.assign(cells, start);
    // Extra fields of a "*" cell (conditions, a hand-written policy); a save replaces them.
    const extras = { ...extra };
    const api = renderPage({
      admin,
      routes: {
        'GET /v1/dashboard/rules': () =>
          json(200, {
            ...rules({ admin, actions }),
            agents: [{ key: ALL_AGENTS, name: 'All agents', kind: null }, ...agents],
            cells: [
              ...Object.entries(cells).map(([id, effect]) => ({ ...cell(id, effect), ...extras[id] })),
              ...agentCells,
            ],
          }),
        'PATCH /v1/dashboard/rules/*': (call) => {
          for (const change of (call.body as { changes: Array<{ action_id: string; effect: Effect }> }).changes) {
            cells[change.action_id] = change.effect;
            delete extras[change.action_id];
          }
          return json(200, { saved: [], cleared: [], unchanged: [] });
        },
      },
    });
    const patches = () =>
      api.calls
        .filter((c) => c.method === 'PATCH')
        .map((c) => (c.body as { changes: Array<{ action_id: string; effect: string }> }).changes);
    return { cells, patches };
  }

  const toolRow = async (title: string) =>
    within((await screen.findByRole('checkbox', { name: new RegExp(`^${title}:`) })).closest('li') as HTMLElement);

  it('lists each tool with its tick, its own rule and its risk, grouped by verb with a status per group', async () => {
    const user = userEvent.setup();
    gateway({ start: { 'gmail.forward': 'BLOCK' } });

    const read = within(await screen.findByRole('region', { name: 'Read tools' }));
    expect(read.getByRole('heading', { name: 'Read · All on' })).toBeInTheDocument();
    expect(read.getByRole('checkbox', { name: 'Search email: on' })).toBeChecked();
    expect(read.getByRole('combobox', { name: 'Rule for Search email' })).toHaveValue('allow');
    const send = within(screen.getByRole('region', { name: 'Send / Share tools' }));
    expect(send.getByRole('heading', { name: 'Send / Share · All off' })).toBeInTheDocument();
    expect(send.getByRole('checkbox', { name: 'Forward an email: off' })).not.toBeChecked();
    expect(screen.getByRole('heading', { name: /Tools \(3 of 4 on\)/ })).toBeInTheDocument();

    // One line per tool: the description and the risk wait in the open row.
    expect(send.queryByText('Forward an email (what it does).')).not.toBeInTheDocument();
    await user.click(send.getByRole('button', { name: 'Show details for Forward an email' }));
    expect(send.getByRole('button', { name: 'Hide details for Forward an email' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const details = within(document.getElementById('tool-gmail.forward-details') as HTMLElement);
    expect(definition(details, 'Description')).toHaveTextContent('Forward an email (what it does).');
    expect(definition(details, 'Tool ID')).toHaveTextContent('gmail.forward');
    expect(definition(details, 'Type')).toHaveTextContent('Send / Share · Writes');
    expect(definition(details, 'Inputs')).toHaveTextContent('messageId, to');
    expect(definition(details, 'Current rule')).toHaveTextContent('Block for all agents · starts as Ask for approval');
    expect(send.getByRole('link', { name: 'Customize per agent or add a condition' })).toHaveAttribute(
      'href',
      '/permissions?tool=gmail&verb=send',
    );
    expect(screen.getByRole('link', { name: 'Advanced rules' })).toHaveAttribute('href', '/permissions');
  });

  it("unticking blocks only that tool's own cell, and ticking it again brings back its tier default", async () => {
    const user = userEvent.setup();
    const gw = gateway();

    await user.click((await toolRow('Forward an email')).getByRole('checkbox'));
    await waitFor(() =>
      expect(gw.patches()).toEqual([[expect.objectContaining({ action_id: 'gmail.forward', effect: 'BLOCK' })]]),
    );
    expect(gw.patches()[0][0]).toMatchObject({ conditions: [] });
    expect(await screen.findByRole('checkbox', { name: 'Forward an email: off' })).not.toBeChecked();
    expect(gw.cells).toMatchObject({ 'gmail.forward': 'BLOCK', 'gmail.create_draft': 'ASK' });

    await user.click(screen.getByRole('checkbox', { name: 'Forward an email: off' }));
    await waitFor(() => expect(gw.patches()).toHaveLength(2));
    // WRITE starts as Ask: that is what comes back, not Allow.
    expect(gw.patches()[1]).toEqual([expect.objectContaining({ action_id: 'gmail.forward', effect: 'ASK' })]);
    expect(await screen.findByRole('checkbox', { name: 'Forward an email: on' })).toBeChecked();
  });

  it('keeps two tools of the same verb on different rules, each in its own cell', async () => {
    const user = userEvent.setup();
    const gw = gateway();

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Rule for Search email' }), 'ask');
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    // Only that tool's cell is written; the other Read tool is untouched.
    expect(gw.patches()[0]).toEqual([expect.objectContaining({ action_id: 'gmail.search_messages', effect: 'ASK' })]);
    expect(gw.cells['gmail.search_messages']).toBe('ASK');
    expect(gw.cells['gmail.get_message']).toBe('ALLOW');
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Rule for Search email' })).toHaveValue('ask'));
    expect(screen.getByRole('combobox', { name: 'Rule for Read an email' })).toHaveValue('allow');
  });

  it('turns a whole verb off from its group, keeping the tools set by hand when asked to', async () => {
    const user = userEvent.setup();
    // Reads start as Ask here; Search email was set to Allow by hand.
    const gw = gateway({ readDefault: 'ASK', start: { 'gmail.search_messages': 'ALLOW' } });

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Change all Read tools' }), 'off');
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn all off for Read tools?' }));
    expect(dialog.getByText(/This changes 2 tools, each in its own rule/)).toBeInTheDocument();
    expect(
      within(dialog.getByRole('list', { name: 'Tools you set by hand' })).getByText('Search email'),
    ).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Change all 2' })).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Keep my 1, change the rest' }));

    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0]).toEqual([expect.objectContaining({ action_id: 'gmail.get_message', effect: 'BLOCK' })]);
    expect(gw.cells).toMatchObject({ 'gmail.search_messages': 'ALLOW', 'gmail.get_message': 'BLOCK' });
    expect(await screen.findByRole('heading', { name: 'Read · Mixed, 1 of 2 on' })).toBeInTheDocument();
  });

  it("names an agent with a rule of its own, which unticking the workspace default doesn't change", async () => {
    const user = userEvent.setup();
    const gw = gateway({
      agents: [{ key: 'agent-1', name: 'Claude · Priya', kind: 'MCP_CLIENT' }],
      agentCells: [{ ...cell('gmail.forward', 'ALLOW'), agent_key: 'agent-1' }],
    });

    const forward = await toolRow('Forward an email');
    expect(forward.getByText('1 agent has its own rule')).toBeInTheDocument();
    await user.click(forward.getByRole('button', { name: 'Show details for Forward an email' }));
    expect(forward.getByText(/Own rule, not changed here: Claude · Priya \(Allow\)/)).toBeInTheDocument();
    expect(
      screen.getByText(/Workspace defaults\. Unticked tools are blocked and hidden for every agent without/),
    ).toBeInTheDocument();
    await user.click(forward.getByRole('checkbox'));
    // Only the workspace default ("*") is written; the agent's own rule is left alone.
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0]).toEqual([expect.objectContaining({ action_id: 'gmail.forward', effect: 'BLOCK' })]);
    expect(await toolRow('Forward an email')).toBeTruthy();
    expect(screen.getByText(/Own rule, not changed here: Claude · Priya \(Allow\)/)).toBeInTheDocument();
  });

  it('asks before unticking a tool with conditions, and sends nothing when cancelled (negative case)', async () => {
    const user = userEvent.setup();
    const gw = gateway({
      start: { 'gmail.forward': 'ALLOW' },
      extra: {
        'gmail.forward': {
          conditions: [{ field: 'derived.external_recipients', operator: 'equals', value: true, effect: 'ASK' }],
        },
      },
    });

    await user.click((await toolRow('Forward an email')).getByRole('checkbox'));
    let dialog = within(await screen.findByRole('dialog', { name: 'Turn off Forward an email?' }));
    expect(dialog.getByText(/has 1 condition\. To keep them, set its rule to Block/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(gw.patches()).toEqual([]);

    await user.click((await toolRow('Forward an email')).getByRole('checkbox'));
    dialog = within(await screen.findByRole('dialog', { name: 'Turn off Forward an email?' }));
    await user.click(dialog.getByRole('button', { name: 'Turn off and remove conditions' }));
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0]).toEqual([
      expect.objectContaining({ action_id: 'gmail.forward', effect: 'BLOCK', conditions: [] }),
    ]);
  });

  it('keeps conditions when only the rule changes', async () => {
    const user = userEvent.setup();
    const condition = { field: 'derived.external_recipients', operator: 'equals', value: true, effect: 'ASK' };
    const gw = gateway({
      start: { 'gmail.forward': 'ALLOW' },
      extra: { 'gmail.forward': { conditions: [condition] } },
    });

    await user.selectOptions(await screen.findByRole('combobox', { name: 'Rule for Forward an email' }), 'block');
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0]).toEqual([
      expect.objectContaining({ action_id: 'gmail.forward', effect: 'BLOCK', conditions: [condition] }),
    ]);
  });

  it('shows a tool a hand-written policy decides as read-only, and leaves it out of a group change (negative case)', async () => {
    const user = userEvent.setup();
    const gw = gateway({ extra: { 'gmail.get_message': { overridden_by: 'legacy-read-policy' } } });

    const read = await toolRow('Read an email');
    expect(read.getByRole('checkbox')).toBeDisabled();
    expect(read.queryByRole('combobox')).not.toBeInTheDocument();
    await user.click(read.getByRole('button', { name: 'Show details for Read an email' }));
    expect(read.getByText('A hand-written policy decides this tool. Change it in Permissions.')).toBeInTheDocument();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Change all Read tools' }), 'off');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/This changes 1 tool,/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Change 1' }));
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0].map((change) => change.action_id)).toEqual(['gmail.search_messages']);
  });

  it('shows a member the same list read-only: no ticks, rules or shortcuts to change (negative case)', async () => {
    const user = userEvent.setup();
    const gw = gateway({ admin: false });

    const search = await screen.findByRole('checkbox', { name: 'Search email: on' });
    expect(search).toBeDisabled();
    expect(screen.queryByRole('combobox', { name: /Rule for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Change all/ })).not.toBeInTheDocument();
    expect(screen.getByText('Only workspace admins can change these.')).toBeInTheDocument();
    await user.click(search);
    expect(gw.patches()).toEqual([]);
  });

  it('lists the tools of a verb alphabetically', async () => {
    gateway();
    const read = within(await screen.findByRole('region', { name: 'Read tools' }));
    expect(read.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      'Read an email: on',
      'Search email: on',
    ]);
  });

  it('opens a row from anywhere on its line, but not from its tick or its rule, which still save', async () => {
    const user = userEvent.setup();

    const gw = gateway();
    const search = await toolRow('Search email');
    await user.selectOptions(search.getByRole('combobox', { name: 'Rule for Search email' }), 'ask');
    await waitFor(() => expect(gw.patches()).toHaveLength(1));
    expect(gw.patches()[0]).toEqual([expect.objectContaining({ action_id: 'gmail.search_messages', effect: 'ASK' })]);
    await user.click(search.getByRole('checkbox', { name: 'Search email: on' }));
    await waitFor(() => expect(gw.patches()).toHaveLength(2));
    expect(gw.patches()[1]).toEqual([expect.objectContaining({ action_id: 'gmail.search_messages', effect: 'BLOCK' })]);
    expect(search.getByRole('button', { name: /details for Search email/ })).toHaveAttribute('aria-expanded', 'false');
    await user.click(search.getByText('Search email'));
    expect(search.getByRole('button', { name: 'Hide details for Search email' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await user.click(search.getByText('Search email'));
    expect(search.getByRole('button', { name: 'Show details for Search email' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it("copies a tool's id from its open row", async () => {
    const user = userEvent.setup();
    gateway();

    const forward = await toolRow('Forward an email');
    await user.click(forward.getByRole('button', { name: 'Show details for Forward an email' }));
    await user.click(forward.getByRole('button', { name: 'Copy gmail.forward' }));
    expect(await navigator.clipboard.readText()).toBe('gmail.forward');
    expect(forward.getByRole('button', { name: 'Copied gmail.forward' })).toBeInTheDocument();
  });

  it('shows a member the open row too, with no way to change the rule from it (negative case)', async () => {
    const user = userEvent.setup();
    gateway({ admin: false });

    const forward = await toolRow('Forward an email');
    await user.click(forward.getByRole('button', { name: 'Show details for Forward an email' }));
    expect(forward.getByText('gmail.forward')).toBeInTheDocument();
    expect(forward.queryByRole('combobox')).not.toBeInTheDocument();
    expect(forward.getByRole('checkbox')).toBeDisabled();
  });

  it('finds a tool by name, description or id', async () => {
    const user = userEvent.setup();
    gateway();

    await user.type(await screen.findByRole('searchbox', { name: 'Search Gmail tools' }), 'forward');
    expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      'Forward an email: on',
    ]);
    await user.clear(screen.getByRole('searchbox', { name: 'Search Gmail tools' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search Gmail tools' }), 'gmail.create');
    expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      'Create a draft: on',
    ]);
    await user.clear(screen.getByRole('searchbox', { name: 'Search Gmail tools' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search Gmail tools' }), 'nothing like this');
    expect(screen.getByText('No tools match your search.')).toBeInTheDocument();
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
    renderPage({ path: '/connections/github', connections: [wire(), GITHUB_ACCOUNT], routes: withGitHub(true) });

    expect(await screen.findByRole('link', { name: 'Connect another account for GitHub' })).toHaveAttribute(
      'href',
      'http://gateway.test/v1/connections/github/start?connector=github&return_to=%2Fconnections%2Fgithub',
    );
    expect(screen.queryByText('priya@acme.test')).not.toBeInTheDocument();
    const account = within(await row('octo-priya'));
    expect(account.getByText('In use')).toBeInTheDocument();
    expect(abilities(account, 'octo-priya')).toEqual(['Read code', 'Change code and branches', 'Read issues']);
  });

  it('says why a GitHub connection stopped working, without the code', async () => {
    renderPage({
      path: '/connections/github',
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

  it('opens only the GitHub form when an instance admin clicks Set up on the GitHub tile, not every provider', async () => {
    const user = userEvent.setup();
    renderPage({
      path: '/connections',
      connections: [wire()],
      admin: true,
      routes: withGitHub(false, true),
      providers: [providerWire('google', 'env', { clientId: 'env-client' }), providerWire('github', 'none')],
    });

    const github = await tile('GitHub');
    expect(github.queryByRole('link', { name: /Connect/ })).not.toBeInTheDocument();
    await user.click(github.getByRole('button', { name: 'Set up GitHub' }));

    const dialog = await screen.findByRole('dialog', { name: 'Set up GitHub' });
    const form = within(within(dialog).getByRole('region', { name: 'GitHub setup' }));
    for (const label of [/App ID/, /Client ID/, /Client secret/, /App slug/]) {
      expect(form.getByLabelText(label)).toBeInTheDocument();
    }
    expect(form.getByText('GITHUB_APP_CLIENT_SECRET')).toBeInTheDocument();
    expect(form.getByRole('link', { name: /github\.com\/settings\/apps\/new/ })).toBeInTheDocument();
    // Only GitHub's provider, not the others (negative case).
    expect(within(dialog).queryByRole('region', { name: 'Google setup' })).not.toBeInTheDocument();
    expect(within(dialog).queryByText('GOOGLE_CLIENT_ID')).not.toBeInTheDocument();
  });

  it('says the tool is ready after a save in its dialog, and offers Connect account there', async () => {
    const user = userEvent.setup();
    let configured = false;
    const githubSaved = () =>
      providerWire('github', 'dashboard', {
        appId: '42',
        clientId: 'Iv1.new',
        clientSecret: { set: true },
        slug: 'app',
      });
    renderPage({
      path: '/connections',
      connections: [wire()],
      admin: true,
      routes: {
        'GET /v1/dashboard/rules': () =>
          json(200, rules({ admin: true, connectors: [GMAIL_CONNECTOR(true), GITHUB_CONNECTOR(configured)] })),
        'GET /v1/admin/providers': () =>
          json(
            200,
            providersList([providerWire('google', 'env'), configured ? githubSaved() : providerWire('github', 'none')]),
          ),
        'PUT /v1/admin/providers/github': () => {
          configured = true;
          return json(200, { provider: githubSaved() });
        },
      },
    });

    await user.click(await screen.findByRole('button', { name: 'Set up GitHub' }));
    const dialog = await screen.findByRole('dialog', { name: 'Set up GitHub' });
    await user.type(within(dialog).getByLabelText(/App ID/), '42');
    await user.type(within(dialog).getByLabelText(/Client ID/), 'Iv1.new');
    await user.type(within(dialog).getByLabelText(/Client secret/), 'secret');
    await user.type(within(dialog).getByLabelText(/App slug/), 'app');
    await user.click(within(dialog).getByRole('button', { name: 'Save GitHub' }));

    const ready = await screen.findByRole('dialog', { name: 'GitHub is ready' });
    expect(within(ready).getByRole('link', { name: 'Connect a GitHub account' })).toHaveAttribute(
      'href',
      'http://gateway.test/v1/connections/github/start?connector=github&return_to=%2Fconnections%2Fgithub',
    );
    await user.click(within(ready).getByRole('button', { name: 'Later' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // The GitHub tile now offers Connect.
    expect(await (await tile('GitHub')).findByRole('link', { name: 'Connect a GitHub account' })).toBeInTheDocument();
  });

  it('opens the pre-flight in place of the setup dialog after a save, and its Edit setup brings the form back', async () => {
    const user = userEvent.setup();
    let configured = false;
    const githubSaved = () =>
      providerWire('github', 'dashboard', {
        appId: '42',
        clientId: 'Iv1.new',
        clientSecret: { set: true },
        slug: 'app',
      });
    renderPage({
      path: '/connections',
      connections: [wire()],
      admin: true,
      routes: {
        'GET /v1/dashboard/rules': () =>
          json(200, rules({ admin: true, connectors: [GMAIL_CONNECTOR(true), GITHUB_CONNECTOR(configured)] })),
        'GET /v1/admin/providers': () =>
          json(
            200,
            providersList([providerWire('google', 'env'), configured ? githubSaved() : providerWire('github', 'none')]),
          ),
        'PUT /v1/admin/providers/github': () => {
          configured = true;
          return json(200, { provider: githubSaved() });
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Set up GitHub' }));
    const setup = await screen.findByRole('dialog', { name: 'Set up GitHub' });
    await user.type(within(setup).getByLabelText(/App ID/), '42');
    await user.type(within(setup).getByLabelText(/Client ID/), 'Iv1.new');
    await user.type(within(setup).getByLabelText(/Client secret/), 'secret');
    await user.type(within(setup).getByLabelText(/App slug/), 'app');
    await user.click(within(setup).getByRole('button', { name: 'Save GitHub' }));
    const ready = await screen.findByRole('dialog', { name: 'GitHub is ready' });
    await user.click(within(ready).getByRole('link', { name: 'Connect a GitHub account' }));

    // Not connected through the new app yet: the pre-flight, alone, not over the setup dialog.
    const preflight = await screen.findByRole('dialog', { name: 'Before you connect GitHub' });
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    await user.click(within(preflight).getByRole('button', { name: 'Edit setup' }));
    expect(await screen.findByRole('dialog', { name: 'Edit GitHub setup' })).toBeInTheDocument();
  });
});

describe('Beta connectors', () => {
  const NOTION = {
    id: 'notion',
    name: 'Notion',
    description: 'Agents can search and read the pages you share with Gatepoint.',
    verb_labels: { read: 'Read pages', create: 'Create pages', delete: 'Archive pages' },
    icon: 'file-text',
    status: 'beta',
    connect: { provider: 'notion', path: '/v1/connections/notion/start', available: true },
  };
  const notionAction = (id: string, verb: string, title: string, tier: string, effect: string) => ({
    ...action(`notion.${id}`, verb, title, ['read_content']),
    description: `${title}: what it does in Notion.`,
    risk_tier: tier,
    default_effect: effect,
  });
  const NOTION_ACTIONS = [
    notionAction('search', 'read', 'Search pages', 'READ', 'ALLOW'),
    notionAction('get_page', 'read', 'Read a page', 'READ', 'ALLOW'),
    notionAction('create_page', 'create', 'Create a page', 'WRITE', 'ASK'),
    notionAction('archive_page', 'delete', 'Archive a page', 'DESTRUCTIVE', 'BLOCK'),
  ];
  const routes = {
    'GET /v1/dashboard/rules': () =>
      json(200, {
        ...rules({
          admin: true,
          connectors: [GMAIL_CONNECTOR(true), NOTION],
          actions: [...GMAIL_ACTIONS, ...NOTION_ACTIONS],
        }),
        agents: [{ key: ALL_AGENTS, name: 'All agents', kind: null }],
        cells: [...GMAIL_ACTIONS, ...NOTION_ACTIONS].map((a) => cell(a.id, a.default_effect as 'ALLOW')),
      }),
  };

  it('lists every connector in the catalog, with a Beta badge only on the untested ones', async () => {
    renderPage({ path: '/connections', connections: [], routes });

    const notion = await tile('Notion');
    expect(tileNames()).toEqual(['Gmail', 'Notion']);
    expect(notion.getByText('Beta')).toBeInTheDocument();
    expect(notion.getByText('4 actions')).toBeInTheDocument();
    expect(notion.getByRole('link', { name: 'Connect a Notion account' })).toBeInTheDocument();
    expect((await tile('Gmail')).queryByText('Beta')).not.toBeInTheDocument();
  });

  it("shows a Beta note on the connector's page and lists all its tools with their descriptions", async () => {
    const user = userEvent.setup();
    renderPage({ path: '/connections/notion', connections: [], routes });

    expect(await screen.findByRole('heading', { name: 'Notion', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent("hasn't been tested against the real Notion service yet");
    expect(screen.getByRole('link', { name: /Connect account/ })).toHaveAttribute(
      'href',
      'http://gateway.test/v1/connections/notion/start?connector=notion&return_to=%2Fconnections%2Fnotion',
    );

    for (const a of NOTION_ACTIONS) {
      const toggle = await screen.findByRole('button', { name: `Show details for ${a.title}` });
      await user.click(toggle);
      expect(screen.getByText(a.description)).toBeInTheDocument();
      expect(screen.getByText(a.id)).toBeInTheDocument();
    }
    // Gmail's tools are on Gmail's page, not here.
    expect(screen.queryByRole('button', { name: 'Show details for Search email' })).not.toBeInTheDocument();
  });

  it('shows no Beta mark on a tested connector (negative case)', async () => {
    renderPage({ path: '/connections/gmail', connections: [], routes });

    expect(await screen.findByRole('heading', { name: 'Gmail', level: 1 })).toBeInTheDocument();
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
    expect(screen.queryByText(/hasn't been tested/)).not.toBeInTheDocument();
  });
});

describe('Recovering from a provider app that is set up wrong', () => {
  const GOOGLE_CALLBACKS = [
    'https://gatepoint.test/v1/connections/google/callback',
    'https://gatepoint.test/v1/portal/google/callback',
  ];
  /** Google saved in the dashboard; `connected` says whether connecting through it has ever worked. */
  const savedGoogle = ({ connected = false, unfinishedAt = null as string | null } = {}) =>
    providerWire(
      'google',
      'dashboard',
      { clientId: 'saved-client.apps.googleusercontent.com', clientSecret: { set: true } },
      {
        updated_at: ago(5 * 60_000),
        connect: { connected, last_attempt_unfinished_at: unfinishedAt },
      },
    );
  const attempts = (unfinished: unknown[]) => ({
    'GET /v1/dashboard/connect-attempts': () => json(200, { unfinished }),
  });
  const googleAttempt = { provider: 'google', connector_id: 'gmail', started_at: ago(3 * 60_000) };
  const bannerOf = async () => {
    const title = await screen.findByText("Connecting Google didn't finish.");
    return title.closest('div[class*="rounded-lg"]') as HTMLElement;
  };

  it('shows the saved non-secret values in Edit setup on a tool page, and never a secret', async () => {
    const user = userEvent.setup();
    renderPage({ connections: [], admin: true, providers: [savedGoogle({ connected: true })] });

    await user.click(await screen.findByRole('button', { name: 'Edit setup' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Google setup' });
    expect(within(dialog).getByLabelText(/Client ID/)).toHaveValue('saved-client.apps.googleusercontent.com');
    expect(within(dialog).getByText('•••• set · last updated 5 min ago')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Replace Client secret' })).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/Client secret/, { selector: 'input' })).not.toBeInTheDocument();
  });

  it('offers no Edit setup to someone who is not an instance admin (negative case)', async () => {
    renderPage({ connections: [] });
    await screen.findByRole('link', { name: /Connect account/ });
    expect(screen.queryByRole('button', { name: 'Edit setup' })).not.toBeInTheDocument();
  });

  it('stops the first Connect at a pre-flight with the callback URLs, the console, Continue and Edit setup', async () => {
    const user = userEvent.setup();
    renderPage({ connections: [], admin: true, providers: [savedGoogle()] });

    await user.click(await screen.findByRole('link', { name: /Connect account/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Before you connect Gmail' });
    expect(dialog).toHaveTextContent('Make sure these callback URLs are registered at Google:');
    for (const url of GOOGLE_CALLBACKS) {
      expect(within(dialog).getByRole('button', { name: `Copy the Google callback URL ${url}` })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole('link', { name: 'Open Google settings' })).toHaveAttribute(
      'href',
      'https://console.cloud.google.com/apis/credentials',
    );
    expect(within(dialog).getByRole('link', { name: 'Continue to Google' })).toHaveAttribute('href', START_URL);

    await user.click(within(dialog).getByRole('button', { name: 'Edit setup' }));
    expect(await screen.findByRole('dialog', { name: 'Edit Google setup' })).toBeInTheDocument();
  });

  it('goes straight to the provider once connecting has worked (negative case)', async () => {
    const user = userEvent.setup();
    renderPage({ connections: [], admin: true, providers: [savedGoogle({ connected: true })] });
    const connect = await screen.findByRole('link', { name: /Connect account/ });
    expect(connect).toHaveAttribute('href', START_URL);
    // The page lets the link go; jsdom cannot navigate, so the test stops it after the page has had its say.
    const stop = (event: Event) => event.preventDefault();
    document.addEventListener('click', stop);
    try {
      await user.click(connect);
    } finally {
      document.removeEventListener('click', stop);
    }
    expect(screen.queryByRole('dialog', { name: /Before you connect/ })).not.toBeInTheDocument();
  });

  it('shows the pre-flight again after an attempt that never came back, even once connected', async () => {
    const user = userEvent.setup();
    renderPage({
      connections: [],
      admin: true,
      providers: [savedGoogle({ connected: true })],
      routes: attempts([googleAttempt]),
    });
    await user.click(await screen.findByRole('link', { name: /Connect account/ }));
    expect(await screen.findByRole('dialog', { name: 'Before you connect Gmail' })).toHaveTextContent(
      "The last attempt to connect through Google didn't come back to Gatepoint.",
    );
  });

  it("says a connect didn't finish, with the callback URL to register and the fixes", async () => {
    const user = userEvent.setup();
    renderPage({
      connections: [],
      admin: true,
      providers: [savedGoogle({ unfinishedAt: googleAttempt.started_at })],
      routes: attempts([googleAttempt]),
    });

    const banner = await bannerOf();
    expect(banner).toHaveTextContent(
      'If you saw "redirect_uri mismatch" or "redirect_uri is not associated", add these callback URLs at Google:',
    );
    expect(
      within(banner).getByRole('button', { name: `Copy the Google callback URL ${GOOGLE_CALLBACKS[0]}` }),
    ).toBeInTheDocument();
    expect(within(banner).getByRole('link', { name: 'Open Google settings' })).toBeInTheDocument();
    await user.click(within(banner).getByRole('button', { name: 'Edit setup' }));
    expect(await screen.findByRole('dialog', { name: 'Edit Google setup' })).toBeInTheDocument();
  });

  it("tells a member a connect didn't finish and who can fix it, with no setup details (negative case)", async () => {
    renderPage({ connections: [], routes: attempts([googleAttempt]) });
    const banner = await bannerOf();
    expect(banner).toHaveTextContent('ask whoever runs this Gatepoint server to check its Google setup');
    expect(within(banner).queryByRole('button', { name: /Copy the Google callback URL/ })).not.toBeInTheDocument();
    expect(within(banner).queryByRole('button', { name: 'Edit setup' })).not.toBeInTheDocument();
  });

  it('shows no banner when every attempt came back (negative case)', async () => {
    renderPage({ connections: [], admin: true, providers: [savedGoogle({ connected: true })], routes: attempts([]) });
    await screen.findByRole('link', { name: /Connect account/ });
    expect(screen.queryByText(/didn't finish/)).not.toBeInTheDocument();
  });

  it.each([
    ['redirect_uri_mismatch', /Google refused the callback URL Gatepoint sent/],
    ['invalid_client', /Google doesn't recognize the app credentials saved in Gatepoint/],
  ])('maps a provider error ?error=%s to its message, with the fix', async (code, message) => {
    const user = userEvent.setup();
    renderPage({ path: `/connections/gmail?error=${code}&connector=gmail`, admin: true, providers: [savedGoogle()] });

    // Only the message is announced; the fix sits next to it, outside the alert.
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
    const notice = screen.getByRole('group', { name: 'Connect error' });
    expect(
      within(notice).getByRole('button', { name: `Copy the Google callback URL ${GOOGLE_CALLBACKS[0]}` }),
    ).toBeInTheDocument();
    expect(within(notice).getByRole('link', { name: 'Open Google settings' })).toBeInTheDocument();
    await user.click(within(notice).getByRole('button', { name: 'Edit setup' }));
    expect(await screen.findByRole('dialog', { name: 'Edit Google setup' })).toBeInTheDocument();
  });

  it.each([
    ['redirect_uri_mismatch', 'Register the callback URLs below at Google, then connect again.'],
    ['invalid_client', 'Check them in Edit setup, then connect again.'],
  ])('tells an instance admin how to fix ?error=%s', async (code, step) => {
    renderPage({ path: `/connections/gmail?error=${code}&connector=gmail`, admin: true, providers: [savedGoogle()] });
    expect(await screen.findByRole('alert')).toHaveTextContent(step);
  });

  it('tells an instance admin to fix credentials the environment sets in the environment, not to ask anyone', async () => {
    const envGoogle = providerWire(
      'google',
      'env',
      { clientId: 'env-client.apps.googleusercontent.com', clientSecret: { set: true } },
      { connect: { connected: true, last_attempt_unfinished_at: null } },
    );
    renderPage({
      path: '/connections/gmail?error=invalid_client&connector=gmail',
      admin: true,
      providers: [envGoogle],
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("This server's environment sets Google: correct the values there and restart");
    expect(alert).not.toHaveTextContent('Ask whoever runs this Gatepoint server');
  });

  it.each(['redirect_uri_mismatch', 'invalid_client'])(
    'tells a member to ask whoever runs the server about ?error=%s, never to use setup they cannot open (negative case)',
    async (code) => {
      renderPage({ path: `/connections/gmail?error=${code}&connector=gmail` });
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Ask whoever runs this Gatepoint server to check its setup.');
      expect(alert).not.toHaveTextContent(/Edit setup|Register the callback/);
      expect(screen.queryByRole('button', { name: 'Edit setup' })).not.toBeInTheDocument();
    },
  );

  it('closes the setup dialog after Remove provider instead of saying the tool is ready (negative case)', async () => {
    const user = userEvent.setup();
    let removed = false;
    renderPage({
      connections: [],
      admin: true,
      providers: [savedGoogle({ connected: true })],
      routes: {
        'DELETE /v1/admin/providers/google': () => {
          removed = true;
          return json(200, { provider: providerWire('google', 'none') });
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Edit setup' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Google setup' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove provider' }));
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: 'Remove Google' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(removed).toBe(true);
    expect(screen.queryByText(/is ready/)).not.toBeInTheDocument();
  });

  it("shows a didn't-finish banner only on the tool the attempt was for (negative case)", async () => {
    const calendar = {
      ...GMAIL_CONNECTOR(true),
      id: 'calendar',
      name: 'Google Calendar',
      description: 'Agents can read and add events.',
      verb_labels: {},
    };
    renderPage({
      connections: [],
      path: '/connections/calendar',
      routes: {
        ...attempts([googleAttempt]),
        'GET /v1/dashboard/rules': () => json(200, rules({ connectors: [GMAIL_CONNECTOR(true), calendar] })),
      },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Google Calendar' })).toBeInTheDocument();
    expect(screen.queryByText("Connecting Google didn't finish.")).not.toBeInTheDocument();
  });

  it('shows no pre-flight against a gateway that reports no connect status (negative case)', async () => {
    const user = userEvent.setup();
    const olderGateway = providerWire(
      'google',
      'dashboard',
      { clientId: 'saved-client.apps.googleusercontent.com', clientSecret: { set: true } },
      { connect: undefined },
    );
    renderPage({ connections: [], admin: true, providers: [olderGateway] });
    const connect = await screen.findByRole('link', { name: /Connect account/ });
    const stop = (event: Event) => event.preventDefault();
    document.addEventListener('click', stop);
    try {
      await user.click(connect);
    } finally {
      document.removeEventListener('click', stop);
    }
    expect(screen.queryByRole('dialog', { name: /Before you connect/ })).not.toBeInTheDocument();
  });

  it('offers View setup, not Edit setup, for a provider the environment sets', async () => {
    const envGoogle = providerWire(
      'google',
      'env',
      { clientId: 'env-client.apps.googleusercontent.com', clientSecret: { set: true } },
      { connect: { connected: true, last_attempt_unfinished_at: null } },
    );
    renderPage({ connections: [], admin: true, providers: [envGoogle] });
    expect(await screen.findByRole('button', { name: 'View setup' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit setup' })).not.toBeInTheDocument();
  });

  it("keeps a dismissed didn't-finish banner dismissed for that attempt, and shows a newer one", async () => {
    const user = userEvent.setup();
    renderPage({ connections: [], routes: attempts([googleAttempt]) });
    await user.click(within(await bannerOf()).getByRole('button', { name: 'Dismiss' }));
    cleanup();

    renderPage({ connections: [], routes: attempts([googleAttempt]) });
    await screen.findByRole('link', { name: /Connect account/ });
    expect(screen.queryByText("Connecting Google didn't finish.")).not.toBeInTheDocument();
    cleanup();

    renderPage({ connections: [], routes: attempts([{ ...googleAttempt, started_at: ago(60_000) }]) });
    expect(await bannerOf()).toBeInTheDocument();
  });
});
