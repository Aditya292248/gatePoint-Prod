// The Activity page against a stubbed gateway: the timeline groups the decision log by tool call
// (requested → rule matched → approval requested → denied), an entry expands to its seq, hash and
// raw payload, filters and "Load older entries" send the right query, and the chain badge shows
// "Chain verified ✓ · N entries · just now". Negative cases: verify answering ok: false shows the
// red "Chain broken at entry #seq" state and marks that entry in the timeline; a failed older page
// is not re-fetched by the scroll trigger in a loop; an earlier verify answering last does not win.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { AUDIT_ENTRIES, CLAUDE, READER } from '../../../test/auditFixture';
import ActivityPage from './ActivityPage';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const now = () => new Date().toISOString();
const verified = () => json(200, { ok: true, checked: 9, verifiedAt: now() });
const agents = () =>
  json(200, {
    agents: [
      { ...CLAUDE, status: 'registered' },
      { ...READER, status: 'registered' },
    ],
  });
const params = (call: RecordedCall) => Object.fromEntries(new URL(call.url).searchParams);

const renderPage = () =>
  render(
    <MemoryRouter>
      <ActivityPage />
    </MemoryRouter>,
  );

const timeline = () => screen.findByRole('list', { name: 'Activity timeline' });

describe('ActivityPage', () => {
  it('shows the log grouped by tool call, newest first, in chain order', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    const groups = Array.from((await timeline()).children) as HTMLElement[];
    expect(groups).toHaveLength(4);

    const forward = within(groups[1]);
    expect(
      forward.getByRole('heading', { name: /asked to forward an email to billing@evil-payments\.com/ }),
    ).toBeInTheDocument();
    expect(forward.getByText('Denied')).toBeInTheDocument();
    const steps = forward.getAllByRole('button').map((button) => button.textContent ?? '');
    expect(steps).toEqual([
      expect.stringContaining('asked to forward an email'),
      expect.stringContaining("Rule 'external recipients' matched → Ask"),
      expect.stringContaining('Held for approval'),
      expect.stringContaining('Denied by Aditya in the dashboard'),
    ]);

    expect(within(groups[0]).getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('This is the start of the log.')).toBeInTheDocument();
  });

  it('expands an entry to its seq, hash prefix and raw payload', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    const step = await screen.findByRole('button', { name: /Rule 'external recipients' matched → Ask/ });
    expect(step).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(step);
    expect(step).toHaveAttribute('aria-expanded', 'true');

    const details = document.getElementById(step.getAttribute('aria-controls')!)!;
    expect(within(details).getByText('#3')).toBeInTheDocument();
    expect(within(details).getByText(`${AUDIT_ENTRIES[5].hash.slice(0, 12)}…`)).toBeInTheDocument();
    expect(details.querySelector('pre')?.textContent).toContain('"effect": "require_approval"');
  });

  it('shows "Chain verified ✓ · N entries · just now", and checks again on click', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    const badge = await screen.findByRole('button', { name: /Chain verified ✓/ });
    expect(badge).toHaveTextContent('Chain verified ✓9 entries · just now');
    expect(screen.getByRole('status')).toHaveTextContent('Chain verified, 9 entries.');
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();

    await userEvent.click(badge);
    await waitFor(() => expect(calls.filter((call) => call.path.endsWith('/verify'))).toHaveLength(2));
  });

  it('shows the red broken state and marks the entry when verify finds a bad entry', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': () => json(200, { ok: false, checked: 3, firstBadSeq: '3', verifiedAt: now() }),
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Chain broken at entry #3.'));
    expect(screen.getByRole('button', { name: /Chain broken at entry #3/ })).toBeInTheDocument();
    expect(screen.queryByText(/Chain verified/)).toBeNull();
    expect(screen.getByTestId('chain-broken')).toHaveTextContent('Entry #3 does not match the chain.');

    const bad = await screen.findByRole('button', { name: /Rule 'external recipients' matched/ });
    expect(bad).toHaveTextContent('does not match its hash');
    const fine = screen.getByRole('button', { name: /Held for approval/ });
    expect(fine).not.toHaveTextContent('does not match its hash');
  });

  it('sends the kind and agent filters, and loads older entries with the cursor', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/audit': (call) => {
        const query = params(call);
        if (query.before === '4') return json(200, { entries: AUDIT_ENTRIES.slice(5), nextCursor: null });
        if (query.kind || query.agent_id) return json(200, { entries: AUDIT_ENTRIES.slice(3, 4), nextCursor: null });
        return json(200, { entries: AUDIT_ENTRIES.slice(0, 5), nextCursor: '4' });
      },
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    await timeline();
    expect(screen.queryByText(/asked to forward an email/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Load older entries' }));
    // The forward call's older steps join its group.
    expect(await screen.findByRole('heading', { name: /asked to forward an email/ })).toBeInTheDocument();
    expect(params(calls.filter((call) => call.path === '/v1/dashboard/audit').at(-1)!)).toMatchObject({ before: '4' });
    expect(screen.getByText('This is the start of the log.')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'approval.decided');
    await userEvent.selectOptions(await screen.findByLabelText('Agent'), CLAUDE.id);
    await waitFor(() =>
      expect(params(calls.filter((call) => call.path === '/v1/dashboard/audit').at(-1)!)).toMatchObject({
        kind: 'approval.decided',
        agent_id: CLAUDE.id,
      }),
    );
    expect(await screen.findByRole('button', { name: /Denied by Aditya/ })).toBeInTheDocument();
    expect(screen.queryByText(/Gmail read ran/)).toBeNull();
  });

  it('says so when the log cannot be loaded', async () => {
    stubFetch({
      'GET /v1/dashboard/audit': () => apiError(500, 'internal_error', 'The gateway failed.'),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();
    expect(await screen.findByText('Could not load activity')).toBeInTheDocument();
    expect(screen.getByText('The gateway failed.')).toBeInTheDocument();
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
        params(call).before
          ? apiError(503, 'unavailable', 'The gateway is unavailable.')
          : json(200, { entries: AUDIT_ENTRIES.slice(0, 5), nextCursor: '4' }),
      'GET /v1/dashboard/audit/verify': verified,
      'GET /v1/dashboard/agents': agents,
    });
    const pages = () => calls.filter((call) => call.path === '/v1/dashboard/audit');
    renderPage();

    expect(await screen.findByText('The gateway is unavailable.')).toBeInTheDocument();
    // Let any re-created observer fire: the failed page must not be fetched again by itself.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pages().filter((call) => params(call).before === '4')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Load older entries' }));
    await waitFor(() => expect(pages().filter((call) => params(call).before === '4')).toHaveLength(2));
  });

  it('keeps the latest verify result when an earlier check answers last', async () => {
    let answerFirst: (response: Response) => void = () => {};
    let verifies = 0;
    stubFetch({
      'GET /v1/dashboard/audit': () => json(200, { entries: AUDIT_ENTRIES, nextCursor: null }),
      'GET /v1/dashboard/audit/verify': () => {
        verifies += 1;
        if (verifies === 1) return new Promise<Response>((resolve) => (answerFirst = resolve));
        return json(200, { ok: false, checked: 3, firstBadSeq: '3', verifiedAt: now() });
      },
      'GET /v1/dashboard/agents': agents,
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: /Verifying chain/ }));
    expect(await screen.findByRole('button', { name: /Chain broken at entry #3/ })).toBeInTheDocument();
    answerFirst(json(200, { ok: true, checked: 9, verifiedAt: now() }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByRole('button', { name: /Chain broken at entry #3/ })).toBeInTheDocument();
    expect(screen.queryByText(/Chain verified/)).toBeNull();
  });
});
