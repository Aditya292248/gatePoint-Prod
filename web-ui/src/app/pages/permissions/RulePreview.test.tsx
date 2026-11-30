// The rule editor's "Preview against recent calls" section against a stubbed gateway: nothing is asked
// until the user asks, the answer reads in plain words with a short list of changed requests, it
// re-runs after edits (debounced), and it says so when there is nothing to preview. Negative cases:
// a rule that cannot be previewed (an unfinished condition row, an agent that follows the workspace
// default, a view-only editor) sends no request. A re-run that fails takes the earlier answer off the screen, so
// an old preview never sits next to the error as if it were for the rule as edited now.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { EXTERNAL_ASK, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

const LIMITS = [
  'Long text is shortened when a request is stored, so a condition on a very long field may decide differently.',
  'Requests from before previews existed have no stored copy and are skipped.',
];

type WireEffect = 'ALLOW' | 'ASK' | 'BLOCK';

const wireCall = (id: string, at: string, then: WireEffect, now: WireEffect, summary: string) => ({
  id,
  agent: { id: 'agent-chatgpt', name: 'ChatGPT · Priya' },
  at,
  summary,
  then,
  now,
  changed: then !== now,
});

/** What POST .../preview answers; override what a test needs. */
const previewResponse = (overrides: Record<string, unknown> = {}) => {
  const calls = [
    wireCall(
      'c3',
      '2026-11-16T15:00:00.000Z',
      'ALLOW',
      'ASK',
      'Forward to 1 recipient at evil-payments.com · outside your organization',
    ),
    wireCall(
      'c2',
      '2026-11-16T14:00:00.000Z',
      'ALLOW',
      'ASK',
      'Forward to 2 recipients at evil-payments.com, acme.com · outside your organization',
    ),
    wireCall('c1', '2026-11-16T13:00:00.000Z', 'ALLOW', 'ALLOW', 'Forward to 1 recipient at acme.com'),
  ];
  return {
    action_id: 'gmail.forward',
    agent_key: '*',
    window: 50,
    evaluated: 3,
    skipped_without_snapshot: 0,
    counts: { changed: 2, unchanged: 1, changes: [{ from: 'ALLOW', to: 'ASK', count: 2 }] },
    calls,
    limits: LIMITS,
    ...overrides,
  };
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <PermissionsPage />
      </ToastProvider>
    </MemoryRouter>,
  );

const previews = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'POST');

async function openCell(name: RegExp) {
  await userEvent.click(await screen.findByRole('button', { name }));
  const drawer = await screen.findByRole('dialog');
  await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus());
  return drawer;
}

const openAllAgentsSend = () => openCell(/^Workspace default, Forward email: Ask for approval$/);
const previewButton = (drawer: HTMLElement) =>
  within(drawer).getByRole('button', { name: 'Preview against recent calls' });

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('rule preview in the rule editor', () => {
  it('asks nothing until the user asks, then sends the rule as edited (one POST, with the CSRF header)', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    expect(within(drawer).getByRole('region', { name: 'Preview against recent calls' })).toBeInTheDocument();
    expect(previews(calls)).toEqual([]);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Allow' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
    expect(previews(calls)).toEqual([]);

    await userEvent.click(previewButton(drawer));
    await waitFor(() => expect(previews(calls)).toHaveLength(1));
    expect(previews(calls)[0]).toMatchObject({
      path: '/v1/dashboard/rules/*/gmail.forward/preview',
      body: { effect: 'ALLOW', conditions: [EXTERNAL_ASK] },
      headers: expect.objectContaining({ 'x-csrf-token': 'csrf-token' }),
    });
    // A preview is not a save.
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([]);
  });

  it('says what would change in plain words and lists the changed requests', async () => {
    stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));

    expect(
      await within(drawer).findByText('2 requests to forward an email that were allowed would now need approval.'),
    ).toBeInTheDocument();
    expect(within(drawer).getByText('Of the last 3 requests, 1 would stay the same.')).toBeInTheDocument();

    const list = within(drawer).getByRole('list', { name: 'Requests that would change' });
    const items = within(list).getAllByRole('listitem');
    // Newest first; the request that would not change is not listed.
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Forward to 1 recipient at evil-payments.com · outside your organization');
    expect(items[0]).toHaveTextContent('ChatGPT · Priya');
    expect(items[0]).toHaveTextContent('Was Allow');
    expect(items[0]).toHaveTextContent('now Ask for approval');
    expect(within(list).queryByText(/at acme\.com$/)).toBeNull();
  });

  it('is honest about its limits, and about older requests it left out', async () => {
    stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () =>
        json(200, previewResponse({ skipped_without_snapshot: 4 })),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));

    expect(await within(drawer).findByText(/4 older requests were left out/)).toBeInTheDocument();
    // The limits are one tap away, in the gateway's words, from a native disclosure (keyboard and screen reader friendly).
    const more = within(drawer).getByText("What this preview can't tell you");
    expect(more.tagName).toBe('SUMMARY');
    for (const limit of LIMITS) expect(within(drawer).getByText(limit)).toBeInTheDocument();
  });

  it('combines the actions of a verb cell: one POST per action, counts added together', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.search_messages/preview': () =>
        json(
          200,
          previewResponse({
            action_id: 'gmail.search_messages',
            evaluated: 5,
            skipped_without_snapshot: 1,
            counts: { changed: 0, unchanged: 5, changes: [] },
            calls: [],
          }),
        ),
      'POST /v1/dashboard/rules/*/gmail.get_message/preview': () =>
        json(
          200,
          previewResponse({
            action_id: 'gmail.get_message',
            evaluated: 4,
            skipped_without_snapshot: 2,
            counts: { changed: 1, unchanged: 3, changes: [{ from: 'ALLOW', to: 'BLOCK', count: 1 }] },
            calls: [wireCall('g1', '2026-11-16T15:00:00.000Z', 'ALLOW', 'BLOCK', 'Read an email')],
          }),
        ),
    });
    renderPage();

    const drawer = await openCell(/^Workspace default, Read email: Allow$/);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
    await userEvent.click(previewButton(drawer));

    expect(
      await within(drawer).findByText('1 request to read an email that was allowed would now be blocked.'),
    ).toBeInTheDocument();
    expect(
      previews(calls)
        .map((call) => call.path)
        .sort(),
    ).toEqual([
      '/v1/dashboard/rules/*/gmail.get_message/preview',
      '/v1/dashboard/rules/*/gmail.search_messages/preview',
    ]);
    // 5 + 4 requests looked at, 3 left out, 5 + 3 unchanged.
    expect(within(drawer).getByText('Of the last 9 requests, 8 would stay the same.')).toBeInTheDocument();
    expect(within(drawer).getByText(/3 older requests were left out/)).toBeInTheDocument();
  });

  it('shows an empty state when there are no recent requests yet', async () => {
    stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () =>
        json(
          200,
          previewResponse({
            evaluated: 0,
            counts: { changed: 0, unchanged: 0, changes: [] },
            calls: [],
          }),
        ),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));

    expect(await within(drawer).findByText(/No recent requests to check yet/)).toBeInTheDocument();
    expect(within(drawer).queryByRole('list', { name: 'Requests that would change' })).toBeNull();
  });

  it('says so when nothing would change', async () => {
    stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () =>
        json(
          200,
          previewResponse({
            evaluated: 7,
            counts: { changed: 0, unchanged: 7, changes: [] },
            calls: [],
          }),
        ),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));

    expect(
      await within(drawer).findByText('None of the last 7 requests would have gone differently.'),
    ).toBeInTheDocument();
  });

  it('runs again after an edit, once typing stops: several quick edits make one request', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));
    await waitFor(() => expect(previews(calls)).toHaveLength(1));
    await within(drawer).findByText(/2 requests to forward an email/);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Allow' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
    // The earlier answer stays on screen, marked as updating, until the new one arrives.
    expect(within(drawer).getByText('Updating the preview…')).toBeInTheDocument();
    expect(previews(calls)).toHaveLength(1);

    await waitFor(() => expect(previews(calls)).toHaveLength(2), { timeout: 3000 });
    expect(previews(calls)[1].body).toEqual({ effect: 'BLOCK', conditions: [] });
    await waitFor(() => expect(within(drawer).queryByText('Updating the preview…')).toBeNull());
    // And nothing more is sent on its own.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(previews(calls)).toHaveLength(2);
  });

  it('shows the error and tries again', async () => {
    let attempt = 0;
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () =>
        ++attempt === 1
          ? apiError(500, 'internal_error', 'Something went wrong on our side.')
          : json(200, previewResponse()),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));

    const alert = await within(drawer).findByRole('alert');
    expect(alert).toHaveTextContent('Could not run the preview: Something went wrong on our side.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

    expect(await within(drawer).findByText(/2 requests to forward an email/)).toBeInTheDocument();
    expect(within(drawer).queryByRole('alert')).toBeNull();
    expect(previews(calls)).toHaveLength(2);
  });

  it('takes the earlier preview away when the re-run after an edit fails', async () => {
    let attempt = 0;
    stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () =>
        ++attempt === 1 ? json(200, previewResponse()) : apiError(500, 'internal_error', 'Gateway unavailable.'),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    await userEvent.click(previewButton(drawer));
    await within(drawer).findByText(/2 requests to forward an email/);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));

    const alert = await within(drawer).findByRole('alert', {}, { timeout: 3000 });
    expect(alert).toHaveTextContent('Could not run the preview: Gateway unavailable.');
    expect(within(drawer).queryByText(/2 requests to forward an email/)).toBeNull();
    expect(within(drawer).queryByRole('list', { name: 'Requests that would change' })).toBeNull();
    expect(within(drawer).queryByText("What this preview can't tell you")).toBeNull();
  });

  it('works from the keyboard: the button takes focus and Enter runs it', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
    });
    renderPage();

    const drawer = await openAllAgentsSend();
    previewButton(drawer).focus();
    expect(previewButton(drawer)).toHaveFocus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(previews(calls)).toHaveLength(1));
    expect(await within(drawer).findByText(/2 requests to forward an email/)).toBeInTheDocument();
  });

  describe('when the rule cannot be previewed (negative cases)', () => {
    it('waits for an unfinished condition row and sends nothing', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
      });
      renderPage();

      const drawer = await openAllAgentsSend();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
      await userEvent.selectOptions(
        within(drawer).getByRole('combobox', { name: 'Condition 1: what to check' }),
        'Recipient domains',
      );
      await userEvent.click(within(drawer).getByRole('button', { name: 'Remove “acme.com” from condition 1' }));

      expect(within(drawer).getByText('Finish the condition rows above to preview this rule.')).toBeInTheDocument();
      expect(within(drawer).queryByRole('button', { name: 'Preview against recent calls' })).toBeNull();
      expect(previews(calls)).toEqual([]);
    });

    it('explains that an agent following the workspace default has no exception to preview', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'POST /v1/dashboard/rules/*/gmail.forward/preview': () => json(200, previewResponse()),
      });
      renderPage();

      const drawer = await openCell(/^OpenClaw · Sam, Forward email: Inherited: Ask for approval$/);
      expect(drawer).toHaveTextContent(
        'OpenClaw · Sam follows the workspace default, so it has no exception to preview.',
      );
      expect(within(drawer).queryByRole('button', { name: 'Preview against recent calls' })).toBeNull();

      // Editing gives the agent an exception, which can be previewed (for that agent only).
      await userEvent.click(within(drawer).getByRole('button', { name: 'Allow' }));
      await userEvent.click(previewButton(drawer));
      await waitFor(() => expect(previews(calls)).toHaveLength(1));
      expect(previews(calls)[0].path).toBe(`/v1/dashboard/rules/${OPENCLAW}/gmail.forward/preview`);
    });

    it('shows nothing to preview in a view-only editor', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse({ canEdit: false })),
      });
      renderPage();

      await userEvent.click(
        await screen.findByRole('button', { name: /^Workspace default, Forward email: Ask for approval$/ }),
      );
      const drawer = await screen.findByRole('dialog');
      expect(drawer).toHaveTextContent('only workspace admins can change it');
      expect(within(drawer).queryByRole('region', { name: 'Preview against recent calls' })).toBeNull();
      expect(previews(calls)).toEqual([]);
    });
  });
});
