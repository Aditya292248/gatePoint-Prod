// Home against a stubbed gateway: every card shows what GET /v1/dashboard/home, /approvals, /audit and
// /audit/verify return, a brand-new workspace gets empty states that say what to do next, and a card whose
// request fails says so without taking the others down. Negative case: Home shows nothing from the old
// sample data (its names, numbers and "Sample data" tag) and sends no request outside /v1/dashboard.
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import type { OnboardingState } from '../../services/dashboardApi';
import { AUDIT_ENTRIES } from '../../test/auditFixture';
import { DRAFT, FORWARD, pendingResponse } from '../../test/approvalsFixture';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import type { ShellData } from '../data/types';
import { PendingApprovalsContext } from '../shell/pendingApprovals';
import HomePage from './HomePage';

const shellData = (pendingApprovals: number): ShellData => ({
  workspace: { name: 'Globex' },
  user: { name: 'Jo Park', firstName: 'Jo', role: 'Admin', initial: 'J' },
  pendingApprovals,
});

/** The shell's shared count, as AppShell provides it: starts at the badge's number, pages may update it. */
function PendingCount({ initial, children }: { initial: number; children: React.ReactNode }) {
  const [count, setCount] = React.useState<number | null>(initial);
  const value = React.useMemo(() => ({ count, setCount, refresh: () => undefined }), [count]);
  return <PendingApprovalsContext.Provider value={value}>{children}</PendingApprovalsContext.Provider>;
}

function renderHome(pendingApprovals = 0) {
  return render(
    <AuthProvider>
      <PendingCount initial={pendingApprovals}>
        <MemoryRouter initialEntries={['/home']}>
          <Routes>
            <Route element={<Outlet context={shellData(pendingApprovals)} />}>
              <Route path="/home" element={<HomePage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </PendingCount>
    </AuthProvider>,
  );
}

const onboarding = (overrides: Partial<OnboardingState> = {}): OnboardingState => ({
  mcp_url: 'https://gatepoint.example.test/mcp',
  gmail: { connected: true, email: 'jo@globex.test', can_connect: true },
  client: { connected: true },
  ...overrides,
});

const verifiedNow = () => ({ ok: true, checked: 9, verifiedAt: new Date().toISOString() });
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const busy = {
  last24h: { allowed: 31, asked: 3, blocked: 1 },
  agent_count: 7,
  agents: [
    { id: 'agent-1', name: 'Inbox agent', last_active_at: minutesAgo(4), requests_24h: 34 },
    { id: 'agent-2', name: 'Quiet agent', last_active_at: null, requests_24h: 0 },
  ],
};

const empty = { last24h: { allowed: 0, asked: 0, blocked: 0 }, agent_count: 0, agents: [] };

const routesFor = (overrides: Record<string, () => Response> = {}) => ({
  'GET /v1/dashboard/home': () => json(200, busy),
  'GET /v1/dashboard/approvals': () => json(200, pendingResponse([FORWARD, DRAFT])),
  'GET /v1/dashboard/audit': () =>
    json(200, { entries: AUDIT_ENTRIES.filter((entry) => entry.toolCallId), nextCursor: null }),
  'GET /v1/dashboard/audit/verify': () => json(200, verifiedNow()),
  'GET /v1/dashboard/onboarding': () => json(200, onboarding()),
  'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Globex' }, role: 'ADMIN' }),
  ...overrides,
});

const card = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('HomePage', () => {
  it("shows the workspace's own numbers, calls, approvals, agents and audit state", async () => {
    const { calls } = stubFetch(routesFor());
    renderHome(2);

    const summary = await screen.findByRole('region', { name: 'Last 24 hours' });
    expect(await within(summary).findByText('31')).toBeInTheDocument();
    expect(within(summary).getByText('Allowed').previousSibling).toHaveTextContent('31');
    expect(within(summary).getByText('Asked you').previousSibling).toHaveTextContent('3');
    expect(within(summary).getByText('Blocked').previousSibling).toHaveTextContent('1');
    expect(screen.getByText(/Your agents made 35 requests in the last 24 hours\. 2 are waiting/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/, Jo$/);
    expect(screen.getByRole('link', { name: /Review 2 requests/ })).toBeInTheDocument();

    const recent = await screen.findByRole('region', { name: 'Recent' });
    const calls24 = await within(recent).findAllByRole('listitem');
    expect(calls24).toHaveLength(2);
    expect(calls24[0]).toHaveTextContent('Reader · Priya asked to read an email');
    expect(calls24[0]).toHaveTextContent('Done');
    expect(calls24[1]).toHaveTextContent('Claude · Priya asked to forward an email to billing@evil-payments.com');
    expect(calls24[1]).toHaveTextContent('Denied');

    const waiting = card('Waiting for you');
    const waitingItems = await within(waiting).findAllByRole('listitem');
    expect(waitingItems).toHaveLength(2);
    expect(waitingItems[0]).toHaveTextContent(FORWARD.summary);
    expect(waitingItems[0]).toHaveTextContent('Inbox agent for priya@acme.com');
    expect(within(waiting).getByRole('link', { name: 'Open approvals' })).toHaveAttribute('href', '/approvals');

    const agents = card('Your agents');
    const rows = await within(agents).findAllByRole('link', { name: /agent/ });
    expect(rows[0]).toHaveTextContent('Inbox agent');
    expect(rows[0]).toHaveTextContent('Active 4 min ago · 34 requests in 24 hours');
    expect(rows[1]).toHaveTextContent('Quiet agent');
    expect(rows[1]).toHaveTextContent('No requests yet');
    expect(within(agents).getByRole('link', { name: 'See all 7 agents' })).toHaveAttribute('href', '/agents');

    expect(await screen.findByText('Audit log is intact')).toBeInTheDocument();
    expect(screen.getByText(/9 entries, each linked to the one before/)).toBeInTheDocument();

    const audit = calls.find((call) => call.path === '/v1/dashboard/audit');
    expect(new URL(audit!.url).searchParams.get('kind')).toBe(
      'call.requested,policy.decided,approval.requested,approval.decided,call.executed,call.outcome_unknown',
    );
    expect(calls.find((call) => call.path === '/v1/dashboard/approvals')?.url).toContain('limit=5');
  });

  it('tells a brand-new workspace to connect Gmail, and shows zeros and no agents', async () => {
    stubFetch(
      routesFor({
        'GET /v1/dashboard/home': () => json(200, empty),
        'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
        'GET /v1/dashboard/audit': () => json(200, { entries: [], nextCursor: null }),
        'GET /v1/dashboard/audit/verify': () =>
          json(200, { ok: true, checked: 1, verifiedAt: new Date().toISOString() }),
        'GET /v1/dashboard/onboarding': () =>
          json(
            200,
            onboarding({ gmail: { connected: false, email: null, can_connect: true }, client: { connected: false } }),
          ),
      }),
    );
    renderHome(0);

    const summary = await screen.findByRole('region', { name: 'Last 24 hours' });
    expect(await within(summary).findByText('No requests in the last 24 hours')).toBeInTheDocument();
    expect(within(summary).getByText('Allowed').previousSibling).toHaveTextContent('0');
    expect(await within(summary).findByText('Connect Gmail to give your agents something to do.')).toBeInTheDocument();
    expect(within(summary).getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute(
      'href',
      expect.stringContaining('/v1/connections/google/start?return_to=%2Fhome'),
    );
    expect(screen.getByText('Your agents have not made any requests in the last 24 hours.')).toBeInTheDocument();

    expect(await within(card('Recent')).findByText('Nothing has happened yet')).toBeInTheDocument();
    // One call to action, in the 24-hour card, not repeated in Recent.
    expect(within(card('Recent')).queryByRole('link')).not.toBeInTheDocument();
    expect(await within(card('Waiting for you')).findByText('Nothing is waiting for you')).toBeInTheDocument();
    expect(within(card('Your agents')).getByText('No agents yet')).toBeInTheDocument();
    expect(await screen.findByText(/1 entry, each linked to the one before/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Review \d+ request/ })).not.toBeInTheDocument();
  });

  it('points a workspace with Gmail but no AI app to Connect AI', async () => {
    stubFetch(
      routesFor({
        'GET /v1/dashboard/home': () => json(200, empty),
        'GET /v1/dashboard/onboarding': () => json(200, onboarding({ client: { connected: false } })),
      }),
    );
    renderHome(0);

    const summary = await screen.findByRole('region', { name: 'Last 24 hours' });
    const link = await within(summary).findByRole('link', { name: 'Connect an AI app' });
    expect(link).toHaveAttribute('href', '/connect');
  });

  it('says which card failed and still shows the others', async () => {
    stubFetch(
      routesFor({
        'GET /v1/dashboard/home': () => apiError(500, 'internal_error', 'The gateway had a problem.'),
        'GET /v1/dashboard/audit/verify': () =>
          json(200, { ok: false, checked: 9, firstBadSeq: '4', verifiedAt: minutesAgo(0) }),
      }),
    );
    renderHome(2);

    const summary = await screen.findByRole('region', { name: 'Last 24 hours' });
    expect(await within(summary).findByRole('alert')).toHaveTextContent(
      "Couldn't load the last 24 hours: The gateway had a problem.",
    );
    expect(within(card('Your agents')).getByRole('alert')).toHaveTextContent("Couldn't load your agents");
    expect(await within(card('Waiting for you')).findByText(FORWARD.summary, { exact: false })).toBeInTheDocument();
    expect(await screen.findByText('Audit log check failed')).toBeInTheDocument();
    expect(screen.getByText(/does not match its hashes from entry 4/)).toBeInTheDocument();
  });

  it('shows skeletons while the cards load', () => {
    stubFetch(routesFor());
    renderHome(0);

    expect(screen.getByLabelText('Loading the last 24 hours')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByLabelText('Loading approvals')).toHaveAttribute('aria-busy', 'true');
  });

  it('shows nothing from the old sample data and requests nothing outside the gateway API', async () => {
    const { calls } = stubFetch(
      routesFor({
        'GET /v1/dashboard/home': () => json(200, empty),
        'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
        'GET /v1/dashboard/audit': () => json(200, { entries: [], nextCursor: null }),
      }),
    );
    renderHome(0);
    await screen.findByText('Nothing is waiting for you');
    await screen.findByText('Audit log is intact');
    await screen.findByText('Nothing has happened yet');

    const text = document.body.textContent ?? '';
    for (const sample of [
      'Sample data',
      'Priya Shah',
      'OpenClaw',
      'ChatGPT · Priya',
      'dana@northwind.io',
      'evil-payments.com',
      '1,284',
      'Most requests were reading and drafting email',
    ]) {
      expect(text).not.toContain(sample);
    }
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) expect(call.path).toMatch(/^\/v1\/(dashboard|connections)\//);
  });
});
