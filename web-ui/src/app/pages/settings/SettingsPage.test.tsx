// The Settings page against a stubbed gateway. API tokens: each token says what it is for, what it can
// do, when it expires and when it was last used; creating one takes a name and a lifetime and shows the
// token once with its handling guidance; revoking asks first. Notifications: the Approvals inbox, and
// Slack delivery said plainly to be unavailable. Negative cases: cancelling a revoke sends nothing, the
// token value is gone once its dialog closes, a non-admin sees who can use tokens instead of an error.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import SettingsPage from './SettingsPage';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  // dashboardApi only calls the gateway with a session (its readable CSRF cookie).
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

const token = (overrides: Record<string, unknown> = {}) => ({
  id: 'pat-1',
  name: 'Reporting script',
  prefix: 'gpk_ab12',
  scopes: [],
  created_at: '2026-11-30T08:00:00.000Z',
  expires_at: inAnHour(),
  last_used_at: null,
  revoked_at: null,
  ...overrides,
});

const slack = () =>
  json(200, {
    configured: true,
    mode: 'real',
    scopes: [],
    can_manage: true,
    installed: false,
    installation: null,
  });

const renderPage = (path = '/workspace/settings') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <SettingsPage />
      </ToastProvider>
    </MemoryRouter>,
  );

describe('SettingsPage: API tokens', () => {
  it('explains each token: purpose, access, expiry and last use', async () => {
    stubFetch({
      'GET /v1/dashboard/personal-access-tokens': () =>
        json(200, {
          tokens: [
            token(),
            token({
              id: 'pat-2',
              name: 'Old',
              prefix: 'gpk_cd34',
              scopes: ['approvals:read'],
              last_used_at: inAnHour(),
            }),
            token({ id: 'pat-3', revoked_at: '2026-11-30T09:00:00.000Z' }),
          ],
        }),
    });
    renderPage();

    expect(screen.getByRole('tab', { name: 'API tokens' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('region', { name: 'Personal API tokens' });
    expect(within(panel).getByText(/For scripts that call the Gatepoint dashboard API as you/)).toBeInTheDocument();

    const first = (await within(panel).findByRole('heading', { name: /Reporting script/ })).parentElement!;
    expect(first).toHaveTextContent('Same access as you in this workspace');
    expect(first).toHaveTextContent(/Expires .* · Last used never/);
    const second = within(panel).getByRole('heading', { name: /Old/ }).parentElement!;
    expect(second).toHaveTextContent('Limited to: read approvals');
    // Revoked tokens are not listed.
    expect(within(panel).getAllByRole('button', { name: /^Revoke / })).toHaveLength(2);

    expect(screen.getByRole('link', { name: 'Add an agent' })).toHaveAttribute('href', '/connect');
  });

  it('creates a token with a name and lifetime, and shows it once with what to do with it', async () => {
    let tokens = [] as ReturnType<typeof token>[];
    const { calls } = stubFetch({
      'GET /v1/dashboard/personal-access-tokens': () => json(200, { tokens }),
      'POST /v1/dashboard/personal-access-tokens': () => {
        tokens = [token({ name: 'Nightly export' })];
        return json(201, {
          personal_access_token: 'gpk_secret_value_123',
          prefix: 'gpk_secr',
          name: 'Nightly export',
          scopes: [],
          expires_at: inAnHour(),
        });
      },
    });
    renderPage();

    expect(await screen.findByRole('heading', { name: 'No API tokens' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create token' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create token' });
    await userEvent.type(within(dialog).getByLabelText('Token name'), 'Nightly export');
    await userEvent.selectOptions(within(dialog).getByLabelText('Expires after'), '480');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create token' }));

    const shown = await screen.findByRole('dialog', { name: 'Copy your new token' });
    expect(within(shown).getByText('gpk_secret_value_123')).toBeInTheDocument();
    expect(within(shown).getByRole('button', { name: 'Copy the new token' })).toBeInTheDocument();
    expect(within(shown).getByTestId('token-guidance')).toHaveTextContent(
      'Shown once. Store it in a secret manager; anyone with it acts as you.',
    );
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      label: 'Nightly export',
      expires_in_minutes: 480,
    });

    await userEvent.click(within(shown).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('gpk_secret_value_123')).toBeNull();
    expect(await screen.findByRole('heading', { name: /Nightly export/ })).toBeInTheDocument();
  });

  it('asks before revoking, and sends nothing when cancelled', async () => {
    let tokens = [token()];
    const { calls } = stubFetch({
      'GET /v1/dashboard/personal-access-tokens': () => json(200, { tokens }),
      'POST /v1/dashboard/personal-access-tokens/pat-1/revoke': () => {
        tokens = [];
        return json(200, { revoked: true, revoked_at: new Date().toISOString() });
      },
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Revoke Reporting script' }));
    let dialog = await screen.findByRole('dialog', { name: 'Revoke Reporting script?' });
    expect(dialog).toHaveTextContent("This can't be undone.");
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.some((call) => call.path.endsWith('/revoke'))).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'Revoke Reporting script' }));
    dialog = await screen.findByRole('dialog', { name: 'Revoke Reporting script?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke token' }));
    expect(await screen.findByRole('heading', { name: 'No API tokens' })).toBeInTheDocument();
    expect(calls.filter((call) => call.path.endsWith('/revoke'))).toHaveLength(1);
  });

  it('tells a member who is not an admin who can use tokens, instead of an error', async () => {
    stubFetch({
      'GET /v1/dashboard/personal-access-tokens': () => json(403, { error: { code: 'insufficient_role' } }),
    });
    renderPage();

    expect(
      await screen.findByText('Only workspace admins can create and use personal API tokens.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create token' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SettingsPage: notifications', () => {
  it('points to the Approvals inbox and says Slack delivery is not available yet', async () => {
    stubFetch({
      'GET /v1/dashboard/personal-access-tokens': () => json(200, { tokens: [] }),
      'GET /v1/dashboard/slack': slack,
    });
    renderPage();

    await userEvent.click(screen.getByRole('tab', { name: 'Notifications' }));
    const panel = screen.getByRole('tabpanel', { name: 'Notifications' });
    expect(within(panel).getByRole('heading', { name: 'Approval inbox' })).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Open approvals' })).toHaveAttribute('href', '/approvals');
    expect(within(panel).getByRole('heading', { name: /Slack approval delivery/ })).toBeInTheDocument();
    expect(await within(panel).findByText('Not available yet')).toBeInTheDocument();
    expect(await within(panel).findByRole('button', { name: /connect slack/i })).toBeInTheDocument();
  });

  it('opens on Notifications when Slack sends the user back from installing', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': slack });
    renderPage('/workspace/settings?slack=installed');

    expect(screen.getByRole('tab', { name: 'Notifications' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/Slack is connected/)).toBeInTheDocument();
  });
});
