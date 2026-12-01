// The selected request in the Approvals workbench (/approvals/:approvalId) against a stubbed gateway:
// the summary first, the tool account, the recipient (flagged when outside the organization), the
// rule that held it, the consequence of approving, raw args behind Request details, and Deny sending
// POST /tool-calls/:callId/deny.
// Negative cases: a 409 takes the answer back and shows the toast; a VIEWER's buttons are disabled; an
// approval from another workspace (404) shows a not-found message. Moving to another approval never
// shows (or lets you answer) the previous one, a slow answer for the previous one is dropped, and a
// failed refresh says the page may be out of date (audit #4). Approving is not running: after an
// approval the page says the call waits for the agent, then shows it running and how it ended, never a
// success it does not know about (audit #15).
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { DRAFT, FORWARD, detailResponse } from '../../../test/approvalsFixture';
import { ToastProvider } from '../../../ui';
import ApprovalDetail from './ApprovalDetail';

/** The detail for the approval the address names, keyed by it as the workbench does. */
const ApprovalPage = () => {
  const { approvalId = '' } = useParams();
  return <ApprovalDetail key={approvalId} approvalId={approvalId} />;
};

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
const DRAFT_DETAIL = `GET /v1/dashboard/approvals/${DRAFT.id}`;

/** The approval page with a link to the next approval, as the inbox or Home offer one. */
const renderWithNext = () =>
  render(
    <MemoryRouter initialEntries={[`/approvals/${FORWARD.id}`]}>
      <ToastProvider>
        <Routes>
          <Route
            path="/approvals/:approvalId"
            element={
              <>
                <ApprovalPage />
                <Link to={`/approvals/${DRAFT.id}`}>Next request</Link>
              </>
            }
          />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );

/** A response the test answers when it chooses. */
function deferred() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('ApprovalDetail', () => {
  it('shows the agent, tool account, recipient, rule, expiry and consequence, with the raw request behind Request details', async () => {
    stubFetch({ [DETAIL]: () => json(200, detailResponse()) });
    renderPage();

    expect(await screen.findByRole('heading', { level: 2, name: FORWARD.summary })).toBeInTheDocument();
    expect(screen.getByText('Awaiting approval')).toBeInTheDocument();
    expect(screen.getByText(FORWARD.agent.name)).toBeInTheDocument();
    expect(screen.getByText('Tool account').nextElementSibling).toHaveTextContent('priya@acme.com');
    expect(screen.getByText('Recipient outside your organization').nextElementSibling).toHaveTextContent(
      'billing@evil-payments.com',
    );
    expect(screen.getByText('Ask me before sending outside acme.com')).toBeInTheDocument();
    expect(screen.getByText(/^Expires in 1[23]:\d\d$/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /Approving lets Gatepoint forward an email to billing@evil-payments.com once, when Inbox agent picks up your answer/,
      ),
    ).toBeInTheDocument();

    const details = screen.getByText('Request details').closest('details')!;
    expect(details).not.toHaveAttribute('open');
    await userEvent.click(screen.getByText('Request details'));
    expect(details).toHaveAttribute('open');
    expect(within(details).getByText(/"billing@evil-payments.com"/)).toBeInTheDocument();
  });

  it('denies with one POST to the call and shows the outcome', async () => {
    const { calls } = stubFetch({
      [DETAIL]: () => json(200, detailResponse()),
      'POST /v1/dashboard/tool-calls/call-forward/deny': () => json(200, { success: true }),
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: /^Deny/ }));

    expect(await screen.findByText('Denied. The agent was told no, and nothing was sent.')).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual(['/v1/dashboard/tool-calls/call-forward/deny']);
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(screen.queryByRole('button', { name: /^Approve once/ })).toBeNull();
  });

  it('takes the answer back and says someone already decided it on a 409', async () => {
    stubFetch({
      [DETAIL]: () => json(200, detailResponse()),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => apiError(409, 'already_decided'),
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: /^Approve once/ }));

    expect(await screen.findByText('Someone already decided this')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Approve once/ })).toBeEnabled();
    expect(screen.queryByText(/^Approved/)).toBeNull();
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

    expect(await screen.findByRole('button', { name: /^Approve once/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Deny/ })).toBeDisabled();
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

  describe('switching between approvals', () => {
    it('shows nothing of the previous request, and no buttons, while the next one loads', async () => {
      const next = deferred();
      stubFetch({ [DETAIL]: () => json(200, detailResponse()), [DRAFT_DETAIL]: () => next.promise });
      renderWithNext();

      expect(await screen.findByRole('heading', { level: 2, name: FORWARD.summary })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('link', { name: 'Next request' }));

      expect(screen.queryByText(FORWARD.summary)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Approve once/ })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Loading request')).toBeInTheDocument();

      await act(async () => next.resolve(json(200, detailResponse(DRAFT))));
      expect(await screen.findByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();
    });

    it('drops a slow answer for the request you left', async () => {
      const first = deferred();
      stubFetch({ [DETAIL]: () => first.promise, [DRAFT_DETAIL]: () => json(200, detailResponse(DRAFT)) });
      renderWithNext();

      await userEvent.click(screen.getByRole('link', { name: 'Next request' }));
      expect(await screen.findByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();

      await act(async () => first.resolve(json(200, detailResponse())));
      expect(screen.getByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();
      expect(screen.queryByText(FORWARD.summary)).not.toBeInTheDocument();
    });

    it('says the page may be out of date when a refresh fails', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let fail = false;
      stubFetch({
        [DETAIL]: () => (fail ? apiError(500, 'internal', 'Gateway unavailable') : json(200, detailResponse())),
      });
      renderPage();

      expect(await screen.findByRole('heading', { level: 2, name: FORWARD.summary })).toBeInTheDocument();
      fail = true;
      await act(async () => {
        vi.advanceTimersByTime(5_000);
      });

      expect(await screen.findByText(/Couldn't refresh this request/)).toBeInTheDocument();
      expect(screen.getByText(/may be out of date/)).toBeInTheDocument();
    });
  });

  it('answers nothing when the gateway sends a different request than the address names', async () => {
    stubFetch({ [DETAIL]: () => json(200, detailResponse(DRAFT)) });
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('does not match the address');
    expect(screen.queryByRole('button', { name: /^Approve once/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Deny/ })).not.toBeInTheDocument();
  });

  describe('after approving: approval is not execution', () => {
    const approvedAs = (outcome: string) =>
      detailResponse({
        ...FORWARD,
        status: 'approved',
        decided_at: new Date().toISOString(),
        decided_by: { user_id: 'user-1', email: 'priya@acme.com' },
        decided_via: 'dashboard',
        outcome,
      });

    it('says it waits for the agent, then that it is running, then how it ended', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      let answer = detailResponse();
      stubFetch({
        [DETAIL]: () => json(200, answer),
        'POST /v1/dashboard/tool-calls/call-forward/approve': () => {
          answer = approvedAs('approved');
          return json(200, { success: true });
        },
      });
      renderPage();

      await userEvent.click(await screen.findByRole('button', { name: /^Approve once/ }));
      await screen.findByText(/It runs when the agent picks up your answer/);
      expect(screen.queryByText(/runs now/)).toBeNull();
      expect(screen.queryByText(/Ran once/)).toBeNull();

      answer = approvedAs('executing');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(await screen.findByText(/Gatepoint is running it now/)).toBeInTheDocument();
      expect(screen.queryByText(/It runs when the agent picks up your answer/)).toBeNull();

      answer = approvedAs('succeeded');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(await screen.findByText(/Gatepoint ran it once, and it finished/)).toBeInTheDocument();
    });

    it('says so when the approved call failed, and claims no success', async () => {
      stubFetch({ [DETAIL]: () => json(200, approvedAs('failed')) });
      renderPage();

      expect(await screen.findByText(/failed when Gatepoint ran it/)).toBeInTheDocument();
      expect(screen.queryByText(/finished/)).toBeNull();
    });

    it('says the result is unknown when the gateway stopped mid-run', async () => {
      stubFetch({ [DETAIL]: () => json(200, approvedAs('outcome_unknown')) });
      renderPage();

      expect(await screen.findByText(/may or may not have gone through/)).toBeInTheDocument();
    });
  });
});
