// Signing out from the account menu against a stubbed gateway: the app says "signed out" (clears what it
// knows and does a full load of the landing page, not the sign-in page) only once the gateway confirms the
// session is revoked.
//
// Negative cases: a logout that fails (a 500, a refused CSRF check, a network error) shows an error with a
// retry and leaves the user signed in, and a reload still shows the signed-in app because the cookies are
// still there; a retry that works then signs out, and a reload after that is signed out. A logout that
// works the first time still signs out; a 401 (the server has no live session) counts as signed out.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RequireAuth from '../../components/auth/RequireAuth';
import { AuthProvider, useAuth } from '../../context/AuthContext';
import { pendingResponse } from '../../test/approvalsFixture';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import AppShell from './AppShell';

const AuthState = () => {
  const { isAuthenticated } = useAuth();
  return <p>{isAuthenticated ? 'signed in' : 'signed out'}</p>;
};

function renderApp() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/activity']}>
        <AuthState />
        <Routes>
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route path="/activity" element={<p>the page</p>} />
          </Route>
          <Route path="/dashboard" element={<p>the sign-in page</p>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const clearCookie = () => {
  document.cookie = 'gp_csrf=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
};

/** What the gateway does on a good logout: revoke the session and clear the cookies. */
const logoutWorks = () => {
  clearCookie();
  return new Response(null, { status: 204 });
};

function stubGateway(logout: () => Response | Promise<Response>) {
  return stubFetch({
    'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Globex' }, role: 'ADMIN' }),
    'GET /v1/dashboard/approvals': () => json(200, pendingResponse([])),
    'POST /v1/portal/logout': logout,
  });
}

async function clickSignOut() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Account menu' }));
  await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
  return user;
}

// jsdom cannot load a page, so the full load is recorded instead.
let replace: ReturnType<typeof vi.fn>;

beforeEach(() => {
  replace = vi.fn();
  vi.stubGlobal('location', { ...window.location, replace });
  document.cookie = 'gp_csrf=csrf-token; path=/';
  window.localStorage.setItem('gatepoint.portalEmail', 'jo.park@globex.test');
  window.localStorage.setItem('gatepoint.portalUserName', 'Jo Park');
});

afterEach(() => {
  clearCookie();
  window.localStorage.clear();
});

describe('signing out from the account menu', () => {
  it('signs out and loads the landing page, not the sign-in page, once the gateway confirms', async () => {
    const { calls } = stubGateway(logoutWorks);
    renderApp();
    await clickSignOut();

    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls).toEqual([['/']]);
    expect(replace).not.toHaveBeenCalledWith('/dashboard');
    expect(screen.getByText('signed out')).toBeInTheDocument();
    expect(window.localStorage.getItem('gatepoint.portalEmail')).toBeNull();
    const logout = calls.find((call) => call.path === '/v1/portal/logout');
    expect(logout?.method).toBe('POST');
    expect(logout?.headers['x-csrf-token']).toBe('csrf-token');
  });

  it('counts a 401 (the server already has no live session) as signed out', async () => {
    stubGateway(() => {
      clearCookie();
      return apiError(401, 'unauthorized', 'Not signed in.');
    });
    renderApp();
    await clickSignOut();

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(screen.getByText('signed out')).toBeInTheDocument();
  });

  it.each([
    ['a 500', () => apiError(500, 'internal_error', 'The gateway had a problem.')],
    ['a refused CSRF check', () => apiError(403, 'csrf_failed', 'Missing or invalid CSRF token.')],
    [
      'a network error',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('after %s it shows an error with a retry, and the user stays signed in', async (_name, fail) => {
    stubGateway(fail);
    renderApp();
    await clickSignOut();

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not sign out.*still signed in/i);
    expect(screen.getByRole('menuitem', { name: 'Try again' })).toBeEnabled();
    expect(screen.getByText('signed in')).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByText('the sign-in page')).not.toBeInTheDocument();
    expect(screen.getByText('the page')).toBeInTheDocument();
    expect(window.localStorage.getItem('gatepoint.portalEmail')).toBe('jo.park@globex.test');
    expect(document.cookie).toContain('gp_csrf=csrf-token');
  });

  it('a reload after a failed sign-out is still signed in; the retry then signs out, and a reload after that is signed out', async () => {
    const gateway = stubGateway(() => apiError(500, 'internal_error'));
    const first = renderApp();
    const user = await clickSignOut();
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    // Reload: a new app reads the cookies, which the failed logout left alone.
    first.unmount();
    renderApp();
    expect(await screen.findByRole('complementary', { name: 'Main' })).toBeInTheDocument();
    expect(screen.getByText('signed in')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The gateway is back: the retry works.
    gateway.routes['POST /v1/portal/logout'] = logoutWorks;
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(screen.getByText('signed out')).toBeInTheDocument();

    // Reload again: the cookies are gone, so the app is signed out.
    document.body.innerHTML = '';
    renderApp();
    expect(screen.getByText('signed out')).toBeInTheDocument();
    expect(document.cookie).not.toContain('gp_csrf=csrf-token');
  });

  it('retries from the error: Try again sends the logout again and signs out when it works', async () => {
    const gateway = stubGateway(() => apiError(500, 'internal_error'));
    renderApp();
    const user = await clickSignOut();
    const retry = await screen.findByRole('menuitem', { name: 'Try again' });

    gateway.routes['POST /v1/portal/logout'] = logoutWorks;
    await user.click(retry);

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
    expect(screen.getByText('signed out')).toBeInTheDocument();
    expect(gateway.calls.filter((call) => call.path === '/v1/portal/logout')).toHaveLength(2);
  });

  it('shows no error before anyone signs out', async () => {
    stubGateway(logoutWorks);
    renderApp();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Account menu' }));

    const menu = screen.getByRole('menu');
    expect(within(menu).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });
});
