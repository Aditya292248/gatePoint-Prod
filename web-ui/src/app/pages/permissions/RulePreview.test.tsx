// The connector panel's preview against a stubbed gateway: as soon as the panel holds an unsaved
// change, it asks how that change would have decided each changed action's latest calls (one POST
// per changed action, debounced) and leads with "With this change, N of the last M calls would
// have been decided differently". Negative cases: nothing is asked while nothing has changed, a
// viewer's panel asks nothing, a reset is not previewed, a preview is never a save, and a failed
// re-run takes the earlier answer off the screen.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { CHATGPT, EXTERNAL_ASK, rulesResponse } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

const LIMITS = [
  'Long text is shortened when a request is stored, so a condition on a very long field may decide differently.',
  'Requests from before previews existed have no stored copy and are skipped.',
];

type WireEffect = 'ALLOW' | 'ASK' | 'BLOCK';

const wireCall = (id: string, at: string, then: WireEffect, now: WireEffect, summary: string) => ({
  id,
  agent: { id: CHATGPT, name: 'ChatGPT · Priya' },
  at,
  summary,
  then,
  now,
  changed: then !== now,
});

/** What POST .../preview answers; override what a test needs. */
const previewResponse = (overrides: Record<string, unknown> = {}) => ({
  action_id: 'gmail.forward',
  agent_key: CHATGPT,
  window: 50,
  evaluated: 3,
  skipped_without_snapshot: 0,
  counts: { changed: 2, unchanged: 1, changes: [{ from: 'ALLOW', to: 'ASK', count: 2 }] },
  calls: [
    wireCall('c3', '2026-11-16T15:00:00.000Z', 'ALLOW', 'ASK', 'Forward to 1 recipient at evil-payments.com'),
    wireCall(
      'c2',
      '2026-11-16T14:00:00.000Z',
      'ALLOW',
      'ASK',
      'Forward to 2 recipients at evil-payments.com, acme.com',
    ),
    wireCall('c1', '2026-11-16T13:00:00.000Z', 'ALLOW', 'ALLOW', 'Forward to 1 recipient at acme.com'),
  ],
  limits: LIMITS,
  ...overrides,
});

const PREVIEW = `POST /v1/dashboard/rules/${CHATGPT}/gmail.forward/preview`;

const setup = (routes: Parameters<typeof stubFetch>[0] = {}, canEdit = true) =>
  stubFetch({
    'GET /v1/dashboard/rules': () => json(200, rulesResponse({ canEdit })),
    'GET /v1/dashboard/connections': () => json(200, { connections: [] }),
    [PREVIEW]: () => json(200, previewResponse()),
    ...routes,
  });

const previews = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'POST');

async function openChatGptGmail() {
  render(
    <MemoryRouter initialEntries={[`/permissions#agent-${CHATGPT}`]}>
      <ToastProvider>
        <PermissionsPage />
      </ToastProvider>
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Open Gmail details' }));
  return screen.findByRole('dialog', { name: 'Gmail' });
}

const askFirst = (panel: HTMLElement) =>
  within(panel).getByRole('switch', { name: 'ChatGPT · Priya · Gmail · Forward an email: ask first' });

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('rule preview in the connector panel', () => {
  it('asks nothing while nothing changed, then sends the changed rule (one POST, with the CSRF header)', async () => {
    const { calls } = setup();
    const panel = await openChatGptGmail();
    expect(within(panel).getByRole('region', { name: 'Preview against recent calls' })).toHaveTextContent(
      'Change something above',
    );
    expect(previews(calls)).toEqual([]);

    await userEvent.click(askFirst(panel));

    await waitFor(() => expect(previews(calls)).toHaveLength(1));
    expect(previews(calls)[0]).toMatchObject({
      path: `/v1/dashboard/rules/${CHATGPT}/gmail.forward/preview`,
      body: { effect: 'ASK', conditions: [EXTERNAL_ASK] },
      headers: expect.objectContaining({ 'x-csrf-token': 'csrf-token' }),
    });
    // A preview is not a save.
    expect(calls.filter((call) => call.method === 'PATCH' || call.method === 'PUT')).toEqual([]);
  });

  it('leads with how many of the last calls would have gone differently, then lists them', async () => {
    setup();
    const panel = await openChatGptGmail();
    await userEvent.click(askFirst(panel));

    expect(
      await within(panel).findByText('With this change, 2 of the last 3 calls would have been decided differently.'),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText('2 requests to forward an email that were allowed would now need approval.'),
    ).toBeInTheDocument();
    const list = within(panel).getByRole('list', { name: 'Calls that would change' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      expect.stringContaining('Forward to 1 recipient at evil-payments.com'),
      expect.stringContaining('Forward to 2 recipients at evil-payments.com, acme.com'),
    ]);
    expect(within(panel).getByText("What this preview can't tell you")).toBeInTheDocument();
  });

  it('says so when nothing would change', async () => {
    setup({
      [PREVIEW]: () => json(200, previewResponse({ counts: { changed: 0, unchanged: 3, changes: [] }, calls: [] })),
    });
    const panel = await openChatGptGmail();
    await userEvent.click(askFirst(panel));
    expect(
      await within(panel).findByText('With this change, none of the last 3 calls would have been decided differently.'),
    ).toBeInTheDocument();
  });

  it('says so when there are no calls to check yet', async () => {
    setup({
      [PREVIEW]: () =>
        json(200, previewResponse({ evaluated: 0, counts: { changed: 0, unchanged: 0, changes: [] }, calls: [] })),
    });
    const panel = await openChatGptGmail();
    await userEvent.click(askFirst(panel));
    expect(await within(panel).findByText('No recent calls to check yet.')).toBeInTheDocument();
  });

  it('shows the error, takes the earlier answer away, and tries again', async () => {
    let fail = false;
    const answer = () => (fail ? apiError(500, 'internal', 'Preview failed.') : json(200, previewResponse()));
    const { calls } = setup({
      [PREVIEW]: answer,
      [`POST /v1/dashboard/rules/${CHATGPT}/gmail.search_messages/preview`]: answer,
    });
    const panel = await openChatGptGmail();
    await userEvent.click(askFirst(panel));
    expect(await within(panel).findByTestId('preview-result')).toBeInTheDocument();

    fail = true;
    // Back and forth again: a new edit, a new run, which fails.
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Search email' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Could not run the preview: Preview failed.');
    expect(within(panel).queryByTestId('preview-result')).toBeNull();

    fail = false;
    const before = previews(calls).length;
    await userEvent.click(within(panel).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(previews(calls).length).toBeGreaterThan(before));
    expect(await within(panel).findByTestId('preview-result')).toBeInTheDocument();
  });

  it('does not preview a reset, and a viewer panel asks nothing (negative cases)', async () => {
    const { calls } = setup();
    const panel = await openChatGptGmail();
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Reset Forward an email to the workspace default' }),
    );
    expect(within(panel).getByRole('region', { name: 'Preview against recent calls' })).toHaveTextContent(
      'Resetting to the workspace default has no preview',
    );
    // Give the debounce time to fire, had it been armed.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(previews(calls)).toEqual([]);
  });

  it('shows no preview in a view-only panel', async () => {
    const { calls } = setup({}, false);
    const panel = await openChatGptGmail();
    expect(within(panel).queryByRole('region', { name: 'Preview against recent calls' })).toBeNull();
    expect(previews(calls)).toEqual([]);
  });
});
