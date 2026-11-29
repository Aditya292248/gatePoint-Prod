// The single-approval page (/approvals/:approvalId) against a stubbed gateway: the summary first, the
// warning and the reason, raw args behind Details, and Deny sending POST /tool-calls/:callId/deny.
// Negative cases: a 409 takes the answer back and shows the toast; a VIEWER's buttons are disabled; an
// approval from another workspace (404) shows a not-found message.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { FORWARD, detailResponse } from '../../../test/approvalsFixture';
import { ToastProvider } from '../../../ui';
import ApprovalPage from './ApprovalPage';

const renderPage = (id = FORWARD.id, search = '') =>
  render(
    <MemoryRouter initialEntries={[`/approvals/${id}${search}`]}>
      <ToastProvider>
        <Routes>
          <Route path="/approvals/:approvalId" element={<ApprovalPage />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );

const DETAIL = `GET /v1/dashboard/approvals/${FORWARD.id}`;

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('ApprovalPage', () => {
  it('puts the summary first, with the warning, the reason and the raw request behind Details', async () => {
    stubFetch({ [DETAIL]: () => json(200, detailResponse()) });
    renderPage();

    expect(await screen.findByRole('heading', { level: 1, name: FORWARD.summary })).toBeInTheDocument();
    expect(screen.getByText('External recipient')).toBeInTheDocument();
    expect(screen.getByText('Ask me before sending outside acme.com')).toBeInTheDocument();
    expect(screen.getByText(/^Expires in 1[23]:\d\d$/)).toBeInTheDocument();

    const details = screen.getByText('Details').closest('details')!;
    expect(details).not.toHaveAttribute('open');
    await userEvent.click(screen.getByText('Details'));
    expect(details).toHaveAttribute('open');
    expect(within(details).getByText(/"billing@evil-payments.com"/)).toBeInTheDocument();
  });

  it('denies with one POST to the call and shows the outcome', async () => {
    const { calls } = stubFetch({
      [DETAIL]: () => json(200, detailResponse()),
      'POST /v1/dashboard/tool-calls/call-forward/deny': () => json(200, { success: true }),
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(await screen.findByText('Denied. The agent was told no, and nothing was sent.')).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual(['/v1/dashboard/tool-calls/call-forward/deny']);
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('takes the answer back and says someone already decided it on a 409', async () => {
    stubFetch({
      [DETAIL]: () => json(200, detailResponse()),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => apiError(409, 'already_decided'),
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('Someone already decided this')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.queryByText('Approved. The agent’s request runs now.')).toBeNull();
  });

  it('links back to the demo guide when opened from it, and to the inbox otherwise', async () => {
    stubFetch({ [DETAIL]: () => json(200, detailResponse()) });
    const fromDemo = renderPage(FORWARD.id, '?from=demo');
    expect(await screen.findByRole('link', { name: 'Back to the demo guide' })).toHaveAttribute('href', '/demo/setup');
    fromDemo.unmount();
    renderPage();
    expect(await screen.findByRole('link', { name: 'All approvals' })).toHaveAttribute('href', '/approvals');
  });

  it('disables both buttons for a VIEWER', async () => {
    const { calls } = stubFetch({ [DETAIL]: () => json(200, detailResponse(FORWARD, false)) });
    renderPage();

    expect(await screen.findByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(screen.getByText('Only reviewers and admins can approve or deny requests.')).toBeInTheDocument();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('says the request does not exist when the gateway answers 404', async () => {
    stubFetch({});
    renderPage('appr-elsewhere');

    expect(
      await screen.findByText('This request does not exist, or it belongs to another workspace.'),
    ).toBeInTheDocument();
  });
});
