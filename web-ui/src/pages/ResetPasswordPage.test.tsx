// /reset-password: asking for a link answers the same whatever the address, and the emailed link
// (#token=...) sets a new password, then sends the person to sign in. Negative case: a used or
// expired link shows the gateway's refusal and offers a new link.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch } from '../test/fetchStub';
import ResetPasswordPage from './ResetPasswordPage';

const TOKEN = `gpet_${'b'.repeat(43)}`;

function renderPage(hash: string) {
  window.history.replaceState(null, '', `/reset-password${hash}`);
  return render(
    <MemoryRouter>
      <ResetPasswordPage />
    </MemoryRouter>,
  );
}

describe('reset password page', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('asks for a link, and says one was sent only if the address has an account', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/password-reset': () => json(202, { status: 'reset_sent', email: 'priya@acme.com' }),
    });
    renderPage('');

    expect(screen.getByRole('heading', { name: 'Reset your password' })).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Email'), 'priya@acme.com');
    await userEvent.click(screen.getByRole('button', { name: 'Send the link' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'If priya@acme.com has a Gatepoint account, we sent it a link to choose a new password.',
    );
    expect(calls[0].body).toEqual({ email: 'priya@acme.com' });
  });

  it('with the emailed link, sets the new password and sends the person to sign in', async () => {
    const { calls } = stubFetch({
      'POST /v1/portal/password-reset/confirm': () => new Response(null, { status: 204 }),
    });
    renderPage(`#token=${TOKEN}`);

    expect(screen.getByRole('heading', { name: 'Choose a new password' })).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    await userEvent.type(screen.getByLabelText('New password'), 'a-new-long-password');
    await userEvent.click(screen.getByRole('button', { name: 'Set the new password' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Your password was changed');
    expect(screen.getAllByRole('link', { name: 'Sign in' })[0]).toHaveAttribute('href', '/dashboard');
    expect(calls[0].body).toEqual({ token: TOKEN, password: 'a-new-long-password' });
  });

  it('shows the refusal for a used or expired link and offers a new one', async () => {
    stubFetch({
      'POST /v1/portal/password-reset/confirm': () =>
        apiError(400, 'email_link_invalid', 'This link has expired or was already used. Ask for a new one.'),
    });
    renderPage(`#token=${TOKEN}`);

    await userEvent.type(screen.getByLabelText('New password'), 'a-new-long-password');
    await userEvent.click(screen.getByRole('button', { name: 'Set the new password' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('This link has expired or was already used.');
    expect(screen.getByRole('link', { name: 'Ask for a new link' })).toHaveAttribute('href', '/reset-password');
  });
});
