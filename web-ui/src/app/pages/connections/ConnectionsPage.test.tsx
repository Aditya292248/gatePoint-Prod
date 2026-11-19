// The Connections page against a stubbed gateway: it lists the workspace's connections (account,
// plain-word permissions, status, last used, owner); Connect Gmail and Reconnect go to the gateway's
// start URL with return_to=/connections; each error code from the callback shows its own message;
// Disconnect asks first, says it revokes at Google, then calls DELETE /v1/dashboard/connections/:id.
// Negative cases: Cancel sends nothing; a member who is neither the owner nor an admin sees no
// Disconnect (and only the owner gets Reconnect); a refused disconnect keeps the row and says why;
// an unknown or inherited error code (?error=constructor) gets the generic message, not a crash.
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

const START_URL = 'http://gateway.test/v1/connections/google/start?return_to=%2Fconnections';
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
    'GET /v1/dashboard/rules': () => json(200, { can_edit: admin, agents: [] }),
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
    expect(mine.getByText('Active')).toBeInTheDocument();
    expect(mine.getByText(/Read your email · Send email/)).toBeInTheDocument();
    expect(mine.getByText(/Connected by me@acme\.test \(you\)/)).toBeInTheDocument();
    expect(mine.getByText(/Last used 2 h ago/)).toBeInTheDocument();
    // The sign-in scopes only identify the account: they are not listed as permissions.
    expect(mine.queryByText(/openid/i)).not.toBeInTheDocument();

    const theirs = within(await row('sam.shared@acme.test'));
    expect(theirs.getByText(/Connected by sam@acme\.test/)).toBeInTheDocument();
    expect(theirs.queryByText(/\(you\)/)).not.toBeInTheDocument();
    expect(theirs.getByText(/Last used never/)).toBeInTheDocument();
    expect(theirs.getByText(/Read your email$/)).toBeInTheDocument();
  });

  it('hides disconnected accounts', async () => {
    renderPage({ connections: [wire(), wire({ id: 'gone', external_email: 'old@acme.test', status: 'REVOKED' })] });

    await row('priya@acme.test');
    expect(screen.queryByText('old@acme.test')).not.toBeInTheDocument();
  });

  it('shows an empty state with Connect Gmail', async () => {
    renderPage({ connections: [] });

    expect(await screen.findByText('No accounts connected yet')).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Connect Gmail' })) {
      expect(link).toHaveAttribute('href', START_URL);
    }
  });

  it('says so when Gmail cannot be connected on this gateway, and offers no link', async () => {
    renderPage({ connections: [], canConnect: false });

    expect(await screen.findByText(/isn't set up on this Gatepoint yet/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Connect Gmail' })).not.toBeInTheDocument();
  });

  it('sends Connect Gmail to the gateway start URL, returning to /connections', async () => {
    renderPage();

    await row('priya@acme.test');
    expect(screen.getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute('href', START_URL);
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

  it('shows a load failure instead of an empty list', async () => {
    renderPage({ routes: { 'GET /v1/dashboard/connections': () => apiError(500, 'internal_error', 'Server broke') } });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the connections: Server broke');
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

    expect(await screen.findByText('Disconnected, but Google did not confirm')).toBeInTheDocument();
    expect(screen.getByText(/myaccount\.google\.com\/permissions to be sure/)).toBeInTheDocument();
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
