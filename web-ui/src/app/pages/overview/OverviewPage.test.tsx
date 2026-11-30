// Overview against a stubbed gateway: the last-24-hours summary, a notice when approvals wait, the two
// request views (Recent from the decision log, Needs approval from the approvals inbox) with policy
// decision and execution shown apart, the agent filter, and each row opening the full request. Negative
// cases: no approval notice when nothing waits; a filter that matches nothing says so and offers to
// show all agents; a failed load says so with a retry instead of an empty list.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DRAFT, FORWARD, pendingResponse } from '../../../test/approvalsFixture';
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

const INBOX = { id: 'agent-1', name: 'Inbox agent' };
const READER = { id: 'agent-2', name: 'Reader' };

/** Newest first: a read by Reader that was allowed but failed when it ran, and a blocked forward by Inbox agent. */
const AUDIT = [
  auditEntry(6, 'call.executed', 'Gmail read failed (upstream_error)', 'block', {
    toolCallId: 'call-read',
    agent: READER,
  }),
  auditEntry(5, 'policy.decided', 'Gmail read is set to Allow for all agents', 'allow', {
    toolCallId: 'call-read',
    agent: READER,
  }),
  auditEntry(4, 'call.requested', 'Reader asked to read an email', 'neutral', {
    toolCallId: 'call-read',
    agent: READER,
  }),
  auditEntry(2, 'policy.decided', 'Forward is set to Block for Inbox agent', 'block', {
    toolCallId: 'call-blocked',
    agent: INBOX,
  }),
  auditEntry(1, 'call.requested', 'Inbox agent asked to forward an email to x@evil.test', 'neutral', {
    toolCallId: 'call-blocked',
    agent: INBOX,
  }),
];

const routes = (pending = pendingResponse([FORWARD, DRAFT])) => ({
  'GET /v1/dashboard/home': () =>
    json(200, {
      last24h: { allowed: 5, asked: 2, blocked: 1 },
      agent_count: 2,
      agents: [
        { id: INBOX.id, name: INBOX.name, last_active_at: new Date().toISOString(), requests_24h: 4 },
        { id: READER.id, name: READER.name, last_active_at: null, requests_24h: 0 },
      ],
    }),
  'GET /v1/dashboard/approvals': () => json(200, pending),
  'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT, nextCursor: null }),
  'GET /v1/dashboard/agents': () =>
    json(200, { agents: [INBOX, READER].map((agent) => ({ ...agent, createdAt: '2026-11-01T00:00:00Z' })) }),
  'GET /v1/dashboard/onboarding': () =>
    json(200, {
      mcp_url: 'http://gateway.test/mcp',
      gmail: { connected: true, email: 'priya@acme.com', can_connect: true },
      client: { connected: true },
    }),
  'GET /v1/dashboard/connections': () =>
    json(200, {
      connections: [
        {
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
        },
      ],
    }),
  'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  setCount.mockClear();
});

const requestsTable = () => screen.findByRole('table');
const rowOf = (text: string) =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .find((row) => row.textContent?.includes(text))!;

describe('OverviewPage', () => {
  it('summarizes the day, says how many approvals wait, and links Add agent to the connect flow', async () => {
    stubFetch(routes());
    renderPage();

    const summary = await screen.findByLabelText('Last 24 hours');
    expect(summary).toHaveTextContent('8 requests');
    // The waiting count comes from the approvals inbox, which can answer after the day's numbers.
    await waitFor(() => expect(summary).toHaveTextContent('2 awaiting approval'));
    expect(summary).toHaveTextContent('1 blocked');
    expect(screen.getByText('2 requests need your approval')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review requests' })).toHaveAttribute('href', '/approvals');
    expect(screen.getByRole('link', { name: 'Add agent' })).toHaveAttribute('href', '/connect');
    expect(setCount).toHaveBeenLastCalledWith(2);
  });

  it('shows the policy decision and the execution apart, and each row opens the full request', async () => {
    stubFetch(routes());
    renderPage();
    await requestsTable();

    const read = rowOf('Reader asked to read an email');
    expect(within(read).getAllByText('Allowed')).toHaveLength(2);
    expect(within(read).getAllByText('Failed')).toHaveLength(2);
    expect(within(read).getByRole('link', { name: /^Inspect/ })).toHaveAttribute('href', '/activity?request=call-read');

    const blocked = rowOf('Inbox agent asked to forward');
    expect(within(blocked).getAllByText('Blocked')).toHaveLength(2);
    expect(within(blocked).getAllByText('Did not run')).toHaveLength(2);
  });

  it('lists the requests that need approval in their own view, each opening its approval', async () => {
    stubFetch(routes());
    renderPage();
    await requestsTable();

    await userEvent.click(screen.getByRole('tab', { name: /Needs approval/ }));
    const row = rowOf(FORWARD.summary);
    expect(within(row).getAllByText('Approval required')).toHaveLength(2);
    expect(within(row).getAllByText('Awaiting approval')).toHaveLength(2);
    expect(within(row).getByRole('link', { name: /^Review/ })).toHaveAttribute('href', `/approvals/${FORWARD.id}`);
    expect(screen.getByRole('link', { name: 'Open approvals' })).toHaveAttribute('href', '/approvals');
  });

  it('filters by agent, and says so when the agent has nothing in this view', async () => {
    stubFetch(routes());
    renderPage();
    await requestsTable();

    const filter = screen.getByRole('combobox', { name: 'Filter requests by agent' });
    await screen.findByRole('option', { name: 'Reader' });
    await userEvent.selectOptions(filter, READER.id);
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
    expect(screen.queryByText(/Inbox agent asked to forward/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: /Needs approval/ }));
    expect(screen.getByText('No requests match this view')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all agents' }));
    expect(rowOf(FORWARD.summary)).toBeTruthy();
  });

  it('shows the connected agents, the Gmail account and the workspace defaults to the side', async () => {
    stubFetch(routes());
    renderPage();

    const side = await screen.findByRole('complementary', { name: 'Workspace' });
    expect(await within(side).findByText('Inbox agent')).toBeInTheDocument();
    expect(within(side).getByText('No requests yet')).toBeInTheDocument();
    expect(await within(side).findByText('priya@acme.com')).toBeInTheDocument();
    expect(within(side).getByText('Connected')).toBeInTheDocument();
    expect(await within(side).findByText('Read email')).toBeInTheDocument();
  });

  it('shows no approval notice when nothing is waiting', async () => {
    stubFetch(routes(pendingResponse([])));
    renderPage();

    await requestsTable();
    expect(screen.queryByText(/need your approval/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: /Needs approval/ }));
    expect(screen.getByText('Nothing needs approval')).toBeInTheDocument();
  });

  it('says it could not load the requests, with a retry, instead of an empty list', async () => {
    const { routes: live } = stubFetch({
      ...routes(),
      'GET /v1/dashboard/audit': () => apiError(500, 'internal', 'Gateway unavailable'),
    });
    renderPage();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load requests: Gateway unavailable");
    expect(screen.queryByRole('heading', { name: 'No requests yet' })).not.toBeInTheDocument();

    Object.assign(live, { 'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT, nextCursor: null }) });
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await requestsTable()).toBeInTheDocument();
  });
});
