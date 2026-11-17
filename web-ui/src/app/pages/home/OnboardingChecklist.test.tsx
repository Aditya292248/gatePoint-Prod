// The Home checklist against stubbed GET /v1/dashboard/onboarding, /rules and /slack: each step's
// check and action follow the API state. Negative cases: with no Gmail connection step 1 is not
// checked and its action is Connect Gmail on the gateway; a gateway without Google sign-in offers no
// Gmail action; the rules step stays open until it's visited or a rule is changed; without a Slack
// install, or without a channel, the Slack step is open and a non-admin gets no button; a failed Slack
// read leaves the step open, never done; the checklist can't be hidden until every step is done, and
// comes back when a step undoes.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { OnboardingState } from '../../../services/dashboardApi';
import type { SlackStatus } from '../../../services/slackApi';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import type { RulesResponse } from '../../data/api';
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

type Effect = 'ALLOW' | 'ASK' | 'BLOCK';

/** The grid as a new workspace has it (the gateway's seeded defaults on the "*" row), plus `changes`. */
function rules(changes: Record<string, { effect: Effect; by: string }> = {}): RulesResponse {
  const actions: Array<{ id: string; verb: string; risk_tier: 'READ' | 'WRITE'; default_effect: Effect }> = [
    { id: 'gmail.search_messages', verb: 'read', risk_tier: 'READ', default_effect: 'ALLOW' },
    { id: 'gmail.get_message', verb: 'read', risk_tier: 'READ', default_effect: 'ALLOW' },
    { id: 'gmail.create_draft', verb: 'create', risk_tier: 'WRITE', default_effect: 'ASK' },
    { id: 'gmail.forward', verb: 'send', risk_tier: 'WRITE', default_effect: 'ASK' },
  ];
  const cell = (agentKey: string, actionId: string, effect: Effect, by: string | null) => ({
    agent_key: agentKey,
    action_id: actionId,
    effect,
    source: 'cell' as const,
    decided_by: `grid:${agentKey}:${actionId}`,
    overridden_by: null,
    conditions: [],
    inherited_conditions: [],
    custom: false,
    policy_missing: false,
    policy_id: `grid:${agentKey}:${actionId}`,
    policy_version: 1,
    updated_by_user_id: by,
    updated_at: null,
  });
  return {
    can_edit: true,
    organization_domains: [],
    connectors: [{ id: 'gmail', name: 'Gmail' }],
    agents: [
      { key: '*', name: 'All agents', kind: null },
      { key: 'agent-1', name: 'Claude', kind: 'MCP_CLIENT' },
    ],
    actions: actions.map((a) => ({ ...a, connector_id: 'gmail', title: a.id, args: [], condition_fields: [] })),
    cells: actions.flatMap((a) => [
      cell('*', a.id, changes[a.id]?.effect ?? a.default_effect, changes[a.id]?.by ?? 'system'),
      // An agent's own row never changes the "every agent" summary.
      cell('agent-1', a.id, 'BLOCK', null),
    ]),
  };
}

/** Someone in the workspace blocked forwarding. */
const changedRules = () => rules({ 'gmail.forward': { effect: 'BLOCK', by: 'u-1' } });

const noSlack = () => slackStatus({ configured: false, mode: null });

const allDone = () =>
  state({ gmail: { connected: true, email: 'priya@acme.test', can_connect: true }, client: { connected: true } });

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

/** By default the gateway has no Slack app (the step is left out) and the rules are the defaults. */
function renderChecklist(
  body: OnboardingState,
  slack: SlackStatus | 'error' = noSlack(),
  grid: RulesResponse | 'error' = rules(),
) {
  const api = stubFetch({
    'GET /v1/dashboard/onboarding': () => json(200, body),
    'GET /v1/dashboard/slack': () => (slack === 'error' ? apiError(500, 'internal') : json(200, slack)),
    'GET /v1/dashboard/rules': () => (grid === 'error' ? apiError(500, 'internal') : json(200, grid)),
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
    const { api } = renderChecklist(done);
    await vi.waitFor(() => expect(api.calls).toHaveLength(3));
    expect(screen.queryByText('Getting started')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('comes back after Hide when a step is no longer done', async () => {
    const user = userEvent.setup();
    const { unmount } = renderChecklist(allDone(), noSlack(), changedRules());
    await user.click(await screen.findByRole('button', { name: 'Hide' }));
    unmount();

    // Gmail was disconnected since.
    renderChecklist(state({ client: { connected: true } }), noSlack(), changedRules());

    const { gmail } = await steps();
    expect(gmail).toHaveTextContent('Connect Gmail (not done yet)');
    expect(screen.getByRole('heading', { name: 'Finish setting up Gatepoint' })).toBeInTheDocument();
  });

  describe('Rules step', () => {
    it("says what the workspace's default rules do", async () => {
      renderChecklist(allDone());

      const { rules: step } = await steps();
      expect(step).toHaveTextContent('Review your rules (not done yet)');
      expect(step).toHaveTextContent('By default, reading is allowed and drafting or sending asks you first.');
    });

    it('reflects changed rules and counts as done once someone has saved one', async () => {
      renderChecklist(allDone(), noSlack(), changedRules());

      const { rules: step } = await steps();
      expect(step).toHaveTextContent('Review your rules (done)');
      expect(step).toHaveTextContent('Right now, reading is allowed and drafting or sending depends on the action.');
      expect(within(step).queryByRole('link')).not.toBeInTheDocument();
    });

    it('keeps "By default" when only one agent has its own rule', async () => {
      const grid = rules();
      const agentCell = grid.cells.find((c) => c.agent_key === 'agent-1' && c.action_id === 'gmail.forward');
      if (agentCell) agentCell.updated_by_user_id = 'u-1';
      renderChecklist(allDone(), noSlack(), grid);

      const { rules: step } = await steps();
      expect(step).toHaveTextContent('Review your rules (done)');
      expect(step).toHaveTextContent('By default, reading is allowed and drafting or sending asks you first.');
    });

    it('falls back to general wording when the rules cannot be read', async () => {
      renderChecklist(allDone(), noSlack(), 'error');

      const { rules: step } = await steps();
      expect(step).toHaveTextContent('Review your rules (not done yet)');
      expect(step).toHaveTextContent('Choose what your agents can do on their own');
    });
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

    it('stays open and asks for a channel when none is picked yet', async () => {
      renderChecklist(allDone(), slackStatus({ installed: true, installation: installation(null) }));

      const { slack } = await steps();
      expect(slack).toHaveTextContent('Connect Slack for approvals (not done yet)');
      expect(within(slack).getByRole('link', { name: 'Pick a channel' })).toHaveAttribute('href', '/settings');
    });

    it('tells a non-admin to ask for a channel, with no button', async () => {
      renderChecklist(allDone(), slackStatus({ can_manage: false, installed: true, installation: installation(null) }));

      const { slack } = await steps();
      expect(slack).toHaveTextContent('Connect Slack for approvals (not done yet)');
      expect(slack).toHaveTextContent('Ask a workspace admin to pick the channel');
      expect(within(slack).queryByRole('link')).not.toBeInTheDocument();
    });

    it('is left out when the gateway has no Slack app configured', async () => {
      renderChecklist(allDone(), slackStatus({ configured: false, mode: null }));

      const { all } = await steps();
      expect(all).toHaveLength(3);
      expect(screen.queryByText(/Connect Slack/)).not.toBeInTheDocument();
    });

    it('stays open when the Slack status cannot be read, so the checklist is never all set by mistake', async () => {
      renderChecklist(allDone(), 'error', changedRules());

      const { slack, all } = await steps();
      expect(all).toHaveLength(4);
      expect(slack).toHaveTextContent('Connect Slack for approvals (not done yet)');
      expect(within(slack).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
      expect(screen.getByRole('img', { name: '3 of 4 steps done' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Hide' })).not.toBeInTheDocument();
    });
  });
});
