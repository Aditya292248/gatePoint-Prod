// Overview against a stubbed gateway: one fixed page whatever is set up. The headline and its one
// button (Connect an agent), the AI clients grouped by maker with a Set up link each, the server
// address and the Claude Code command to copy, and the tools with an account connected.
// The one notice that comes and goes: an agent is connected but there is no usable account, so it
// has no tools yet. Negative cases: the page looks the same for a fresh workspace and a set-up one
// (no headline, steps or cards that come and go); the notice stays away with an account, or with no
// agent; a tool nobody connected is not on it; approvals and activity are not on it, even while
// requests wait.
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { FORWARD, pendingResponse } from '../../../test/approvalsFixture';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { rulesResponse } from '../../../test/rulesFixture';
import OverviewPage from './OverviewPage';

const renderPage = () =>
  render(
    <MemoryRouter>
      <OverviewPage />
    </MemoryRouter>,
  );

const GMAIL_ACCOUNT = {
  id: 'conn-1',
  connector_id: 'gmail',
  user_id: 'user-1',
  user_email: 'priya@acme.com',
  external_email: 'priya@acme.com',
  granted_scopes: [],
  status: 'ACTIVE',
  last_error: null,
  created_at: '2026-11-01T00:00:00Z',
  last_used_at: null,
};

/** The gateway as a workspace sees it: which tool accounts are connected, whether an AI client is. */
const routes = ({ connections = [GMAIL_ACCOUNT] as unknown[], client = true, clientName = 'Claude' } = {}) => ({
  'GET /v1/dashboard/approvals': () => json(200, pendingResponse([FORWARD])),
  'GET /v1/dashboard/onboarding': () =>
    json(200, {
      mcp_url: 'https://gatepoint.test/mcp',
      gmail: { connected: connections.length > 0, email: null, can_connect: true },
      // The caller's own ACTIVE accounts, as the gateway reports them.
      connectors: [
        {
          connector_id: 'gmail',
          name: 'Gmail',
          connected: (connections as Array<{ status: string }>).some((row) => row.status === 'ACTIVE'),
        },
        { connector_id: 'github', name: 'GitHub', connected: false },
      ],
      client: client ? { connected: true, name: clientName } : { connected: false },
    }),
  'GET /v1/dashboard/connections': () => json(200, { connections }),
  // Gmail and GitHub are both supported; only Gmail has an account.
  'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
});

/** What the page shows that does not depend on data: the headings and Set up links, in order. */
const layout = () => [
  ...screen.getAllByRole('heading').map((heading) => heading.textContent),
  ...screen.getAllByRole('link', { name: /^Set up / }).map((link) => link.getAttribute('aria-label')),
];

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('OverviewPage', () => {
  it('shows one headline and Connect an agent, and the AI clients grouped by maker', async () => {
    stubFetch(routes());
    renderPage();

    expect(
      screen.getByRole('heading', { name: 'Let your AI agents use your tools, within your rules.', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect an agent' })).toHaveAttribute('href', '/connect');

    const claude = within(screen.getByRole('region', { name: 'Claude' }));
    expect(claude.getByRole('link', { name: 'Set up Claude' })).toHaveAttribute('href', '/connect?client=claude');
    expect(claude.getByRole('link', { name: 'Set up Claude Code' })).toHaveAttribute(
      'href',
      '/connect?client=claude-code',
    );
    const openai = within(screen.getByRole('region', { name: 'ChatGPT and Codex' }));
    expect(openai.getByRole('link', { name: 'Set up ChatGPT' })).toHaveAttribute('href', '/connect?client=chatgpt');
    expect(openai.getByRole('link', { name: 'Set up Codex' })).toHaveAttribute('href', '/connect?client=custom');
    expect(
      within(screen.getByRole('region', { name: 'Any other MCP client' })).getByRole('link', {
        name: 'Set up Cursor, VS Code and others',
      }),
    ).toHaveAttribute('href', '/connect?client=custom');
  });

  it('offers the server address and the Claude Code command to copy', async () => {
    stubFetch(routes());
    renderPage();

    expect(await screen.findByText('https://gatepoint.test/mcp')).toBeInTheDocument();
    expect(
      screen.getByText('claude mcp add --transport http gatepoint https://gatepoint.test/mcp'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the server address' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the Claude Code command' })).toBeInTheDocument();
  });

  it('lists the connected tool, opening its page, and nothing for a tool nobody connected (negative case)', async () => {
    stubFetch(routes());
    renderPage();

    const tools = within(await screen.findByRole('list', { name: 'Connected tools' }));
    expect(tools.getByRole('link', { name: /Gmail/ })).toHaveAttribute('href', '/connections/gmail');
    expect(tools.getAllByRole('listitem')).toHaveLength(1);
    // GitHub is supported but has no account: it is not on the home page.
    expect(document.body).not.toHaveTextContent('GitHub');
    expect(screen.getByRole('link', { name: 'Browse tools' })).toHaveAttribute('href', '/connections');
  });

  it('looks the same for a fresh workspace as for a set-up one (negative case)', async () => {
    stubFetch(routes({ connections: [], client: false }));
    const fresh = renderPage();
    expect(await screen.findByText(/No tools connected yet/)).toBeInTheDocument();
    const before = layout();
    fresh.unmount();

    stubFetch(routes());
    renderPage();
    await screen.findByRole('list', { name: 'Connected tools' });
    expect(layout()).toEqual(before);
    // No setup steps or next-step headline that change with what is done.
    expect(screen.queryByRole('list', { name: 'Setup' })).not.toBeInTheDocument();
  });

  it('says the agent has no tools yet when it is connected but no account is', async () => {
    stubFetch(routes({ connections: [] }));
    renderPage();

    const notice = (await screen.findByText(/is connected but has no tools yet/)).closest('[role="status"]');
    expect(notice).toHaveTextContent('Claude is connected but has no tools yet.');
    expect(within(notice as HTMLElement).getByRole('link', { name: /Connect an account/ })).toHaveAttribute(
      'href',
      '/connections',
    );
  });

  it('counts an account Gatepoint lost access to (ERROR) as no tools', async () => {
    stubFetch(routes({ connections: [{ ...GMAIL_ACCOUNT, status: 'ERROR' }], clientName: 'ChatGPT' }));
    renderPage();

    expect((await screen.findByText(/is connected but has no tools yet/)).closest('[role="status"]')).toHaveTextContent(
      'ChatGPT is connected but has no tools yet.',
    );
  });

  it("goes by the user's own accounts: a colleague's connection in the workspace list does not count", async () => {
    stubFetch({
      ...routes(),
      'GET /v1/dashboard/onboarding': () =>
        json(200, {
          mcp_url: 'https://gatepoint.test/mcp',
          gmail: { connected: false, email: null, can_connect: true },
          connectors: [{ connector_id: 'gmail', name: 'Gmail', connected: false }],
          client: { connected: true, name: 'Claude' },
        }),
    });
    renderPage();

    expect(await screen.findByText(/is connected but has no tools yet/)).toBeInTheDocument();
  });

  it('shows no "no tools" notice with a usable account, or with no agent connected (negative case)', async () => {
    stubFetch(routes());
    const withAccount = renderPage();
    await screen.findByRole('list', { name: 'Connected tools' });
    expect(screen.queryByText(/has no tools yet/)).not.toBeInTheDocument();
    withAccount.unmount();

    stubFetch(routes({ connections: [], client: false }));
    renderPage();
    expect(await screen.findByText(/No tools connected yet/)).toBeInTheDocument();
    expect(screen.queryByText(/has no tools yet/)).not.toBeInTheDocument();
  });

  it('keeps approvals and activity off the home page, even while a request waits (negative case)', async () => {
    stubFetch(routes());
    renderPage();

    await screen.findByRole('list', { name: 'Connected tools' });
    expect(screen.queryByText(FORWARD.summary)).not.toBeInTheDocument();
    expect(screen.queryByText(/Waiting for you|Recent activity/)).not.toBeInTheDocument();
  });

  it('says so when the tools or the server address cannot be loaded', async () => {
    stubFetch({
      ...routes(),
      'GET /v1/dashboard/connections': () => apiError(500, 'internal', 'Gateway unavailable'),
      'GET /v1/dashboard/onboarding': () => apiError(500, 'internal', 'Gateway unavailable'),
    });
    renderPage();

    expect(await screen.findByText("Couldn't load your tools.")).toBeInTheDocument();
    expect(await screen.findByText("Couldn't load the server address.")).toBeInTheDocument();
  });
});
