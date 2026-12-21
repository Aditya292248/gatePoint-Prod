// The People page against a stubbed gateway: an admin invites someone, is told the invitation was
// emailed (or, when it was not, asked to send the link), gets the link once, and sees invitations. Negative case: a member who is not an admin gets no invite form, role picker or
// Remove button, and the page never asks for the invitations.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import MembersPage from './MembersPage';

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

const members = (canManage: boolean) => ({
  can_manage: canManage,
  you: 'user-admin',
  members: [
    { user_id: 'user-admin', email: 'ada@acme.com', name: 'Ada', role: 'ADMIN', joined_at: '2026-12-01T00:00:00Z' },
    { user_id: 'user-sam', email: 'sam@acme.com', name: null, role: 'VIEWER', joined_at: '2026-12-02T00:00:00Z' },
  ],
});

const invite = {
  id: 'inv-1',
  email: 'priya@acme.com',
  role: 'REVIEWER',
  status: 'pending',
  sent_at: '2026-12-09T00:00:00Z',
  expires_at: '2026-12-16T00:00:00Z',
};

const LINK = 'https://gp.test/join#workspace_invite=gpwi_x&email=priya%40acme.com';

async function invitePriya() {
  const form = await screen.findByRole('form', { name: 'Invite someone' });
  await userEvent.type(within(form).getByLabelText('Email'), 'priya@acme.com');
  await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Role' }), 'REVIEWER');
  await userEvent.click(within(form).getByRole('button', { name: /Invite/ }));
}

const renderPage = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <MembersPage />
      </ToastProvider>
    </MemoryRouter>,
  );

describe('People page', () => {
  it('lets an admin invite someone, says it was emailed, and shows the link once', async () => {
    let invites: unknown[] = [];
    const { calls } = stubFetch({
      'GET /v1/dashboard/members': () => json(200, members(true)),
      'GET /v1/dashboard/invites': () => json(200, { invites }),
      'POST /v1/dashboard/invites': () => {
        invites = [invite];
        return json(201, { invite, link: LINK, email_sent: true });
      },
    });
    renderPage();
    await invitePriya();

    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ email: 'priya@acme.com', role: 'REVIEWER' });
    expect(await screen.findByText('Invitation emailed to priya@acme.com.')).toBeInTheDocument();
    expect(screen.getByText(LINK)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Invitations' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resend' })).toBeInTheDocument();
  });

  it('asks the admin to send the link when the invitation was not emailed', async () => {
    stubFetch({
      'GET /v1/dashboard/members': () => json(200, members(true)),
      'GET /v1/dashboard/invites': () => json(200, { invites: [] }),
      'POST /v1/dashboard/invites': () => json(201, { invite, link: LINK, email_sent: false }),
    });
    renderPage();
    await invitePriya();

    expect(
      await screen.findByText(/The invitation was not emailed. Send this link to priya@acme.com/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Invitation emailed/)).not.toBeInTheDocument();
    expect(screen.getByText(LINK)).toBeInTheDocument();
  });

  it('shows a member the list only: no invite form, role picker or Remove', async () => {
    const { calls } = stubFetch({ 'GET /v1/dashboard/members': () => json(200, members(false)) });
    renderPage();

    expect((await screen.findAllByText('sam@acme.com')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('form', { name: 'Invite someone' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === '/v1/dashboard/invites')).toBe(false);
  });
});
