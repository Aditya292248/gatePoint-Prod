// The Settings page's Slack card against a stubbed gateway: Connect navigates to the gateway's
// install route, the callback's result is shown once, an ADMIN picks the channel, and a VIEWER
// gets no install or disconnect controls (negative case). Any member links or unlinks their own
// Slack account once Slack is installed, and gets no link control before (negative case).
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
  can_link: false,
  link: null,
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

  it('sends a member to the gateway link route once Slack is installed', async () => {
    stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status({ ...installed(), can_manage: false, can_link: true })),
    });
    renderCard();

    await userEvent.click(await screen.findByRole('button', { name: /link my slack account/i }));
    expect(goTo).toHaveBeenCalledWith(expect.stringMatching(/\/v1\/dashboard\/slack\/link$/));
  });

  it('shows who the member is linked as, and unlinks', async () => {
    let linked = true;
    const link = {
      slack_user_id: 'U0ALICE',
      slack_team_id: 'T0TEAM',
      slack_name: 'alice',
      linked_at: '2026-11-14T00:00:00.000Z',
    };
    const { calls } = stubFetch({
      'GET /v1/dashboard/slack': () =>
        json(200, status({ ...installed(), can_manage: false, can_link: true, link: linked ? link : null })),
      'DELETE /v1/dashboard/slack/link': () => {
        linked = false;
        return json(200, { unlinked: true });
      },
    });
    renderCard();

    expect(await screen.findByText('Linked as @alice')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^unlink$/i }));

    expect(await screen.findByText(/your slack account is unlinked/i)).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([
      '/v1/dashboard/slack/link',
    ]);
    expect(await screen.findByRole('button', { name: /link my slack account/i })).toBeInTheDocument();
  });

  it('offers no link control when the workspace has no Slack install', async () => {
    stubFetch({ 'GET /v1/dashboard/slack': () => json(200, status({ can_manage: false })) });
    renderCard();

    expect(await screen.findByText(/ask a workspace admin/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /link my slack account/i })).toBeNull();
  });

  it('explains a link refused for another Slack workspace, once', async () => {
    stubFetch({
      'GET /v1/dashboard/slack': () => json(200, status({ ...installed(), can_manage: false, can_link: true })),
    });
    renderCard('/settings?slack_link_error=wrong_workspace');

    expect(await screen.findByRole('alert')).toHaveTextContent(/different slack workspace/i);
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/));
  });
});
