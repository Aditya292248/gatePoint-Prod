// The Settings page's Slack approval delivery row against a stubbed gateway: Connect navigates to the
// gateway's install route, the callback's result is shown once, an ADMIN picks the channel or
// disconnects, and a VIEWER gets no install, channel or disconnect controls but is told who can use
// them (negative case). The row never promises approvals in Slack: approval cards are not built, so it
// says so and points to the Approvals inbox instead.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { SlackStatus } from '../../services/slackApi';
import { json, stubFetch } from '../../test/fetchStub';
import { goTo } from '../../utils/browserNavigation';
import SlackCard from './SlackCard';

vi.mock('../../utils/browserNavigation', () => ({ goTo: vi.fn() }));

const Search = () => <p data-testid="search">{useLocation().search}</p>;

function renderCard(path = '/settings') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/settings"
          element={
            <>
              <SlackCard />
              <Search />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  );
}

const status = (overrides: Partial<SlackStatus> = {}): SlackStatus => ({
  configured: true,
  mode: 'real',
  scopes: ['channels:read', 'chat:write'],
  can_manage: true,
  installed: false,
  installation: null,
  ...overrides,
});

const installed = (channelId: string | null = null): Partial<SlackStatus> => ({
  installed: true,
  installation: {
    team_id: 'T0TEAM',
    team_name: 'Acme',
    channel_id: channelId,
    installed_by_user_id: 'u-1',
    created_at: '2026-11-13T00:00:00.000Z',
    updated_at: '2026-11-13T00:00:00.000Z',
  },
});

const channels = [
  { id: 'C0APPROVAL', name: 'approvals', is_private: false, is_member: true },
  { id: 'C0GENERAL1', name: 'general', is_private: false, is_member: false },
];

describe('SlackCard', () => {
  it('says Slack approval cards are not available yet and points to the Approvals inbox', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status()) });
    renderCard();

    expect(await screen.findByText(/approval cards in slack aren't available yet/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Approvals inbox' })).toHaveAttribute('href', '/approvals');
    expect(screen.queryByText(/can be answered from a channel/i)).toBeNull();
  });

  it('does not tell an admin that approvals will go to the channel they pick', async () => {
    stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status(installed('C0APPROVAL'))),
      'GET /v1/dashboard/slack/channels': () => json(200, { channels }),
    });
    renderCard();

    expect(await screen.findByText('Channel (not used yet)')).toBeInTheDocument();
    expect(screen.queryByText(/approval channel/i)).toBeNull();
    expect(screen.queryByText(/send approvals to/i)).toBeNull();
  });

  it('sends an ADMIN to the gateway install route', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status()) });
    renderCard();

    await userEvent.click(await screen.findByRole('button', { name: /connect slack/i }));
    expect(goTo).toHaveBeenCalledWith(expect.stringMatching(/\/v1\/dashboard\/slack\/install$/));
  });

  it('shows no install or disconnect controls to a VIEWER', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status({ can_manage: false })) });
    renderCard();

    expect(await screen.findByText(/ask a workspace admin/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect slack/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull();
  });

  it('shows the callback error once and clears it from the URL', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status()) });
    renderCard('/settings?slack_error=state_expired');

    expect(await screen.findByRole('alert')).toHaveTextContent(/expired/i);
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/));
  });

  it('lets an ADMIN pick the approval channel and warns when the app is not in it', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status(installed())),
      'GET /v1/dashboard/slack/channels': () => json(200, { channels }),
      'PUT /v1/dashboard/slack/channel': () =>
        json(200, { installation: installed('C0GENERAL1').installation, channel: channels[1] }),
    });
    renderCard('/settings?slack=installed');

    expect(await screen.findByText(/slack is connected/i)).toBeInTheDocument();
    await userEvent.selectOptions(await screen.findByRole('combobox'), 'C0GENERAL1');
    expect(screen.getByText(/not in #general yet/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /save channel/i }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ channel_id: 'C0GENERAL1' });
  });

  it('says so when the gateway has no Slack app configured', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status({ configured: false, mode: null })) });
    renderCard();

    expect(await screen.findByText(/not configured on this gateway/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect slack/i })).toBeNull();
  });

  it('tells a VIEWER of a connected workspace who can change it', async () => {
    stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status({ can_manage: false, ...installed('C0APPROVAL') })),
    });
    renderCard();

    expect(
      await screen.findByText('Only workspace admins can change the channel or disconnect Slack.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull();
  });

  it('lets an ADMIN disconnect Slack', async () => {
    let connected = true;
    const { calls } = stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status(connected ? installed('C0APPROVAL') : {})),
      'GET /v1/dashboard/slack/channels': () => json(200, { channels }),
      'DELETE /v1/dashboard/slack': () => {
        connected = false;
        return json(200, { uninstalled: true, upstream_revoked: true });
      },
    });
    renderCard();

    await userEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByText('Slack is disconnected.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    expect(await screen.findByRole('button', { name: /connect slack/i })).toBeInTheDocument();
  });

  it('says plainly that Slack delivery is not available, whatever the connection', async () => {
    stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status(installed('C0APPROVAL'))),
      'GET /v1/dashboard/slack/channels': () => json(200, { channels }),
    });
    renderCard();

    expect(await screen.findByText('Not available yet')).toBeInTheDocument();
    expect(screen.getByText(/posts nothing to slack/i)).toBeInTheDocument();
  });
});
