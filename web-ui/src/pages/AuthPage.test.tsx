// Sign-in with ?returnTo: the page sends return_to to the gateway and goes where the gateway
// echoes; an unsafe returnTo (open redirect attempt) is neither sent nor followed.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { AuthProvider } from '../context/AuthContext';
import { json, stubFetch } from '../test/fetchStub';
import DashboardPage from './DashboardPage';

const Probe = () => {
  const location = useLocation();
  return <p data-testid="landed">{`${location.pathname}${location.search}`}</p>;
};

function renderLogin(path: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const loginResponse = (returnTo?: string) =>
  json(200, {
    tenant_id: 't-1',
    tenant_name: 'Acme',
    user_id: 'u-1',
    email: 'priya@acme.com',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...(returnTo ? { return_to: returnTo } : {}),
  });

async function signIn() {
  await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
  await userEvent.type(screen.getByLabelText('Password'), 'correct-horse');
  const form = screen.getByLabelText('Password').closest('form')!;
  await userEvent.click(within(form).getByRole('button', { name: 'Sign in' }));
}

describe('sign-in with returnTo', () => {
  const consentPath = '/connect/consent?request=req-1';

  it('sends return_to and returns to the consent screen afterwards', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/login': () => loginResponse(consentPath),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
    });
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    expect(screen.getByText(/finish connecting your app/)).toBeInTheDocument();
    await signIn();

    expect(await screen.findByTestId('landed')).toHaveTextContent(consentPath);
    expect(calls.find((call) => call.path === '/v1/portal/login')?.body).toMatchObject({ return_to: consentPath });
  });

  it.each(['//evil.example', 'https://evil.example/', '/\\evil.example'])(
    'ignores an unsafe returnTo (%s): not sent, not followed',
    async (unsafe) => {
      const { calls } = stubFetch({
        'POST /v1/portal/login': () => loginResponse(),
        'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
      });
      renderLogin(`/dashboard?returnTo=${encodeURIComponent(unsafe)}`);

      await signIn();

      expect(await screen.findByTestId('landed')).toHaveTextContent('/home');
      const body = calls.find((call) => call.path === '/v1/portal/login')?.body as Record<string, unknown>;
      expect(body.return_to).toBeUndefined();
    },
  );

  it('an already signed-in user goes straight to the safe returnTo', async () => {
    document.cookie = 'gp_csrf=csrf-token-1; path=/';
    stubFetch({ 'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }) });
    renderLogin(`/dashboard?returnTo=${encodeURIComponent(consentPath)}`);

    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(consentPath));
  });
});
