// Overview against a stubbed gateway: one headline and one next step picked from what is set up (a
// fresh workspace is asked to connect a tool; with a tool but no AI client, to add Gatepoint to one;
// once both are done, to review what waits), the connected tools, the AI clients, the server address,
// approvals while some wait, and recent requests, each opening its full record.
// Negative cases: a tool nobody connected appears nowhere on the page; no approvals card when nothing
// waits; a failed load says so with a retry instead of an empty list.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FORWARD, DRAFT, pendingResponse } from '../../../test/approvalsFixture';
import { auditEntry } from '../../../test/auditFixture';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { rulesResponse } from '../../../test/rulesFixture';
import { PendingApprovalsContext } from '../../shell/pendingApprovals';
import OverviewPage from './OverviewPage';

const setCount = vi.fn();

const renderPage = () =>
  render(
    <MemoryRouter>
      <PendingApprovalsContext.Provider value={{ count: null, setCount, refresh: () => undefined }}>
        <OverviewPage />
      </PendingApprovalsContext.Provider>
    </MemoryRouter>,
  );

const READER = { id: 'agent-2', name: 'Reader' };

/** Newest first: a read by Reader that was allowed. */
const AUDIT = [
  auditEntry(5, 'policy.decided', 'Gmail read is set to Allow for all agents', 'allow', {
    toolCallId: 'call-read',
    agent: READER,
  }),
  auditEntry(4, 'call.requested', 'Reader asked to read an email', 'neutral', {
    toolCallId: 'call-read',
    agent: READER,
  }),
];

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
const routes = ({
  connections = [GMAIL_ACCOUNT] as unknown[],
  client = true,
  pending = pendingResponse([FORWARD, DRAFT]),
  audit = AUDIT,
} = {}) => ({
  'GET /v1/dashboard/approvals': () => json(200, pending),
  'GET /v1/dashboard/audit': () => json(200, { entries: audit, nextCursor: null }),
  'GET /v1/dashboard/onboarding': () =>
    json(200, {
      mcp_url: 'https://gatepoint.test/mcp',
      gmail: { connected: connections.length > 0, email: null, can_connect: true },
      client: { connected: client },
    }),
  'GET /v1/dashboard/connections': () => json(200, { connections }),
  // Gmail and GitHub are both supported; only Gmail has an account.
  'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  setCount.mockClear();
});

describe('OverviewPage', () => {
  it('asks a fresh workspace to connect a tool first, with the setup steps and no approvals', async () => {
    stubFetch(routes({ connections: [], client: false, pending: pendingResponse([]), audit: [] }));
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Put your AI agents behind Gatepoint', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect a tool' })).toHaveAttribute('href', '/connections');
    const steps = within(screen.getByRole('list', { name: 'Setup' }));
    expect(steps.getAllByRole('listitem').map((step) => step.textContent)).toEqual([
      '1Connect a tool',
      '2Add Gatepoint to your AI client',
    ]);
    expect(steps.getByText('Connect a tool').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(await screen.findByText(/No tools connected yet/)).toBeInTheDocument();
    expect(await screen.findByText(/No requests yet/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /Waiting for you/ })).not.toBeInTheDocument();
    // The server address is there from the start, to copy.
    expect(await screen.findByText('https://gatepoint.test/mcp')).toBeInTheDocument();
  });

  it('asks a workspace with a tool but no AI client to add Gatepoint to Claude or ChatGPT', async () => {
    stubFetch(routes({ client: false, pending: pendingResponse([]) }));
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Now add Gatepoint to your AI client', level: 1 }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Connect an agent' })).toHaveAttribute('href', '/connect');
    expect(within(screen.getByRole('list', { name: 'Setup' })).getByText('(done)')).toBeInTheDocument();

    const clients = within(screen.getByRole('region', { name: 'Add Gatepoint to your AI client' }));
    expect(clients.getByRole('link', { name: /Claude Code/ })).toHaveAttribute('href', '/connect?client=claude-code');
    expect(clients.getByRole('link', { name: /^Claude Set up/ })).toHaveAttribute('href', '/connect?client=claude');
    expect(clients.getByRole('link', { name: /ChatGPT/ })).toHaveAttribute('href', '/connect?client=chatgpt');
    expect(clients.getByRole('link', { name: /Another MCP client/ })).toHaveAttribute('href', '/connect?client=custom');
    // Adding a client is the next step, so its card comes before the tools.
    const cards = screen.getAllByRole('region').map((region) => region.getAttribute('aria-labelledby'));
    expect(cards.indexOf('overview-clients')).toBeLessThan(cards.indexOf('overview-tools'));
  });

  it('lists the connected tool with its account, opening its page, and nothing for tools nobody connected (negative case)', async () => {
    stubFetch(routes({ pending: pendingResponse([]) }));
    renderPage();

    const tools = within(await screen.findByRole('list', { name: 'Connected tools' }));
    const gmail = tools.getByRole('link', { name: /Gmail/ });
    expect(gmail).toHaveAttribute('href', '/connections/gmail');
    expect(gmail).toHaveTextContent('priya@acme.com');
    expect(gmail).toHaveTextContent('Connected');
    expect(tools.getAllByRole('listitem')).toHaveLength(1);
    // GitHub is supported but has no account: it shows nowhere on the home page.
    expect(document.body).not.toHaveTextContent('GitHub');
    expect(screen.getByRole('link', { name: 'Browse tools' })).toHaveAttribute('href', '/connections');
  });

  it('shows the requests waiting for approval, each opening its approval, and makes reviewing them the next step', async () => {
    stubFetch(routes());
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Your agents work through Gatepoint', level: 1 }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Review 2 requests' })).toHaveAttribute('href', '/approvals');
    expect(screen.queryByRole('list', { name: 'Setup' })).not.toBeInTheDocument();

    const waiting = within(screen.getByRole('list', { name: 'Requests waiting for approval' }));
    expect(waiting.getByRole('link', { name: `Review: ${FORWARD.summary}` })).toHaveAttribute(
      'href',
      `/approvals/${FORWARD.id}`,
    );
    expect(waiting.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByLabelText('2 waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open approvals' })).toHaveAttribute('href', '/approvals');
    expect(setCount).toHaveBeenLastCalledWith(2);
  });

  it('shows no approvals card when nothing is waiting (negative case)', async () => {
    stubFetch(routes({ pending: pendingResponse([]) }));
    renderPage();

    expect(await screen.findByRole('link', { name: 'Connect an agent' })).toBeInTheDocument();
    // Once the inbox has answered (with nothing), there is still no card.
    await waitFor(() => expect(setCount).toHaveBeenLastCalledWith(0));
    expect(screen.queryByText('Waiting for you')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Review/ })).not.toBeInTheDocument();
  });

  it('lists recent requests with their decision, each opening its record, and links to Activity', async () => {
    stubFetch(routes({ pending: pendingResponse([]) }));
    renderPage();

    const recent = within(await screen.findByRole('list', { name: 'Recent requests' }));
    const read = recent.getByRole('link', { name: /Reader asked to read an email/ });
    expect(read).toHaveAttribute('href', '/activity?request=call-read');
    expect(read).toHaveTextContent('Allowed');
    expect(screen.getByRole('link', { name: 'Open activity' })).toHaveAttribute('href', '/activity');
  });

  it('says it could not load recent requests, with a retry, instead of an empty list', async () => {
    const { routes: live } = stubFetch({
      ...routes({ pending: pendingResponse([]) }),
      'GET /v1/dashboard/audit': () => apiError(500, 'internal', 'Gateway unavailable'),
    });
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load recent requests: Gateway unavailable");
    expect(screen.queryByText(/No requests yet/)).not.toBeInTheDocument();

    Object.assign(live, { 'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT, nextCursor: null }) });
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('list', { name: 'Recent requests' })).toBeInTheDocument();
  });
});
