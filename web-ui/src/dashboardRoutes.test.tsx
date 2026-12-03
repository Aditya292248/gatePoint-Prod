// One signed-in dashboard: the old screens (/settings, /agents/:id and its monitor and settings pages,
// the People placeholder) send you to the page that replaced them, Settings is a real page, and the
// pending-approvals count is the same number in the sidebar badge, on Overview and in the inbox.
//
// Negative cases: an approval answered on its own page must not leave the badge showing it; a request
// that arrives while Overview is open must not leave its approval notice behind the badge; no nav entry
// leads to a "This page is on its way" placeholder.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from './App';
import { AuthProvider } from './context/AuthContext';
import { DRAFT, FORWARD, detailResponse, pendingResponse } from './test/approvalsFixture';
import { json, stubFetch } from './test/fetchStub';

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function renderAt(path: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
        <Where />
      </MemoryRouter>
    </AuthProvider>,
  );
}

const where = () => screen.getByTestId('where').textContent;

// App.jsx loads every page but the landing page on demand. Load the signed-in pages once up front so
// the first test to visit one is not timed against compiling it.
beforeAll(async () => {
  await Promise.all([
    import('./app/shell/AppShell'),
    import('./app/pages/overview/OverviewPage'),
    import('./app/pages/approvals/ApprovalsPage'),
    import('./app/pages/activity/ActivityPage'),
    import('./app/pages/settings/SettingsPage'),
  ]);
});

const slackStatus = {
  configured: true,
  mode: 'real',
  scopes: [],
  can_manage: true,
  installed: false,
  installation: null,
};

const baseRoutes = {
  'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Globex' }, role: 'ADMIN' }),
  'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
  'GET /v1/dashboard/slack': () => json(200, slackStatus),
  'GET /v1/dashboard/personal-access-tokens': () => json(200, { tokens: [] }),
};

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  window.localStorage.setItem('gatepoint.portalTenantId', 't-1');
  window.localStorage.setItem('gatepoint.portalEmail', 'jo.park@globex.test');
  window.localStorage.setItem('gatepoint.portalUserName', 'Jo Park');
});

afterEach(() => {
  vi.useRealTimers();
});

describe('old screens redirect to their replacements', () => {
  it.each([
    ['/settings', '/workspace/settings'],
    ['/settings?slack=installed', '/workspace/settings?slack=installed'],
    ['/agents/agent-1', '/agents'],
    ['/agents/agent-1/settings', '/agents'],
    ['/agents/agent-1/monitor', '/activity'],
    ['/workspace/people', '/overview'],
    ['/home', '/overview'],
    ['/home?connected=gmail', '/overview?connected=gmail'],
  ])('%s goes to %s', async (from, to) => {
    stubFetch(baseRoutes);
    renderAt(from);
    await waitFor(() => expect(where()).toBe(to));
  });

  it('sends an unknown address to the landing page instead of a blank screen', async () => {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    );
    stubFetch(baseRoutes);
    renderAt('/no-such-page');
    await waitFor(() => expect(where()).toBe('/'));
  });
});

describe('navigation', () => {
  it('has no entry for an unbuilt page, and Settings holds Slack and access tokens', async () => {
    stubFetch(baseRoutes);
    renderAt('/workspace/settings');

    const sidebar = await screen.findByRole('complementary', { name: 'Main' });
    expect(within(sidebar).queryByRole('link', { name: /people/i })).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('link', { name: /settings/i })).toHaveAttribute('href', '/workspace/settings');

    expect(await screen.findByRole('heading', { name: 'Personal API tokens' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(await screen.findByRole('heading', { name: /slack/i })).toBeInTheDocument();
    expect(screen.queryByText(/on its way/i)).not.toBeInTheDocument();
  });
});

describe('the pending-approvals count agrees everywhere', () => {
  it('drops the badge as soon as an approval is answered on its own page', async () => {
    let waiting = [FORWARD];
    stubFetch({
      ...baseRoutes,
      'GET /v1/dashboard/approvals': () => json(200, pendingResponse(waiting)),
      [`GET /v1/dashboard/approvals/${FORWARD.id}`]: () => json(200, detailResponse()),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => {
        waiting = [];
        return json(200, { success: true });
      },
    });
    renderAt(`/approvals/${FORWARD.id}`);

    const sidebar = await screen.findByRole('complementary', { name: 'Main' });
    expect(await within(sidebar).findByLabelText('1 waiting')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: /^Approve once/ }));

    await waitFor(() => expect(within(sidebar).queryByLabelText(/waiting$/)).not.toBeInTheDocument());
  });

  it("keeps Overview's approval notice and Needs approval view in step with the badge when a new request arrives", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let waiting = [FORWARD];
    stubFetch({
      ...baseRoutes,
      'GET /v1/dashboard/approvals': () => json(200, pendingResponse(waiting)),
      'GET /v1/dashboard/home': () =>
        json(200, { last24h: { allowed: 4, asked: 2, blocked: 0 }, agent_count: 0, agents: [] }),
      'GET /v1/dashboard/audit': () => json(200, { entries: [], nextCursor: null }),
    });
    renderAt('/overview');

    const sidebar = await screen.findByRole('complementary', { name: 'Main' });
    expect(await within(sidebar).findByLabelText('1 waiting')).toBeInTheDocument();
    expect(await screen.findByText('1 request needs your approval')).toBeInTheDocument();

    // A second request is held; the shell's next poll sees it.
    waiting = [DRAFT, FORWARD];
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });

    expect(await within(sidebar).findByLabelText('2 waiting')).toBeInTheDocument();
    expect(await screen.findByText('2 requests need your approval')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Needs approval/ })).toHaveTextContent('2');
    await userEvent.click(screen.getByRole('tab', { name: /Needs approval/ }));
    expect(within(screen.getByRole('table')).getAllByText(DRAFT.summary)).toHaveLength(1);
  });
});
