// The link emailed at sign-up, /verify-email#token=...: with the account's password it confirms the
// address once, signs in and goes where sign-up was headed. Negative cases: a wrong password keeps the
// form (the link still works); a used or expired link, or the page without one, offers to send a new
// link instead; an unsafe return_to from the gateway is not followed.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../context/AuthContext';
import { apiError, json, stubFetch } from '../test/fetchStub';
import VerifyEmailPage from './VerifyEmailPage';

const TOKEN = `gpet_${'a'.repeat(43)}`;

async function confirmWith(password: string) {
  await userEvent.type(screen.getByLabelText('Password'), password);
  await userEvent.click(screen.getByRole('button', { name: 'Confirm and sign in' }));
}

const Probe = () => {
  const location = useLocation();
  return <p data-testid="landed">{`${location.pathname}${location.search}`}</p>;
};

function renderPage(hash: string) {
  window.history.replaceState(null, '', `/verify-email${hash}`);
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/verify-email']}>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="*" element={<Probe />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const verified = (returnTo?: string) =>
  json(200, {
    tenant_id: 't-1',
    tenant_name: 'Acme',
    user_id: 'u-1',
    email: 'priya@acme.com',
    role: 'ADMIN',
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
    ...(returnTo ? { return_to: returnTo } : {}),
  });

describe('verify email page', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('with the password, confirms the address, drops the token from the address bar, and goes where sign-up was headed', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/verify-email': () => verified('/connect/consent?request=req-1'),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
    });
    renderPage(`#token=${TOKEN}`);
    expect(window.location.hash).toBe('');
    // Nothing is sent until the password is entered.
    expect(calls).toHaveLength(0);

    await confirmWith('correct-horse');

    expect(await screen.findByTestId('landed')).toHaveTextContent('/connect/consent?request=req-1');
    const posts = calls.filter((call) => call.path === '/v1/portal/verify-email');
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ token: TOKEN, password: 'correct-horse' });
  });

  it('keeps the form after a wrong password, since the link still works', async () => {
    stubFetch({
      'POST /v1/portal/verify-email': () =>
        apiError(401, 'invalid_credentials', 'This is not the password this account was created with.'),
    });
    renderPage(`#token=${TOKEN}`);

    await confirmWith('not-the-password');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This is not the password this account was created with.',
    );
    expect(screen.getByRole('button', { name: 'Confirm and sign in' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Choose a new password' })).toHaveAttribute('href', '/reset-password');
    expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
  });

  it('does not follow an unsafe return_to', async () => {
    stubFetch({
      'POST /v1/portal/verify-email': () => verified('//evil.example'),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Acme' } }),
    });
    renderPage(`#token=${TOKEN}`);
    await confirmWith('correct-horse');

    expect(await screen.findByTestId('landed')).toHaveTextContent(/^\/dashboard$/);
  });

  it('offers a new link when this one was used or expired', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/verify-email': () =>
        apiError(400, 'email_link_invalid', 'This link has expired or was already used. Ask for a new one.'),
      'POST /v1/portal/verify-email/resend': () => json(202, { status: 'verification_sent', email: 'priya@acme.com' }),
    });
    renderPage(`#token=${TOKEN}`);
    await confirmWith('correct-horse');

    expect(await screen.findByText(/This link has expired or was already used/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send a new link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'If priya@acme.com has an account that is not confirmed yet, a new link is on its way.',
    );
    expect(calls.find((call) => call.path === '/v1/portal/verify-email/resend')!.body).toEqual({
      email: 'priya@acme.com',
    });
    expect(screen.queryByTestId('landed')).not.toBeInTheDocument();
  });

  it('without a token, asks for the link from the email and calls nothing', async () => {
    const { calls } = stubFetch({});
    renderPage('');

    expect(screen.getByText(/This page needs the link from the email we sent you/)).toBeInTheDocument();
    await waitFor(() => expect(calls).toHaveLength(0));
  });
});
