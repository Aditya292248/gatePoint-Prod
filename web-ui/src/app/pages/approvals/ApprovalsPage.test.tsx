// The Approvals workbench against a stubbed gateway: Pending and History views with the gateway's
// summary, expiry and flags; the selected request (from the address) opens beside the list; the badge
// count comes from pending_count, not the page length; polling picks up new requests and a poll older
// than the last answer shown is dropped. Negative cases and regressions: the detail on screen is always
// the request the address names, so choosing another request while the first is still loading never
// shows the first one late, and the decision buttons act on the request shown (stale detail); a VIEWER
// sees disabled buttons and nothing is sent; with no room for both, nothing is selected for you.
// A run's waiting requests show as one card with Approve all / Deny all (one POST with the ids on the
// card); requests that are not one run stay apart, and a VIEWER's card buttons are disabled.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import {
  DENIED,
  DRAFT,
  FORWARD,
  decidedResponse,
  detailResponse,
  pendingResponse,
} from '../../../test/approvalsFixture';
import { ToastProvider } from '../../../ui';
import type { WireApproval } from '../../data/api';
import { PendingApprovalsContext } from '../../shell/pendingApprovals';
import ApprovalsPage from './ApprovalsPage';

const setCount = vi.fn();

const Where = () => {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
};

const renderPage = (path = '/approvals') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <PendingApprovalsContext.Provider value={{ count: null, setCount, refresh: () => undefined }}>
        <ToastProvider>
          <Routes>
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/approvals/:approvalId" element={<ApprovalsPage />} />
          </Routes>
          <Where />
        </ToastProvider>
      </PendingApprovalsContext.Provider>
    </MemoryRouter>,
  );

const waitingList = () => screen.findByRole('list', { name: 'Waiting for a decision' });
const location = () => screen.getByTestId('location').textContent;

const listRoutes = (pending = pendingResponse(), decided = decidedResponse()) => ({
  'GET /v1/dashboard/approvals': (call: { url: string }) =>
    json(200, new URL(call.url).searchParams.get('status') === 'decided' ? decided : pending),
});

const detailRoutes = {
  [`GET /v1/dashboard/approvals/${FORWARD.id}`]: () => json(200, detailResponse(FORWARD)),
  [`GET /v1/dashboard/approvals/${DRAFT.id}`]: () => json(200, detailResponse(DRAFT)),
};

/** A response the test answers when it chooses. */
function deferred() {
  let resolve: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Whether the md breakpoint (list and detail side by side) matches. */
const wide = (matches: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
  setCount.mockClear();
  wide(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ApprovalsPage', () => {
  it('lists waiting requests newest first with expiry and flags, and the decided ones under History', async () => {
    stubFetch(listRoutes());
    renderPage();

    const items = within(await waitingList()).getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('a span')?.textContent)).toEqual([FORWARD.summary, DRAFT.summary]);
    expect(items[0]).toHaveTextContent(/Expires in 1[23]:\d\d/);
    expect(items[0]).toHaveTextContent('External recipient');
    expect(screen.getByRole('tab', { name: /Pending/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Pending/ })).toHaveTextContent('2');

    await userEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(location()).toBe('/approvals?view=history');
    const decided = within(screen.getByRole('list', { name: 'Decided' })).getAllByRole('listitem');
    expect(decided).toHaveLength(1);
    expect(decided[0]).toHaveTextContent(DENIED.summary);
    expect(decided[0]).toHaveTextContent('Denied');
  });

  it('opens a decided request in History when the address names no view (a link from search or Overview)', async () => {
    stubFetch({
      ...listRoutes(),
      [`GET /v1/dashboard/approvals/${DENIED.id}`]: () => json(200, detailResponse(DENIED)),
    });
    renderPage(`/approvals/${DENIED.id}`);

    expect(await screen.findByRole('heading', { level: 2, name: DENIED.summary })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true'));
    expect(
      within(screen.getByRole('list', { name: 'Decided' })).getByRole('link', { current: 'page' }),
    ).toHaveTextContent(DENIED.summary);
  });

  it('shows an empty state when nothing is waiting', async () => {
    stubFetch(listRoutes(pendingResponse([])));
    renderPage();

    expect(await screen.findByText('Nothing is waiting')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review rules' })).toHaveAttribute('href', '/permissions');
  });

  it('opens the first request beside the list when both fit, and puts the choice in the address', async () => {
    wide(true);
    stubFetch({ ...listRoutes(), ...detailRoutes });
    renderPage();

    expect(await screen.findByRole('heading', { level: 2, name: FORWARD.summary })).toBeInTheDocument();
    expect(location()).toBe(`/approvals/${FORWARD.id}`);
    expect(within(await waitingList()).getByRole('link', { current: 'page' })).toHaveTextContent(FORWARD.summary);
  });

  it('selects nothing for you on a phone: the list first, then the request you open', async () => {
    stubFetch({ ...listRoutes(), ...detailRoutes });
    renderPage();

    await waitingList();
    expect(location()).toBe('/approvals');
    expect(screen.queryByRole('button', { name: /^Approve once/ })).not.toBeInTheDocument();

    await userEvent.click(within(await waitingList()).getByRole('link', { name: new RegExp(DRAFT.summary) }));
    expect(await screen.findByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All approvals' })).toHaveAttribute('href', '/approvals');
  });

  it('approves from the detail: one POST to that call with the CSRF header, then the lists reload', async () => {
    let decided = false;
    const { calls } = stubFetch({
      'GET /v1/dashboard/approvals': (call) =>
        json(
          200,
          new URL(call.url).searchParams.get('status') === 'decided'
            ? decidedResponse(decided ? [{ ...FORWARD, status: 'approved', outcome: 'approved' }, DENIED] : [DENIED])
            : pendingResponse(decided ? [DRAFT] : [FORWARD, DRAFT]),
        ),
      [`GET /v1/dashboard/approvals/${FORWARD.id}`]: () =>
        json(200, detailResponse(decided ? { ...FORWARD, status: 'approved', outcome: 'approved' } : FORWARD)),
      'POST /v1/dashboard/tool-calls/call-forward/approve': () => {
        decided = true;
        return json(200, { success: true });
      },
    });
    renderPage(`/approvals/${FORWARD.id}`);

    await userEvent.click(await screen.findByRole('button', { name: `Approve once: ${FORWARD.summary}` }));

    expect(await screen.findByText(/It runs when the agent picks up your answer/)).toBeInTheDocument();
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual(['/v1/dashboard/tool-calls/call-forward/approve']);
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');
    // The lists reload: one request still waits, and the answered one is selected in History.
    await waitFor(() => expect(screen.getByRole('tab', { name: /Pending/ })).toHaveTextContent('1'));
    expect(screen.getByRole('tab', { name: 'History' })).toHaveAttribute('aria-selected', 'true');
    expect(
      within(screen.getByRole('list', { name: 'Decided' })).getByRole('link', { current: 'page' }),
    ).toHaveTextContent(FORWARD.summary);
    expect(screen.getAllByText('Waiting for execution').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Review next request' })).toHaveAttribute('href', `/approvals/${DRAFT.id}`);
  });

  describe('regression: the detail on screen is the request a decision acts on', () => {
    it('never shows a slow answer for the request you left, and acts on the one you chose', async () => {
      const slowForward = deferred();
      const { calls } = stubFetch({
        ...listRoutes(),
        [`GET /v1/dashboard/approvals/${FORWARD.id}`]: () => slowForward.promise,
        [`GET /v1/dashboard/approvals/${DRAFT.id}`]: () => json(200, detailResponse(DRAFT)),
        'POST /v1/dashboard/tool-calls/call-draft/deny': () => json(200, { success: true }),
      });
      renderPage(`/approvals/${FORWARD.id}`);

      // The first request is still loading: no buttons yet.
      expect(await screen.findByLabelText('Loading request')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Approve once/ })).not.toBeInTheDocument();

      await userEvent.click(within(await waitingList()).getByRole('link', { name: new RegExp(DRAFT.summary) }));
      expect(await screen.findByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();

      // The first request's answer arrives late: it changes nothing on screen.
      await act(async () => slowForward.resolve(json(200, detailResponse(FORWARD))));
      expect(screen.getByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 2, name: FORWARD.summary })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: `Deny: ${FORWARD.summary}` })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: `Deny: ${DRAFT.summary}` }));
      await waitFor(() =>
        expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
          '/v1/dashboard/tool-calls/call-draft/deny',
        ]),
      );
    });

    it('keeps the chosen request when a poll reorders the list', async () => {
      wide(true);
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { routes } = stubFetch({ ...listRoutes(pendingResponse([DRAFT])), ...detailRoutes });
      renderPage(`/approvals/${DRAFT.id}`);
      expect(await screen.findByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();

      // A newer request arrives at the top of the list.
      Object.assign(routes, listRoutes(pendingResponse([FORWARD, DRAFT])));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await waitFor(async () => expect(within(await waitingList()).getAllByRole('listitem')).toHaveLength(2));

      expect(location()).toBe(`/approvals/${DRAFT.id}`);
      expect(screen.getByRole('heading', { level: 2, name: DRAFT.summary })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Approve once: ${DRAFT.summary}` })).toBeInTheDocument();
    });
  });

  it('gives a VIEWER disabled buttons, says who can decide, and sends nothing', async () => {
    const { calls } = stubFetch({
      ...listRoutes(pendingResponse([FORWARD, DRAFT], false)),
      [`GET /v1/dashboard/approvals/${FORWARD.id}`]: () => json(200, detailResponse(FORWARD, false)),
    });
    renderPage(`/approvals/${FORWARD.id}`);

    expect(await screen.findByRole('button', { name: `Approve once: ${FORWARD.summary}` })).toBeDisabled();
    expect(screen.getByRole('button', { name: `Deny: ${FORWARD.summary}` })).toBeDisabled();
    expect(screen.getAllByText('Only reviewers and admins can approve or deny requests.').length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('counts every waiting request from pending_count, not just the page it shows', async () => {
    stubFetch(listRoutes({ ...pendingResponse(), pending_count: 60 }));
    renderPage();

    await waitingList();
    expect(screen.getByText('Showing the newest 2 of 60. Older ones appear as you answer these.')).toBeInTheDocument();
    expect(setCount).toHaveBeenLastCalledWith(60);
    expect(screen.getByRole('tab', { name: /Pending/ })).toHaveTextContent('60');
  });

  it('drops a poll response that is older than a later reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let releaseSlowPoll: () => void = () => undefined;
    let pendingCalls = 0;
    stubFetch({
      'GET /v1/dashboard/approvals': async (call) => {
        if (new URL(call.url).searchParams.get('status') === 'decided') return json(200, decidedResponse());
        pendingCalls += 1;
        // Call 2 is a poll: it answers last, with the list from before.
        if (pendingCalls === 2) {
          await new Promise<void>((resolve) => {
            releaseSlowPoll = resolve;
          });
          return json(200, pendingResponse());
        }
        return json(200, pendingCalls === 1 ? pendingResponse() : pendingResponse([DRAFT]));
      },
    });
    renderPage();
    await waitingList();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(pendingCalls).toBe(2);
    // The next poll starts after the slow one and answers first, without FORWARD...
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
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

  describe('refresh state', () => {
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

    it('tells an approved request that has run apart from one still waiting for execution', async () => {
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
            decided('a4', 'executing', 'Forward four'),
            decided('a5', 'outcome_unknown', 'Forward five'),
          ]),
        ),
      );
      renderPage('/approvals?view=history');

      const rows = within(await screen.findByRole('list', { name: 'Decided' })).getAllByRole('listitem');
      const row = (summary: string) => rows.find((item) => item.textContent?.includes(summary))!;
      expect(row('Forward one')).toHaveTextContent('Waiting for execution');
      expect(row('Forward two')).toHaveTextContent('Completed');
      expect(row('Forward three')).toHaveTextContent('Failed');
      expect(row('Forward four')).toHaveTextContent('Executing');
      expect(row('Forward five')).toHaveTextContent('Outcome unknown');
    });
  });
});

describe("ApprovalsPage: a run's requests", () => {
  /** Waiting forwards of one run (an agent's script), newest first. */
  const runItem = (n: number, extra: Partial<WireApproval> = {}): WireApproval => ({
    ...FORWARD,
    id: `appr-run-${n}`,
    tool_call_id: `call-run-${n}`,
    summary: `Forward message "invoice-${n}" to billing@evil-payments.com · external recipient`,
    created_at: new Date(Date.now() - n * 1000).toISOString(),
    execution_id: 'script-1',
    ...extra,
  });
  const RUN = [runItem(1), runItem(2), runItem(3)];
  const runCard = async () =>
    within(await waitingList()).findByRole('listitem', { name: '3 requests to forward an email' });

  it('shows the waiting requests of one run as one card, with its requests inside it', async () => {
    stubFetch(listRoutes(pendingResponse([...RUN, DRAFT])));
    renderPage();

    const card = await runCard();
    expect(card).toHaveTextContent('Inbox agent · one run');
    expect(card).toHaveTextContent('External recipient');
    // The card and the draft are the list's two rows; the run's requests are folded inside the card.
    const list = await waitingList();
    expect(list.querySelectorAll(':scope > li')).toHaveLength(2);
    expect(within(list).queryByRole('link', { name: new RegExp(RUN[0].summary) })).not.toBeInTheDocument();

    await userEvent.click(within(card).getByRole('button', { name: 'Show 3 requests' }));
    const inside = within(card).getByRole('list', { name: 'Requests in this run' });
    expect(
      within(inside)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(RUN.map((item) => `/approvals/${item.id}`));
    expect(within(card).getByRole('button', { name: 'Hide requests' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('keeps requests apart that are not one run: another action, agent or run, no run, or a run of one', async () => {
    stubFetch(
      listRoutes(
        pendingResponse([
          runItem(1),
          runItem(2, { action: { id: 'gmail.create_draft', title: 'Create a draft', connector_id: 'gmail' } }),
          runItem(3, { agent: { id: 'agent-2', name: 'Other agent' } }),
          runItem(4, { execution_id: 'script-2' }),
          runItem(5, { execution_id: null }),
        ]),
      ),
    );
    renderPage();

    const list = await waitingList();
    expect(list.querySelectorAll(':scope > li')).toHaveLength(5);
    expect(within(list).queryByRole('button', { name: /^Approve all/ })).not.toBeInTheDocument();
  });

  it('approves all: one POST with the ids on the card, a toast, and the lists reload', async () => {
    let decided = false;
    const { calls } = stubFetch({
      'GET /v1/dashboard/approvals': (call) =>
        json(
          200,
          new URL(call.url).searchParams.get('status') === 'decided'
            ? decidedResponse()
            : pendingResponse(decided ? [DRAFT] : [...RUN, DRAFT]),
        ),
      'POST /v1/dashboard/approvals/run/approve': () => {
        decided = true;
        return json(200, {
          decision: 'approved',
          decided: 2,
          skipped: 1,
          results: [
            {
              approval_id: RUN[2].id,
              tool_call_id: RUN[2].tool_call_id,
              outcome: 'skipped',
              error: { code: 'already_decided', message: 'This request has already been decided.' },
            },
            { approval_id: RUN[1].id, tool_call_id: RUN[1].tool_call_id, outcome: 'approved' },
            { approval_id: RUN[0].id, tool_call_id: RUN[0].tool_call_id, outcome: 'approved' },
          ],
        });
      },
    });
    renderPage();

    await userEvent.click(
      within(await runCard()).getByRole('button', { name: 'Approve all 3: 3 requests to forward an email' }),
    );

    // The toast (Radix also repeats it in a live region, so it can be found twice).
    expect((await screen.findAllByText('Approved 2 requests')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/1 request skipped: already decided/).length).toBeGreaterThan(0);
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts.map((call) => call.path)).toEqual(['/v1/dashboard/approvals/run/approve']);
    expect(posts[0].body).toEqual({ approval_ids: RUN.map((item) => item.id) });
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');
    await waitFor(() => expect(screen.getByRole('tab', { name: /Pending/ })).toHaveTextContent('1'));
    expect(screen.queryByRole('listitem', { name: '3 requests to forward an email' })).not.toBeInTheDocument();
  });

  it('denies all with one POST to the deny route', async () => {
    const { calls } = stubFetch({
      ...listRoutes(pendingResponse(RUN)),
      'POST /v1/dashboard/approvals/run/deny': () =>
        json(200, {
          decision: 'denied',
          decided: 3,
          skipped: 0,
          results: RUN.map((item) => ({ approval_id: item.id, tool_call_id: item.tool_call_id, outcome: 'denied' })),
        }),
    });
    renderPage();

    await userEvent.click(within(await runCard()).getByRole('button', { name: /^Deny all 3/ }));
    expect((await screen.findAllByText('Denied 3 requests')).length).toBeGreaterThan(0);
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      '/v1/dashboard/approvals/run/deny',
    ]);
  });

  it('gives a VIEWER disabled Approve all and Deny all, and sends nothing', async () => {
    const { calls } = stubFetch(
      listRoutes(
        pendingResponse(
          RUN.map((item) => ({ ...item, can_decide: false })),
          false,
        ),
      ),
    );
    renderPage();

    const card = await runCard();
    expect(within(card).getByRole('button', { name: /^Approve all/ })).toBeDisabled();
    expect(within(card).getByRole('button', { name: /^Deny all/ })).toBeDisabled();
    await userEvent.click(within(card).getByRole('button', { name: /^Approve all/ }));
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0);
  });

  it('opens the card that holds the selected request', async () => {
    stubFetch({
      ...listRoutes(pendingResponse(RUN)),
      [`GET /v1/dashboard/approvals/${RUN[1].id}`]: () => json(200, detailResponse(RUN[1])),
    });
    renderPage(`/approvals/${RUN[1].id}`);

    const card = await runCard();
    expect(within(card).getByRole('link', { current: 'page' })).toHaveTextContent(RUN[1].summary);
  });
});
