// The Activity page against a stubbed gateway: the decision log as a table of requests, with the policy
// decision and the execution in separate columns and workspace changes as rows of their own; Inspect
// and the /activity?request=<id> deep link open the request's full record with exact timestamps; the
// kind and agent filters and "Load older" send the right query; Audit tools shows the chain check.
// Negative cases: no "intact"/"verified" claim before or without a successful check, and a failed or
// broken check says so; an allowed call whose execution failed shows "Allowed" and "Failed"; empty and
// filtered-empty states; a failed older page is not re-fetched by the scroll trigger in a loop; an
// earlier check answering last does not win.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { AUDIT_ENTRIES, CLAUDE, FORWARD_CALL, READ_CALL, READER, auditEntry } from '../../../test/auditFixture';
import ActivityPage from './ActivityPage';
import { exactTime } from './timeline';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const now = () => new Date().toISOString();
const verified = () => json(200, { ok: true, checked: 9, verifiedAt: now() });
const agents = () =>
  json(200, {
    agents: [
      { ...CLAUDE, status: 'active' },
      { ...READER, status: 'active' },
    ],
  });
const params = (call: RecordedCall) => Object.fromEntries(new URL(call.url).searchParams);
const forwardEntries = AUDIT_ENTRIES.filter((entry) => entry.toolCallId === FORWARD_CALL);

const Search = () => <p data-testid="search">{useLocation().search}</p>;

const renderPage = (path = '/activity') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ActivityPage />
      <Search />
    </MemoryRouter>,
  );

const standard = (extra: Record<string, (call: RecordedCall) => Response | Promise<Response>> = {}) =>
  stubFetch({
    'GET /v1/dashboard/audit': (call) =>
      params(call).tool_call_id
        ? json(200, {
            entries: AUDIT_ENTRIES.filter((e) => e.toolCallId === params(call).tool_call_id),
            nextCursor: null,
          })
        : json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
    'GET /v1/dashboard/audit/verify': verified,
    'GET /v1/dashboard/agents': agents,
    ...extra,
  });

const table = () => screen.findByRole('table', { name: /Requests and workspace changes/ });
const bodyRows = async () => within((await table()).querySelector('tbody')!).getAllByRole('row');
/** Each cell's text, leaving out the phone-only copy of the other columns (aria-hidden). */
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => {
      const copy = cell.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
      return copy.textContent ?? '';
    });

describe('ActivityPage: the request table', () => {
  it('lists tool calls newest first, with policy decision and execution in separate columns', async () => {
    standard();
    renderPage();

    const header = within(await table())
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(header).toEqual(['Request', 'Policy decision', 'Execution', 'Time', 'Actions']);

    const rows = await bodyRows();
    expect(rows).toHaveLength(4);
    expect(cells(rows[0]).slice(0, 3)).toEqual(['Priya asked to read an emailReader', 'Allowed', 'Completed']);
    expect(cells(rows[1]).slice(0, 3)).toEqual([
      'Priya asked to forward an email to billing@evil-payments.comClaude',
      'Approval required',
      'Denied',
    ]);
    // Workspace changes are rows of their own, with a neutral status and no execution.
    expect(cells(rows[2]).slice(0, 3)).toEqual([
      'Priya created the Gmail forward permission for ClaudeClaude',
      'Rule change',
      'Not a request',
    ]);
    expect(cells(rows[3])[1]).toBe('Log started');

    // Relative time, with the exact time on the <time> element.
    const time = rows[0].querySelector('time')!;
    expect(time).toHaveAttribute('dateTime', AUDIT_ENTRIES[2].at);
    expect(time).toHaveAttribute('title', exactTime(AUDIT_ENTRIES[2].at));
    expect(screen.getByText('This is the start of the log.')).toBeInTheDocument();
  });

  it('shows "Allowed" and "Failed" for a call the policy allowed whose execution failed', async () => {
    const call = { toolCallId: 'call-send', agent: CLAUDE };
    stubFetch({
      'GET /v1/dashboard/audit': () =>
        json(200, {
          entries: [
            auditEntry(3, 'call.executed', 'Gmail send failed: quota exceeded', 'block', call),
            auditEntry(2, 'policy.decided', 'Gmail send is set to Allow for Claude', 'allow', call),
            auditEntry(1, 'call.requested', 'Claude asked to send an email', 'neutral', call),
          ],
          nextCursor: null,
        }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    const [row] = await bodyRows();
    const [, decision, execution] = within(row).getAllByRole('cell');
    expect(decision).toHaveTextContent(/^Allowed$/);
    expect(execution).toHaveTextContent(/^Failed$/);
  });

  it('shows an empty state inside the panel when there is no activity', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: [], nextCursor: null }),
      'GET /v1/dashboard/audit/verify': () => json(200, { ok: true, checked: 0, verifiedAt: now() }),
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    const panel = await screen.findByRole('region', { name: 'Activity' });
    expect(await within(panel).findByRole('heading', { name: 'No activity yet' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('says when the filters match nothing, and "Clear filters" resets them', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': (call) =>
        params(call).kind
          ? json(200, { entries: [], nextCursor: null })
          : json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();
    await table();

    await userEvent.selectOptions(screen.getByLabelText('Event kind'), 'connection.revoked');
    expect(await screen.findByRole('heading', { name: 'Nothing matches these filters' })).toBeInTheDocument();
    const panel = screen.getByRole('region', { name: 'Activity' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Clear filters' }));

    expect(await bodyRows()).toHaveLength(4);
    expect(params(calls.filter((call) => call.path === '/v1/dashboard/audit').at(-1)!).kind).toBeUndefined();
  });

  it('filters by policy decision on the loaded requests', async () => {
    standard();
    renderPage();
    await table();

    await userEvent.selectOptions(screen.getByLabelText('Policy decision'), 'ask');
    const rows = await bodyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('forward an email');
  });

  it('sends the kind and agent filters, and loads older entries with the cursor', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': (call) => {
        const query = params(call);
        if (query.cursor === 'c4') return json(200, { entries: AUDIT_ENTRIES.slice(5), nextCursor: null });
        if (query.kind || query.agent_id) return json(200, { entries: AUDIT_ENTRIES.slice(3, 4), nextCursor: null });
        return json(200, { entries: AUDIT_ENTRIES.slice(0, 5), nextCursor: 'c4' });
      },
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    await table();
    expect(screen.queryByText(/asked to forward an email/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Load older' }));
    // The forward call's older steps join its row.
    expect(await screen.findByText(/asked to forward an email/)).toBeInTheDocument();
    expect(params(calls.filter((call) => call.path === '/v1/dashboard/audit').at(-1)!)).toMatchObject({ cursor: 'c4' });
    expect(screen.getByText('This is the start of the log.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Event kind'), 'approval.decided');
    await userEvent.selectOptions(await screen.findByLabelText('Agent'), CLAUDE.id);
    await waitFor(() =>
      expect(params(calls.filter((call) => call.path === '/v1/dashboard/audit').at(-1)!)).toMatchObject({
        kind: 'approval.decided',
        agent_id: CLAUDE.id,
      }),
    );
    expect(await screen.findByText('Denied by Aditya in the dashboard')).toBeInTheDocument();
    expect(screen.getByText(/Showing one kind of event/)).toBeInTheDocument();
  });

  it('says so when the log cannot be loaded, and tries again', async () => {
    let fail = true;
    stubFetch({
      'GET /v1/dashboard/audit': () =>
        fail
          ? apiError(500, 'internal_error', 'The gateway failed.')
          : json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();
    expect(await screen.findByText("Couldn't load activity: The gateway failed.")).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await bodyRows()).toHaveLength(4);
  });

  it('does not retry a failed older page on its own while the list end stays in view', async () => {
    // An observer that reports the sentinel as visible as soon as it is observed, like a short list.
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe() {
          this.callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
        }
        disconnect() {}
      },
    );
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': (call) =>
        params(call).cursor
          ? apiError(503, 'unavailable', 'The gateway is unavailable.')
          : json(200, { entries: AUDIT_ENTRIES.slice(0, 5), nextCursor: 'c4' }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    const pages = () => calls.filter((call) => call.path === '/v1/dashboard/audit');
    renderPage();

    expect(await screen.findByText('The gateway is unavailable.')).toBeInTheDocument();
    // Let any re-created observer fire: the failed page must not be fetched again by itself.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pages().filter((call) => params(call).cursor === 'c4')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(pages().filter((call) => params(call).cursor === 'c4')).toHaveLength(2));
  });
});

describe('ActivityPage: inspecting a request', () => {
  it('opens the request with its decision, execution, approval link and exact event times', async () => {
    standard();
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: /Inspect: Priya asked to forward an email/ }));
    const drawer = await screen.findByRole('dialog', { name: /asked to forward an email/ });
    expect(screen.getByTestId('search')).toHaveTextContent(`?request=${FORWARD_CALL}`);

    expect(within(drawer).getByText('Approval required')).toBeInTheDocument();
    expect(within(drawer).getByText('Denied')).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'Open approval' })).toHaveAttribute(
      'href',
      '/approvals/approval-1',
    );

    const events = await within(drawer).findByRole('list', { name: 'Recorded events' });
    const items = within(events).getAllByRole('listitem');
    expect(items.map((item) => item.querySelector('p')?.textContent)).toEqual([
      'Claude · Priya asked to forward an email to billing@evil-payments.com',
      "Rule 'external recipients' matched → Ask",
      'Held for approval',
      'Denied by Aditya in the dashboard',
    ]);
    const decided = forwardEntries.find((entry) => entry.kind === 'policy.decided')!;
    expect(items[1]).toHaveTextContent(`Policy decision · ${exactTime(decided.at)} · Entry #3`);
    expect(items[1].querySelector('time')).toHaveAttribute('dateTime', decided.at);
    // The chain fields sit behind a disclosure.
    const details = items[1].querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Hash and payload')).toBeInTheDocument();
    expect(details).toHaveTextContent(decided.hash);
    expect(details).toHaveTextContent(decided.prevHash);
    expect(details.querySelector('pre')?.textContent).toContain('"effect": "require_approval"');

    await userEvent.click(within(drawer).getByRole('button', { name: 'Close inspection' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('search')).toHaveTextContent(/^$/);
  });

  it('opens /activity?request=<id> on load, fetching a call that is not on the loaded page', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': (call) =>
        params(call).tool_call_id === FORWARD_CALL
          ? json(200, { entries: forwardEntries, nextCursor: null })
          : json(200, { entries: AUDIT_ENTRIES.filter((entry) => entry.toolCallId === READ_CALL), nextCursor: 'c1' }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage(`/activity?request=${FORWARD_CALL}`);

    const drawer = await screen.findByRole('dialog', { name: /asked to forward an email/ });
    expect(calls.some((call) => params(call).tool_call_id === FORWARD_CALL)).toBe(true);
    const events = await within(drawer).findByRole('list', { name: 'Recorded events' });
    for (const entry of forwardEntries) {
      expect(within(events).getByText(exactTime(entry.at))).toHaveAttribute('dateTime', entry.at);
    }
    expect(within(drawer).getByText('Denied')).toBeInTheDocument();
    // The page behind it still lists only what it loaded.
    // (The drawer hides the page from the accessibility tree while it is open.)
    await waitFor(() => expect(document.querySelector('table')).toHaveTextContent('asked to read an email'));
    expect(document.querySelector('table')).not.toHaveTextContent(/forward an email/);
  });

  it('says so when the linked request does not exist', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': (call) =>
        params(call).tool_call_id
          ? json(200, { entries: [], nextCursor: null })
          : json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage('/activity?request=call-missing');
    const drawer = await screen.findByRole('dialog', { name: 'Request not found' });
    expect(within(drawer).getByText('No recorded request with this id')).toBeInTheDocument();
  });

  it('inspects a workspace change as one recorded event', async () => {
    standard();
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Inspect: Priya created the Gmail forward/ }));
    const drawer = await screen.findByRole('dialog', { name: 'Rule change' });
    expect(within(drawer).getByRole('list', { name: 'Recorded event' })).toHaveTextContent('Entry #1');
    expect(screen.getByTestId('search')).toHaveTextContent(/^$/);
  });
});

describe('ActivityPage: audit tools', () => {
  const openTools = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Audit tools' }));
    return screen.findByRole('dialog', { name: 'Audit tools' });
  };

  it('says the log is intact only after a successful check, and checks again on request', async () => {
    const { calls } = standard();
    renderPage();
    const drawer = await openTools();

    expect(await within(drawer).findByText('Audit log intact')).toBeInTheDocument();
    expect(within(drawer).getByTestId('chain-result')).toHaveTextContent('All 9 entries verified');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith('/verify'))).toHaveLength(2));
  });

  it('makes no integrity claim while the check has not answered', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': () => new Promise<Response>(() => undefined),
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();
    await table();
    expect(document.body).not.toHaveTextContent(/intact|verified/i);

    const drawer = await openTools();
    expect(within(drawer).getByText('Checking the log… No result yet.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/intact|verified/i);
  });

  it('says the check could not run when the gateway fails, without claiming integrity', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': () => apiError(500, 'internal_error', 'The gateway failed.'),
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();
    const drawer = await openTools();
    expect(await within(drawer).findByText('Could not check the log')).toBeInTheDocument();
    expect(within(drawer).getByTestId('chain-result')).toHaveTextContent('The gateway failed.');
    expect(document.body).not.toHaveTextContent(/intact|verified/i);
  });

  it('says verification failed, warns on the page and marks the entry when the chain is broken', async () => {
    standard({
      'GET /v1/dashboard/audit/verify': () => json(200, { ok: false, checked: 3, firstBadSeq: '3', verifiedAt: now() }),
    });
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('The decision log does not match its chain at entry #3');
    const rows = await bodyRows();
    expect(rows[1]).toHaveTextContent("Does not match the log's chain");
    expect(rows[0]).not.toHaveTextContent("Does not match the log's chain");

    await userEvent.click(screen.getByRole('button', { name: 'Open audit tools' }));
    const drawer = await screen.findByRole('dialog', { name: 'Audit tools' });
    expect(within(drawer).getByText('Verification failed at entry #3')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/intact/i);
  });

  it('drops the earlier result while checking again, so a stale "intact" is never shown', async () => {
    let answerSecond: (response: Response) => void = () => {};
    let verifies = 0;
    standard({
      'GET /v1/dashboard/audit/verify': () => {
        verifies += 1;
        if (verifies === 1) return verified();
        return new Promise<Response>((resolve) => (answerSecond = resolve));
      },
    });
    renderPage();
    const drawer = await openTools();
    expect(await within(drawer).findByText('Audit log intact')).toBeInTheDocument();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Check again' }));
    expect(within(drawer).getByText('Checking the log… No result yet.')).toBeInTheDocument();
    expect(screen.queryByText('Audit log intact')).toBeNull();
    // A check is running: the button waits for it rather than starting another.
    expect(within(drawer).getByRole('button', { name: 'Check again' })).toBeDisabled();

    answerSecond(json(200, { ok: false, checked: 3, firstBadSeq: '3', verifiedAt: now() }));
    expect(await within(drawer).findByText('Verification failed at entry #3')).toBeInTheDocument();
    expect(screen.queryByText('Audit log intact')).toBeNull();
  });
});
