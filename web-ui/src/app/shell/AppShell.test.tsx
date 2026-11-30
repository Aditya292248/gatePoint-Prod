// The signed-in shell against a stubbed gateway: the sidebar shows the workspace name and the user's role
// from GET /v1/dashboard/tenant, the user's own name from the session, and the pending-approvals count
// from GET /v1/dashboard/approvals. Negative cases: nothing of the old sample shell (Acme, Priya Shah,
// "Team workspace") appears; a role the gateway returns as VIEWER is shown as Viewer, never Admin; with
// no approvals waiting there is no badge; a failed tenant request shows an error, not a made-up workspace.
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import { pendingResponse, FORWARD, DRAFT } from '../../test/approvalsFixture';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import AppShell from './AppShell';

function renderShell() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/activity']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/activity" element={<p>the page</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const tenant =
  (role: string, name = 'Globex') =>
  () =>
    json(200, { tenant: { id: 't-1', name }, role });

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  window.localStorage.setItem('gatepoint.portalEmail', 'jo.park@globex.test');
  window.localStorage.setItem('gatepoint.portalUserName', 'Jo Park');
});

describe('AppShell', () => {
  it("shows the workspace name, the user's real role and the pending-approvals count", async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': tenant('REVIEWER'),
      'GET /v1/dashboard/approvals': () => json(200, { ...pendingResponse([FORWARD, DRAFT]), pending_count: 3 }),
    });
    renderShell();

    const sidebar = await screen.findByRole('complementary', { name: 'Main' });
    expect(within(sidebar).getByRole('group', { name: 'Workspace' })).toHaveTextContent('Globex');
    expect(within(sidebar).getByText('Jo Park')).toBeInTheDocument();
    expect(within(sidebar).getByText('Reviewer')).toBeInTheDocument();
    expect(await within(sidebar).findByLabelText('3 waiting')).toHaveTextContent('3');
    expect(await screen.findByRole('link', { name: 'Approvals: 3 waiting' })).toHaveAttribute('href', '/approvals');
    expect(screen.getByText('the page')).toBeInTheDocument();
  });

  it('shows Viewer for a viewer and no badge when nothing is waiting', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': tenant('VIEWER', 'Initech'),
      'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
    });
    renderShell();

    const sidebar = await screen.findByRole('complementary', { name: 'Main' });
    expect(within(sidebar).getByText('Viewer')).toBeInTheDocument();
    expect(within(sidebar).queryByText('Admin')).not.toBeInTheDocument();
    expect(within(sidebar).getByRole('group', { name: 'Workspace' })).toHaveTextContent('Initech');
    expect(within(sidebar).queryByLabelText(/waiting$/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Approvals: nothing waiting' })).toHaveAttribute('href', '/approvals');
  });

  it('keeps nothing of the old sample shell', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': tenant('ADMIN'),
      'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
    });
    renderShell();
    await screen.findByRole('complementary', { name: 'Main' });

    const text = document.body.textContent ?? '';
    for (const sample of ['Acme', 'Priya Shah', 'Team workspace']) expect(text).not.toContain(sample);
  });

  it('shows an error, not a made-up workspace, when the tenant cannot be loaded', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': () => apiError(500, 'internal_error', 'The gateway had a problem.'),
      'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
    });
    renderShell();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load your workspace: The gateway had a problem.',
    );
    expect(screen.queryByRole('complementary', { name: 'Main' })).not.toBeInTheDocument();
  });
});
