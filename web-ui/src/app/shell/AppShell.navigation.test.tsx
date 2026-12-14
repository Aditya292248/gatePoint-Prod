// The shell's navigation and request search against a stubbed gateway: the sidebar lists the pages in
// order and marks the selected one (Connect an agent is its own entry); the header names the location;
// Ctrl+K opens request search and Escape closes it; a result opens the matching request (its approval
// when a person was asked, else its record in Activity). Negative cases: a search with no match says
// so and offers nothing to open; the small-screen menu closes on Escape and gives focus back to the
// menu button; a session the gateway no longer accepts offers to sign in again.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import { DRAFT, pendingResponse } from '../../test/approvalsFixture';
import { auditEntry } from '../../test/auditFixture';
import { apiError, json, stubFetch } from '../../test/fetchStub';
import AppShell from './AppShell';

const Where = () => {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
};

function renderShell(path = '/overview') {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="*" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const agent = { id: 'agent-1', name: 'Inbox agent' };
const ALLOWED_CALL = 'call-read';

/** Newest first: an allowed read that ran. */
const AUDIT = [
  auditEntry(3, 'call.executed', 'Gmail read ran in 40 ms', 'allow', { toolCallId: ALLOWED_CALL, agent }),
  auditEntry(2, 'policy.decided', 'Gmail read is set to Allow for all agents', 'allow', {
    toolCallId: ALLOWED_CALL,
    agent,
  }),
  auditEntry(1, 'call.requested', 'Inbox agent asked to read an email about invoices', 'neutral', {
    toolCallId: ALLOWED_CALL,
    agent,
  }),
];

const routes = () => ({
  'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-1', name: 'Globex' }, role: 'ADMIN' }),
  'GET /v1/dashboard/approvals': () => json(200, pendingResponse([DRAFT])),
  'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT, nextCursor: null }),
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  window.localStorage.setItem('gatepoint.portalEmail', 'jo.park@globex.test');
  window.localStorage.setItem('gatepoint.portalUserName', 'Jo Park');
});

describe('AppShell navigation', () => {
  it('lists the pages in order and marks the selected one; Connect an agent has its own entry', async () => {
    stubFetch(routes());
    renderShell('/connect');

    const pages = await screen.findByRole('navigation', { name: 'Workspace pages' });
    expect(
      within(pages)
        .getAllByRole('link')
        .map((link) => link.textContent?.replace(/\d+$/, '')),
    ).toEqual([
      'Overview',
      'Agents',
      'Connect an agent',
      'Tools',
      'Permissions',
      'My permissions',
      'Approvals',
      'Activity',
    ]);
    const current = within(pages).getByRole('link', { current: 'page' });
    expect(current).toHaveTextContent('Connect an agent');
    expect(current).toHaveAttribute('href', '/connect');
    // Agents is not also selected.
    expect(within(pages).getByRole('link', { name: 'Agents' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('navigation', { name: 'Workspace settings' })).toHaveTextContent('PeopleSettings');
    expect(screen.getByRole('navigation', { name: 'Location' })).toHaveTextContent('Globex/Connect an agent');
  });

  it('opens request search with Ctrl+K, closes it with Escape, and a result opens the request', async () => {
    stubFetch(routes());
    renderShell();
    await screen.findByRole('navigation', { name: 'Workspace pages' });

    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search requests' });
    const box = within(dialog).getByRole('combobox');
    await waitFor(() => expect(box).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.keyboard('{Control>}k{/Control}');
    const again = await screen.findByRole('dialog', { name: 'Search requests' });
    await within(again).findByRole('listbox');
    await userEvent.type(within(again).getByRole('combobox'), 'invoices');
    const options = within(again).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('Inbox agent asked to read an email about invoices');
    expect(options[0]).toHaveTextContent('Completed');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(`/activity?request=${ALLOWED_CALL}`));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('opens a request waiting for approval in Approvals', async () => {
    stubFetch(routes());
    renderShell();
    await screen.findByRole('navigation', { name: 'Workspace pages' });

    await userEvent.click(screen.getByRole('button', { name: 'Search requests' }));
    const dialog = await screen.findByRole('dialog', { name: 'Search requests' });
    await within(dialog).findByRole('listbox');
    await userEvent.type(within(dialog).getByRole('combobox'), 'payment run');
    await userEvent.click(within(dialog).getByRole('option', { name: new RegExp(DRAFT.summary) }));

    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(`/approvals/${DRAFT.id}`));
  });

  it('says when nothing matches, and offers nothing to open', async () => {
    stubFetch(routes());
    renderShell();
    await screen.findByRole('navigation', { name: 'Workspace pages' });

    await userEvent.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search requests' });
    await within(dialog).findByRole('listbox');
    await userEvent.type(within(dialog).getByRole('combobox'), 'no such thing');

    expect(
      within(dialog).getByText('No matching requests. Try an agent name or a shorter search.'),
    ).toBeInTheDocument();
    expect(within(dialog).queryByRole('option')).not.toBeInTheDocument();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByTestId('where')).toHaveTextContent('/overview');
  });

  it('closes the small-screen menu on Escape and gives focus back to the menu button', async () => {
    stubFetch(routes());
    renderShell();
    const menu = await screen.findByRole('button', { name: 'Open menu' });

    await userEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() =>
      expect(
        within(screen.getByRole('complementary', { name: 'Main' })).getByRole('link', { current: 'page' }),
      ).toHaveFocus(),
    );
    await userEvent.keyboard('{Escape}');

    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(menu).toHaveFocus();
  });

  it('offers to sign in again when the session is no longer accepted', async () => {
    stubFetch({
      ...routes(),
      'GET /v1/dashboard/tenant': () => apiError(401, 'unauthorized', 'Session expired'),
    });
    renderShell();

    expect(await screen.findByRole('alert')).toHaveTextContent('Your session has expired. Sign in again.');
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute('href', '/dashboard');
  });
});
