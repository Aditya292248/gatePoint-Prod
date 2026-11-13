// The Home checklist against stubbed GET /v1/dashboard/onboarding and GET /v1/dashboard/slack: each
// step's check and action follow the API state. Negative cases: with no Gmail connection step 1 is
// not checked and its action is Connect Gmail on the gateway; a gateway without Google sign-in offers
// no Gmail action; without a Slack install the Slack step is open, and a non-admin gets no install
// button; a gateway without Slack (or a failed Slack read) leaves the step out; the checklist can't be
// hidden until every step is done.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import type { OnboardingState } from '../../../services/dashboardApi';
import type { SlackStatus } from '../../../services/slackApi';
import { json, stubFetch } from '../../../test/fetchStub';
import OnboardingChecklist from './OnboardingChecklist';

const GMAIL_CONNECT_URL = 'http://gateway.test/v1/connections/google/start?return_to=%2Fhome';

function state(overrides: Partial<OnboardingState> = {}): OnboardingState {
  return {
    mcp_url: 'https://gatepoint.example.test/mcp',
    gmail: { connected: false, email: null, can_connect: true },
    client: { connected: false },
    ...overrides,
  };
}

const SLACK_INSTALL_URL = 'http://gateway.test/v1/dashboard/slack/install';

function slackStatus(overrides: Partial<SlackStatus> = {}): SlackStatus {
  return {
    configured: true,
    mode: 'real',
    scopes: ['chat:write', 'channels:read'],
    can_manage: true,
    installed: false,
    installation: null,
    ...overrides,
  };
}

const installation = (channelId: string | null): SlackStatus['installation'] => ({
  team_id: 'T01',
  team_name: 'Acme',
  channel_id: channelId,
  installed_by_user_id: 'u-1',
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
});

const allDone = () =>
  state({ gmail: { connected: true, email: 'priya@acme.test', can_connect: true }, client: { connected: true } });

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

/** Without `slack`, GET /v1/dashboard/slack answers 404 (the Slack step is left out). */
function renderChecklist(body: OnboardingState, slack?: SlackStatus) {
  const api = stubFetch({
    'GET /v1/dashboard/onboarding': () => json(200, body),
    ...(slack ? { 'GET /v1/dashboard/slack': () => json(200, slack) } : {}),
  });
  const result = render(
    <MemoryRouter initialEntries={['/home']}>
      <Routes>
        <Route path="/home" element={<OnboardingChecklist scope="t-1.priya@acme.test" />} />
        <Route path="/permissions" element={<Link to="/home">Back home</Link>} />
        <Route path="/connect" element={<p>Connect page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return { api, ...result };
}

async function steps() {
  const list = await screen.findByRole('list');
  const [gmail, client, rules, slack] = within(list).getAllByRole('listitem');
  return { gmail, client, rules, slack, all: within(list).getAllByRole('listitem') };
}

describe('OnboardingChecklist', () => {
  it('leaves Connect Gmail unchecked and links it to the gateway when there is no Gmail connection', async () => {
    renderChecklist(state());

    const { gmail, all } = await steps();
    expect(all).toHaveLength(3);
    expect(gmail).toHaveTextContent('Connect Gmail (not done yet)');
    expect(within(gmail).getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute('href', GMAIL_CONNECT_URL);
    expect(screen.getByRole('img', { name: '0 of 3 steps done' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Finish setting up Gatepoint' })).toBeInTheDocument();
  });

  it('checks Gmail and the AI app from API state, and moves on to the rules', async () => {
    renderChecklist(
      state({ gmail: { connected: true, email: 'priya@acme.test', can_connect: true }, client: { connected: true } }),
    );

    const { gmail, client, rules } = await steps();
    expect(gmail).toHaveTextContent('Connect Gmail (done)');
    expect(gmail).toHaveTextContent('Connected as priya@acme.test.');
    expect(within(gmail).queryByRole('link')).not.toBeInTheDocument();
    expect(client).toHaveTextContent('Connect ChatGPT or Claude (done)');
    expect(within(client).queryByRole('link')).not.toBeInTheDocument();
    expect(rules).toHaveTextContent('Review your rules (not done yet)');
    expect(within(rules).getByRole('link', { name: 'Review' })).toHaveAttribute('href', '/permissions');
    expect(screen.getByRole('img', { name: '2 of 3 steps done' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hide' })).not.toBeInTheDocument();
  });

  it('links the AI app step to the Connect page until a client is connected', async () => {
    const user = userEvent.setup();
    renderChecklist(state({ gmail: { connected: true, email: null, can_connect: true } }));

    const { client } = await steps();
    expect(client).toHaveTextContent('Connect ChatGPT or Claude (not done yet)');
    await user.click(within(client).getByRole('link', { name: 'Connect' }));
    expect(screen.getByText('Connect page')).toBeInTheDocument();
  });

  it('offers no Gmail action when the gateway has no Google sign-in', async () => {
    renderChecklist(state({ gmail: { connected: false, email: null, can_connect: false } }));

    const { gmail } = await steps();
    expect(gmail).toHaveTextContent('Connect Gmail (not done yet)');
    expect(gmail).toHaveTextContent("This gateway can't connect Gmail yet.");
    expect(within(gmail).queryByRole('link')).not.toBeInTheDocument();
  });

  it('marks the rules reviewed after a visit, then can be hidden for good', async () => {
    const user = userEvent.setup();
    const done = state({
      gmail: { connected: true, email: 'priya@acme.test', can_connect: true },
      client: { connected: true },
    });
    const { unmount } = renderChecklist(done);

    await user.click(within((await steps()).rules).getByRole('link', { name: 'Review' }));
    await user.click(screen.getByRole('link', { name: 'Back home' }));

    expect((await steps()).rules).toHaveTextContent('Review your rules (done)');
    expect(screen.getByRole('heading', { name: "You're all set" })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: '3 of 3 steps done' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('list')).not.toBeInTheDocument();

    unmount();
    renderChecklist(done);
    expect(screen.queryByText('Getting started')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  describe('Slack step', () => {
    it('is open with a one-click install for an admin when Slack is not installed', async () => {
      renderChecklist(allDone(), slackStatus());

      const { slack, all } = await steps();
      expect(all).toHaveLength(4);
      expect(slack).toHaveTextContent('Connect Slack for approvals (not done yet)');
      expect(within(slack).getByRole('link', { name: 'Connect Slack' })).toHaveAttribute('href', SLACK_INSTALL_URL);
      expect(screen.getByRole('img', { name: '2 of 4 steps done' })).toBeInTheDocument();
    });

    it('gives a non-admin no install button', async () => {
      renderChecklist(allDone(), slackStatus({ can_manage: false }));

      const { slack } = await steps();
      expect(slack).toHaveTextContent('Connect Slack for approvals (not done yet)');
      expect(slack).toHaveTextContent('Ask a workspace admin to connect it.');
      expect(within(slack).queryByRole('link')).not.toBeInTheDocument();
    });

    it('is done once the workspace has a Slack install', async () => {
      renderChecklist(allDone(), slackStatus({ installed: true, installation: installation('C01') }));

      const { slack } = await steps();
      expect(slack).toHaveTextContent('Connect Slack for approvals (done)');
      expect(slack).toHaveTextContent('Installed in Acme. Approval requests go there.');
      expect(within(slack).queryByRole('link')).not.toBeInTheDocument();
    });

    it('is done but asks for a channel when none is picked yet', async () => {
      renderChecklist(allDone(), slackStatus({ installed: true, installation: installation(null) }));

      const { slack } = await steps();
      expect(slack).toHaveTextContent('Connect Slack for approvals (done)');
      expect(within(slack).getByRole('link', { name: 'Pick a channel' })).toHaveAttribute('href', '/settings');
    });

    it('is left out when the gateway has no Slack app configured', async () => {
      renderChecklist(allDone(), slackStatus({ configured: false, mode: null }));

      const { all } = await steps();
      expect(all).toHaveLength(3);
      expect(screen.queryByText(/Connect Slack/)).not.toBeInTheDocument();
    });

    it('is left out when the Slack status cannot be read', async () => {
      renderChecklist(allDone());

      const { all } = await steps();
      expect(all).toHaveLength(3);
      expect(screen.getByRole('img', { name: '2 of 3 steps done' })).toBeInTheDocument();
    });
  });
});
