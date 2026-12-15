// The Logs page against a stubbed gateway: one dense row per tool call with its status in words,
// the eye button (by mouse or keyboard) opening the row's full record in a drawer, sorting, filters
// and "Load more" sending the right query, and detector chips appearing only when a row has findings.
// A call from a labeled run (one Code Mode script) has a Run chip that filters to that run.
// Negative cases: no Detectors column without findings, a failed detail load says so with a retry,
// Escape closes the drawer and returns focus to the eye button that opened it, and a call without a
// run has no chip and no run id in its drawer.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import type { LogDetail, LogEntry, LogStatus } from '../../data/logs';
import { LogStatusBadge } from './LogBits';
import LogsPage from './LogsPage';
import { LOG_STATUS } from './logsConfig';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const STATUSES: LogStatus[] = [
  'allowed',
  'asked',
  'approved',
  'denied',
  'expired',
  'blocked',
  'failed',
  'outcome_unknown',
];

const entry = (status: LogStatus, index: number, extra: Partial<LogEntry> = {}): LogEntry => ({
  id: `call-${status}`,
  source: 'tool_call',
  type: 'tool_call',
  at: new Date(Date.UTC(2026, 11, 10, 12, 0, 59 - index)).toISOString(),
  input: `{"messageId":"msg-${index}","to":["someone@acme.com"]}`,
  output: status === 'failed' ? 'upstream_failed: Gmail answered 500' : '{"id":"sent-1"}',
  outputKind: status === 'failed' ? 'error' : 'result',
  actor: {
    kind: 'agent',
    agent: { id: 'agent-claude', name: 'Claude' },
    person: { id: 'user-priya', name: 'Priya' },
  },
  action: { id: 'gmail.forward', title: 'Forward an email' },
  connector: { id: 'gmail', name: 'Gmail' },
  durationMs: index === 0 ? null : index * 100,
  status,
  ...extra,
});

const ENTRIES = STATUSES.map((status, index) => entry(status, index));

const DETAIL: LogDetail = {
  ...entry('denied', 3),
  inputFull: {
    value: { messageId: 'msg-3', to: ['billing@evil-payments.com'], note: '[text, 22 characters, not shown]' },
    truncated: false,
  },
  outputFull: null,
  error: { code: 'approval_denied', message: 'The user denied this request in Gatepoint.' },
  derived: { external_recipients: true, recipient_count: 1 },
  rule: "Rule 'external recipients' matched → Ask",
  approval: {
    status: 'denied',
    requestedAt: '2026-12-10T12:00:56.000Z',
    decidedAt: '2026-12-10T12:02:00.000Z',
    decidedBy: 'Aditya',
    decidedVia: 'dashboard',
  },
  timing: {
    startedAt: null,
    completedAt: '2026-12-10T12:02:00.000Z',
    durationMs: null,
    approvalWaitMs: 64_000,
  },
  events: [
    {
      at: '2026-12-10T12:00:56.000Z',
      kind: 'call.requested',
      line: 'Claude · Priya asked to forward an email',
      tone: 'neutral',
    },
    {
      at: '2026-12-10T12:02:00.000Z',
      kind: 'approval.decided',
      line: 'Denied by Aditya in the dashboard',
      tone: 'block',
    },
  ],
};

const params = (call: RecordedCall) => Object.fromEntries(new URL(call.url).searchParams);

const filters = () =>
  json(200, {
    agents: [{ id: 'agent-claude', name: 'Claude' }],
    people: [{ id: 'user-priya', name: 'Priya' }],
    connectors: [
      { id: 'gmail', name: 'Gmail' },
      { id: 'github', name: 'GitHub' },
    ],
  });

const standard = (extra: Record<string, (call: RecordedCall) => Response | Promise<Response>> = {}) =>
  stubFetch({
    'GET /v1/dashboard/logs': () => json(200, { entries: ENTRIES, nextCursor: null }),
    'GET /v1/dashboard/logs/filters': filters,
    [`GET /v1/dashboard/logs/${DETAIL.id}`]: () => json(200, { entry: DETAIL }),
    ...extra,
  });

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/logs']}>
      <LogsPage />
    </MemoryRouter>,
  );

const table = () => screen.findByRole('table', { name: /Tool call logs/ });
const bodyRows = async () => within((await table()).querySelector('tbody')!).getAllByRole('row');
const listCalls = (calls: RecordedCall[]) => calls.filter((call) => call.path === '/v1/dashboard/logs');

describe('LogStatusBadge', () => {
  it.each(Object.entries(LOG_STATUS))('shows %s in words', (status, meta) => {
    render(<LogStatusBadge status={status as LogStatus} />);
    expect(screen.getByText(meta.label)).toBeInTheDocument();
  });

  it('says asked, then what the person did', () => {
    expect(LOG_STATUS.approved.label).toBe('Asked → approved');
    expect(LOG_STATUS.denied.label).toBe('Asked → denied');
    expect(LOG_STATUS.outcome_unknown.label).toBe('Outcome unknown');
  });
});

describe('LogsPage: the table', () => {
  it('shows one dense row per call with timestamp, previews, type, actor, duration and status', async () => {
    standard();
    renderPage();

    const headers = within(await table())
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers[0]).toMatch(/^Timestamp/);
    expect(headers.slice(1, 5)).toEqual(['Input', 'Output', 'Type', 'Actor']);
    expect(headers[5]).toMatch(/^Duration/);
    expect(headers[6]).toBe('Status');
    expect(headers).toHaveLength(8);
    expect(headers.join(' ')).not.toContain('Detectors');

    const rows = await bodyRows();
    expect(rows).toHaveLength(STATUSES.length);
    const first = within(rows[0]);
    expect(first.getByText('{"messageId":"msg-0","to":["someone@acme.com"]}')).toBeInTheDocument();
    expect(first.getByText('Tool call')).toBeInTheDocument();
    expect(first.getByText('Claude')).toBeInTheDocument();
    expect(first.getByText('for Priya · Gmail')).toBeInTheDocument();
    expect(first.getByText('Did not run')).toBeInTheDocument();
    expect(within(rows[2]).getByText('200 ms')).toBeInTheDocument();
    expect(within(rows[6]).getByText('upstream_failed: Gmail answered 500')).toBeInTheDocument();

    STATUSES.forEach((status, index) => {
      expect(within(rows[index]).getByText(LOG_STATUS[status].label)).toBeInTheDocument();
    });
    expect(screen.getByText('That is every call that matches.')).toBeInTheDocument();
  });

  it('shows detector chips only when a row has findings', async () => {
    standard({
      'GET /v1/dashboard/logs': () =>
        json(200, {
          entries: [
            entry('allowed', 0, {
              findings: [{ detector: 'pii.email', label: 'Email address', count: 2, action: 'redacted' }],
            }),
            entry('blocked', 1),
          ],
          nextCursor: null,
        }),
    });
    renderPage();

    const headers = within(await table())
      .getAllByRole('columnheader')
      .map((cell) => cell.textContent);
    expect(headers).toContain('Detectors');
    const rows = await bodyRows();
    expect(within(rows[0]).getByText('Email address ×2 · redacted')).toBeInTheDocument();
    expect(within(rows[1]).queryByRole('list', { name: 'Detectors that fired' })).not.toBeInTheDocument();
  });

  it('says so when there are no logs yet', async () => {
    standard({ 'GET /v1/dashboard/logs': () => json(200, { entries: [], nextCursor: null }) });
    renderPage();
    expect(await screen.findByText('No logs yet')).toBeInTheDocument();
  });
});

describe('LogsPage: the eye button', () => {
  it('opens the drawer with the full redacted input, rule, approval, timing and tool call id', async () => {
    const { calls } = standard();
    const user = userEvent.setup();
    renderPage();

    const rows = await bodyRows();
    await user.click(within(rows[3]).getByRole('button', { name: /^View details: Forward an email/ }));

    const drawer = await screen.findByRole('dialog', { name: 'Forward an email' });
    expect(await within(drawer).findByText("Rule 'external recipients' matched → Ask")).toBeInTheDocument();
    expect(calls.some((call) => call.path === `/v1/dashboard/logs/${DETAIL.id}`)).toBe(true);
    expect(within(drawer).getByText('Asked → denied')).toBeInTheDocument();
    expect(within(drawer).getByText('Aditya in the dashboard')).toBeInTheDocument();
    expect(within(drawer).getByLabelText('Input, redacted').textContent).toContain('"to": [');
    expect(within(drawer).getByLabelText('Input, redacted').textContent).toContain('[text, 22 characters, not shown]');
    expect(within(drawer).getByText('approval_denied')).toBeInTheDocument();
    expect(within(drawer).getByText('external recipients')).toBeInTheDocument();
    expect(within(drawer).getByText('1 min 4 s')).toBeInTheDocument();
    expect(within(drawer).getByText('Denied by Aditya in the dashboard')).toBeInTheDocument();
    expect(within(drawer).getByText(DETAIL.id)).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'Open in Activity' })).toHaveAttribute(
      'href',
      `/activity?request=${DETAIL.id}`,
    );
  });

  it('opens from the keyboard, closes on Escape and returns focus to the eye button', async () => {
    standard();
    const user = userEvent.setup();
    renderPage();

    const rows = await bodyRows();
    const eye = within(rows[3]).getByRole('button', { name: /^View details/ });
    eye.focus();
    await user.keyboard('{Enter}');
    const drawer = await screen.findByRole('dialog', { name: 'Forward an email' });
    await within(drawer).findByText("Rule 'external recipients' matched → Ask");

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(eye).toHaveFocus();
  });

  it('says when the record could not be loaded, and retries', async () => {
    let fail = true;
    const { calls } = standard({
      [`GET /v1/dashboard/logs/${DETAIL.id}`]: () =>
        fail ? apiError(500, 'internal_error', 'Database unavailable') : json(200, { entry: DETAIL }),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(within((await bodyRows())[3]).getByRole('button', { name: /^View details/ }));
    const drawer = await screen.findByRole('dialog');
    expect(await within(drawer).findByRole('alert')).toHaveTextContent('Database unavailable');

    fail = false;
    await user.click(within(drawer).getByRole('button', { name: /Try again|Retry/ }));
    expect(await within(drawer).findByText("Rule 'external recipients' matched → Ask")).toBeInTheDocument();
    expect(calls.filter((call) => call.path === `/v1/dashboard/logs/${DETAIL.id}`)).toHaveLength(2);
  });
});

describe('LogsPage: sorting, filters and paging', () => {
  it('sorts on the gateway: duration first descending, then ascending', async () => {
    const { calls } = standard();
    const user = userEvent.setup();
    renderPage();
    await table();
    expect(params(listCalls(calls)[0])).toMatchObject({ sort: 'time', order: 'desc', limit: '50' });

    await user.click(screen.getByRole('button', { name: /Sort by duration/ }));
    await waitFor(() => expect(params(listCalls(calls).at(-1)!)).toMatchObject({ sort: 'duration', order: 'desc' }));
    await table();
    await user.click(screen.getByRole('button', { name: /Sort by duration/ }));
    await waitFor(() => expect(params(listCalls(calls).at(-1)!)).toMatchObject({ sort: 'duration', order: 'asc' }));
    expect((await screen.findByRole('columnheader', { name: /Duration/ })).getAttribute('aria-sort')).toBe('ascending');
  });

  it('sends agent, person, connector, status and date range filters', async () => {
    const { calls } = standard();
    const user = userEvent.setup();
    renderPage();
    await table();
    await screen.findByRole('option', { name: 'GitHub' });

    await user.selectOptions(screen.getByLabelText('Agent'), 'agent-claude');
    await user.selectOptions(screen.getByLabelText('Person'), 'user-priya');
    await user.selectOptions(screen.getByLabelText('Connector'), 'github');
    await user.selectOptions(screen.getByLabelText('Status'), 'denied');
    await user.type(screen.getByLabelText('From'), '2026-12-01');
    await user.type(screen.getByLabelText('to'), '2026-12-09');

    await waitFor(() =>
      expect(params(listCalls(calls).at(-1)!)).toMatchObject({
        agent_id: 'agent-claude',
        user_id: 'user-priya',
        connector_id: 'github',
        status: 'denied',
        from: new Date(2026, 11, 1).toISOString(),
        to: new Date(2026, 11, 10).toISOString(),
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(params(listCalls(calls).at(-1)!)).toEqual({ limit: '50', sort: 'time', order: 'desc' }));
  });

  it('loads the next page with the cursor and appends it', async () => {
    const { calls } = standard({
      'GET /v1/dashboard/logs': (call) =>
        params(call).cursor === 'next-1'
          ? json(200, { entries: [entry('failed', 20, { id: 'older-call' })], nextCursor: null })
          : json(200, { entries: ENTRIES.slice(0, 2), nextCursor: 'next-1' }),
    });
    const user = userEvent.setup();
    renderPage();
    expect(await bodyRows()).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(async () => expect(await bodyRows()).toHaveLength(3));
    expect(params(listCalls(calls).at(-1)!)).toMatchObject({ cursor: 'next-1', sort: 'time', order: 'desc' });
    expect(screen.getByText('That is every call that matches.')).toBeInTheDocument();
  });
});

describe('LogsPage: review fixes', () => {
  it('says a result is hidden for viewers, in the table and the drawer', async () => {
    const restricted = entry('allowed', 0, { output: null, outputKind: 'restricted' });
    standard({
      'GET /v1/dashboard/logs': () => json(200, { entries: [restricted], nextCursor: null }),
      [`GET /v1/dashboard/logs/${restricted.id}`]: () =>
        json(200, { entry: { ...DETAIL, ...restricted, outputFull: null, error: null } }),
    });
    const user = userEvent.setup();
    renderPage();

    const [row] = await bodyRows();
    expect(within(row).getByText('Result hidden for viewers')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: /^View details/ }));
    const drawer = await screen.findByRole('dialog');
    expect(
      await within(drawer).findByText('Only workspace reviewers and admins can see what a tool call returned.'),
    ).toBeInTheDocument();
  });

  it('moves the end date with a start typed after it, so the gateway never gets a reversed range', async () => {
    const { calls } = standard();
    const user = userEvent.setup();
    renderPage();
    await table();

    await user.type(screen.getByLabelText('to'), '2026-12-05');
    await user.type(screen.getByLabelText('From'), '2026-12-08');

    await waitFor(() =>
      expect(params(listCalls(calls).at(-1)!)).toMatchObject({
        from: new Date(2026, 11, 8).toISOString(),
        to: new Date(2026, 11, 9).toISOString(),
      }),
    );
    for (const call of listCalls(calls)) {
      const { from, to } = params(call);
      if (from && to) expect(Date.parse(from)).toBeLessThan(Date.parse(to));
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('loads the record again when the same row is reopened, without showing the old one meanwhile', async () => {
    const oldRule = "Rule 'external recipients' matched → Ask";
    const newRule = 'Gmail forward is set to Block for all agents';
    let release: () => void = () => {};
    let opened = 0;
    const { calls } = standard({
      [`GET /v1/dashboard/logs/${DETAIL.id}`]: async () => {
        opened += 1;
        if (opened === 1) return json(200, { entry: DETAIL });
        // The second load waits until the test has looked at the drawer.
        await new Promise<void>((resolve) => (release = resolve));
        return json(200, { entry: { ...DETAIL, rule: newRule } });
      },
    });
    const user = userEvent.setup();
    renderPage();

    const eye = within((await bodyRows())[3]).getByRole('button', { name: /^View details/ });
    await user.click(eye);
    await within(await screen.findByRole('dialog')).findByText(oldRule);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(eye);
    const drawer = await screen.findByRole('dialog');
    await waitFor(() => expect(opened).toBe(2));
    expect(within(drawer).queryByText(oldRule)).not.toBeInTheDocument();
    expect(within(drawer).getByLabelText('Loading the log entry')).toBeInTheDocument();

    release();
    expect(await within(drawer).findByText(newRule)).toBeInTheDocument();
    expect(calls.filter((call) => call.path === `/v1/dashboard/logs/${DETAIL.id}`)).toHaveLength(2);
  });
});

describe('LogsPage: connector logos', () => {
  it("shows each row's connector logo, and a plain mark for a connector without one", async () => {
    standard({
      'GET /v1/dashboard/logs': () =>
        json(200, {
          entries: [
            entry('allowed', 0),
            entry('allowed', 1, { id: 'call-new', connector: { id: 'brand-new', name: 'Brand new' } }),
          ],
          nextCursor: null,
        }),
    });
    renderPage();

    const [gmail, unknown] = await bodyRows();
    // Decorative: the connector's name is in the same cell.
    const logo = gmail.querySelector('[data-logo="gmail"]');
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute('aria-hidden', 'true');
    expect(within(gmail).getByText('for Priya · Gmail')).toBeInTheDocument();
    expect(unknown.querySelector('[data-logo]')).toBeNull();
    expect(unknown.querySelector('svg.lucide-plug')).not.toBeNull();
  });
});

describe('LogsPage: runs', () => {
  const RUN = 'script-7f3a9c2e41';
  const runEntries = [
    entry('allowed', 0, { id: 'call-run-1', executionId: RUN }),
    entry('asked', 1, { id: 'call-run-2', executionId: RUN }),
    entry('blocked', 2, { id: 'call-alone', executionId: null }),
  ];

  it('marks calls from a run with a Run chip, and clicking it shows only that run', async () => {
    const { calls } = standard({
      'GET /v1/dashboard/logs': (call) =>
        json(200, {
          entries: params(call).execution_id === RUN ? runEntries.slice(0, 2) : runEntries,
          nextCursor: null,
        }),
    });
    const user = userEvent.setup();
    renderPage();

    const rows = await bodyRows();
    expect(within(rows[0]).getByRole('button', { name: `Show every call from run ${RUN}` })).toHaveTextContent('Run');
    expect(within(rows[1]).getByRole('button', { name: /^Show every call from run/ })).toBeInTheDocument();
    // A call without a run has no chip.
    expect(within(rows[2]).queryByRole('button', { name: /^Show every call from run/ })).not.toBeInTheDocument();

    await user.click(within(rows[1]).getByRole('button', { name: `Show every call from run ${RUN}` }));
    await waitFor(() => expect(params(listCalls(calls).at(-1)!)).toMatchObject({ execution_id: RUN }));
    await waitFor(async () => expect(await bodyRows()).toHaveLength(2));
    expect(screen.getByText('2 calls from one run')).toBeInTheDocument();
    expect(within(screen.getByRole('search', { name: 'Filter logs' })).getByTitle(`Run ${RUN}`)).toHaveTextContent(
      'One run · script-7…',
    );

    // Removing the run filter shows every call again.
    await user.click(screen.getByRole('button', { name: 'Show calls from every run' }));
    await waitFor(() => expect(params(listCalls(calls).at(-1)!)).not.toHaveProperty('execution_id'));
    await waitFor(async () => expect(await bodyRows()).toHaveLength(3));
    expect(screen.queryByText(/from one run/)).not.toBeInTheDocument();
  });

  it('shows the run id in the drawer of a call from a run, and none for a call without one', async () => {
    const runDetail = { ...DETAIL, executionId: RUN };
    standard({
      'GET /v1/dashboard/logs': () =>
        json(200, { entries: [{ ...ENTRIES[3], executionId: RUN }, ENTRIES[4]], nextCursor: null }),
      [`GET /v1/dashboard/logs/${DETAIL.id}`]: () => json(200, { entry: runDetail }),
      [`GET /v1/dashboard/logs/${ENTRIES[4].id}`]: () =>
        json(200, { entry: { ...DETAIL, ...ENTRIES[4], executionId: null } }),
    });
    const user = userEvent.setup();
    renderPage();

    const rows = await bodyRows();
    await user.click(within(rows[0]).getByRole('button', { name: /^View details/ }));
    let drawer = await screen.findByRole('dialog');
    expect(await within(drawer).findByRole('heading', { name: 'Run id' })).toBeInTheDocument();
    expect(within(drawer).getByText(RUN)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await user.click(within(rows[1]).getByRole('button', { name: /^View details/ }));
    drawer = await screen.findByRole('dialog');
    await within(drawer).findByRole('heading', { name: 'Tool call id' });
    expect(within(drawer).queryByRole('heading', { name: 'Run id' })).not.toBeInTheDocument();
  });
});
