// The approvals inbox against a stubbed gateway: pending and decided lists with the gateway's summary,
// countdown and external-recipient badge; Approve sends POST /tool-calls/:callId/approve with the CSRF
// header and moves the request to Decided at once; polling picks up new requests; the badge count is
// passed to the shell from the gateway's pending_count (not the page length). Negative cases: a 409 puts the request back and says "Someone already decided
// this"; a VIEWER sees disabled buttons and nothing is sent; a poll that started before an answer and
// returns after the reload that followed it does not bring the answered request back.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { DENIED, DRAFT, FORWARD, decidedResponse, pendingResponse } from '../../../test/approvalsFixture';
import { ToastProvider } from '../../../ui';
import { PendingApprovalsContext } from '../../shell/pendingApprovals';
import ApprovalsPage from './ApprovalsPage';

const setCount = vi.fn();

const renderPage = () =>
  render(
    <MemoryRouter>
      <PendingApprovalsContext.Provider value={{ count: null, setCount, refresh: () => undefined }}>
        <ToastProvider>
          <ApprovalsPage />
        </ToastProvider>
      </PendingApprovalsContext.Provider>
    </MemoryRouter>,
  );

const waitingList = () => screen.findByRole('list', { name: 'Waiting for you' });
const decidedList = () => screen.getByRole('list', { name: 'Decided' });

const listRoutes = (pending = pendingResponse(), decided = decidedResponse()) => ({
  'GET /v1/dashboard/approvals': (call: { url: string }) =>
    json(200, new URL(call.url).searchParams.get('status') === 'decided' ? decided : pending),
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  setCount.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ApprovalsPage', () => {
  it('lists waiting requests newest first with countdown and warning, and the decided ones', async () => {
    stubFetch(listRoutes());
    renderPage();

    const waiting = await waitingList();
    const items = within(waiting).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(FORWARD.summary);
    expect(items[1]).toHaveTextContent(DRAFT.summary);
    expect(within(items[0]).getByText('External recipient')).toBeInTheDocument();
    expect(within(items[0]).getByText(/^Expires in 1[23]:\d\d$/)).toBeInTheDocument();
    expect(within(items[0]).getByText(/Inbox agent for priya@acme\.com · asked 2 min ago/)).toBeInTheDocument();
    expect(within(items[1]).queryByText('External recipient')).toBeNull();
    expect(within(items[0]).getByRole('link', { name: FORWARD.summary })).toHaveAttribute(
      'href',
      '/approvals/appr-forward',
    );

    const decided = within(decidedList()).getAllByRole('listitem');
    expect(decided).toHaveLength(1);
    expect(decided[0]).toHaveTextContent(DENIED.summary);
    expect(decided[0]).toHaveTextContent(/Denied by sam@acme\.com in Slack/);
    expect(setCount).toHaveBeenLastCalledWith(2);
  });

  it('shows an empty state when nothing is waiting', async () => {
    stubFetch(listRoutes(pendingResponse([]), decidedResponse([])));
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Nothing is waiting for you' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review your rules' })).toHaveAttribute('href', '/permissions');
  });

  it('approves: one POST to the call with the CSRF header, and the request moves to Decided at once', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { calls } = stubFetch({
      ...listRoutes(),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    renderPage();

    const waiting = await waitingList();
    await userEvent.click(within(waiting).getByRole('button', { name: `Approve: ${FORWARD.summary}` }));

    // Before the gateway answers, the request already shows as approved.
    expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(1);
    expect(within(decidedList()).getAllByRole('listitem')[0]).toHaveTextContent('Approved');
    expect(setCount).toHaveBeenLastCalledWith(1);

    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe('/v1/dashboard/tool-calls/call-forward/approve');
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');

    await act(async () => answer(json(200, { success: true })));
    expect(await screen.findByText(/It runs when Inbox agent picks up your answer/)).toBeInTheDocument();
  });

  it('puts the request back and says so when someone already decided it (409)', async () => {
    stubFetch({
      ...listRoutes(),
      'POST /v1/dashboard/tool-calls/call-forward/deny': () =>
        apiError(409, 'already_decided', 'This request has already been decided.'),
    });
    renderPage();

    const waiting = await waitingList();
    await userEvent.click(within(waiting).getByRole('button', { name: `Deny: ${FORWARD.summary}` }));

    expect(await screen.findByText('Someone already decided this')).toBeInTheDocument();
    const items = within(await waitingList()).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(FORWARD.summary);
    expect(within(decidedList()).getAllByRole('listitem')).toHaveLength(1);
    expect(setCount).toHaveBeenLastCalledWith(2);
  });

  it('gives a VIEWER disabled buttons and sends nothing', async () => {
    const { calls } = stubFetch(listRoutes(pendingResponse(undefined, false), decidedResponse(undefined, false)));
    renderPage();

    const waiting = await waitingList();
    expect(screen.getByText('Only reviewers and admins can approve or deny requests.')).toBeInTheDocument();
    const buttons = within(waiting).getAllByRole('button', { name: /^(Approve|Deny):/ });
    expect(buttons).toHaveLength(4);
    for (const button of buttons) expect(button).toBeDisabled();

    await userEvent.click(buttons[0]);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('counts every waiting request from pending_count, not just the page it shows', async () => {
    stubFetch({
      ...listRoutes({ ...pendingResponse(), pending_count: 60 }),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => json(200, { success: true }),
    });
    renderPage();

    const waiting = await waitingList();
    expect(screen.getByText('Showing the newest 2 of 60. Older ones appear as you answer these.')).toBeInTheDocument();
    expect(setCount).toHaveBeenLastCalledWith(60);

    await userEvent.click(within(waiting).getByRole('button', { name: `Approve: ${FORWARD.summary}` }));
    expect(setCount).toHaveBeenCalledWith(59);
  });

  it('drops a poll response that is older than the reload after an answer', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let releaseSlowPoll: () => void = () => undefined;
    let pendingCalls = 0;
    stubFetch({
      'GET /v1/dashboard/approvals': async (call) => {
        if (new URL(call.url).searchParams.get('status') === 'decided') return json(200, decidedResponse());
        pendingCalls += 1;
        // Call 2 is the poll: it answers last, with the list from before the answer.
        if (pendingCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseSlowPoll = resolve;
          });
          return json(200, pendingResponse());
        }
        return json(200, pendingCalls === 1 ? pendingResponse() : pendingResponse([DRAFT]));
      },
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => json(200, { success: true }),
    });
    renderPage();
    const waiting = await waitingList();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(pendingCalls).toBe(2);
    await userEvent.click(within(waiting).getByRole('button', { name: `Approve: ${FORWARD.summary}` }));
    // The reload after the answer shows the gateway's list without it...
    await waitFor(() => expect(pendingCalls).toBe(3));
    await waitFor(async () => expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(1));

    // ...and the slow poll, still listing it as waiting, changes nothing.
    await act(async () => releaseSlowPoll());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const items = within(await waitingList()).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(DRAFT.summary);
  });

  it('reloads every 5 seconds and shows new requests', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { routes } = stubFetch(listRoutes(pendingResponse([DRAFT])));
    renderPage();

    expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(1);
    Object.assign(routes, listRoutes(pendingResponse([FORWARD, DRAFT])));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    await waitFor(async () => expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(2));
    expect(setCount).toHaveBeenLastCalledWith(2);
  });

  describe('refresh state (audit #15)', () => {
    it('says when the list was last refreshed', async () => {
      stubFetch(listRoutes());
      renderPage();

      await waitingList();
      expect(screen.getByText(/^Updated just now/)).toBeInTheDocument();
    });

    it('keeps the list, says a refresh failed, and since when it is unchanged', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { routes } = stubFetch(listRoutes());
      renderPage();
      await waitingList();

      Object.assign(routes, { 'GET /v1/dashboard/approvals': () => apiError(500, 'internal', 'Gateway unavailable') });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("Couldn't refresh approvals: Gateway unavailable.");
      expect(alert).toHaveTextContent(/Showing what was loaded at/);
      expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(2);

      Object.assign(routes, listRoutes());
      await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    });

    it('tells an approved request that has run apart from one still waiting for the agent', async () => {
      const decided = (id: string, outcome: string, summary: string) => ({
        ...DENIED,
        id,
        tool_call_id: `call-${id}`,
        status: 'approved' as const,
        summary,
        outcome,
      });
      stubFetch(
        listRoutes(
          pendingResponse([]),
          decidedResponse([
            decided('a1', 'approved', 'Forward one'),
            decided('a2', 'succeeded', 'Forward two'),
            decided('a3', 'failed', 'Forward three'),
          ]),
        ),
      );
      renderPage();

      const rows = await screen.findAllByRole('listitem');
      const row = (summary: string) => rows.find((item) => item.textContent?.includes(summary))!;
      expect(row('Forward one')).toHaveTextContent('Waiting for the agent to pick it up');
      expect(row('Forward two')).toHaveTextContent('Ran once');
      expect(row('Forward three')).toHaveTextContent('Failed when run');
    });
  });
});
