// The connector panel edits one action at a time: its own Allow / Ask / Block, its own conditions,
// and the presets of its own facts. The three scenarios the panel exists for, against a stubbed
// gateway that serves GitHub the way the real one does:
//   1. Gmail search Allow with a search-text condition, full-message reads Ask.
//   2. "Only these repos" on github.get_file, though other GitHub Read actions lack the repo fact.
//   3. "Ask before targeting the default branch" on github.create_pull_request, not on issues.
// Every save is one PATCH to the scope on screen, keyed by action id.
// Negative cases: a preset is never offered on an action without its fact, a copy never reaches an
// action without the fact (even if the admin tries), and copying keeps the target's other conditions.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { CHATGPT, OPENCLAW, rulesWithGithubPresets } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

const saved = () => json(200, { agent_key: '*', saved: [], reset: [], unchanged: [] });

function setup(response = rulesWithGithubPresets()) {
  return stubFetch({
    'GET /v1/dashboard/rules': () => json(200, response),
    'GET /v1/dashboard/connections': () => json(200, { connections: [] }),
    'PATCH /v1/dashboard/rules/*': saved,
    [`PATCH /v1/dashboard/rules/${CHATGPT}`]: saved,
    [`PATCH /v1/dashboard/rules/${OPENCLAW}`]: saved,
  });
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/permissions']}>
      <ToastProvider>
        <PermissionsPage />
      </ToastProvider>
    </MemoryRouter>,
  );

const writes = (calls: RecordedCall[]) => calls.filter((call) => call.method === 'PATCH');

async function chooseAgent(name: string) {
  const select = await screen.findByRole('combobox', { name: 'Agent' });
  await userEvent.selectOptions(select, within(select).getByRole('option', { name }));
}

async function openPanel(tool: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Open ${tool} details` }));
  return screen.findByRole('dialog', { name: tool });
}

const action = (panel: HTMLElement, id: string) => panel.querySelector<HTMLElement>(`[data-action="${id}"]`)!;

// Each test clicks and types through a whole scenario; under the full suite that can pass 5 s.
vi.setConfig({ testTimeout: 20_000 });

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('scenario 1: Gmail search Allow with a search condition, full-message reads Ask', () => {
  it('sets each Read action on its own, puts the condition on search only, and saves one PATCH for the agent', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');
    const panel = await openPanel('Gmail');

    // Read an email has no fields, so it is offered no condition and no preset.
    const read = action(panel, 'gmail.get_message');
    expect(within(read).queryByRole('button', { name: /Add a condition/ })).toBeNull();
    await userEvent.click(
      within(read).getByRole('switch', { name: 'ChatGPT · Priya · Gmail · Read an email: ask first' }),
    );

    const search = action(panel, 'gmail.search_messages');
    await userEvent.click(within(search).getByRole('button', { name: 'Add a condition to Search email' }));
    await userEvent.selectOptions(within(search).getByRole('combobox', { name: 'Condition 1: what happens' }), 'block');
    await userEvent.type(within(search).getByRole('textbox', { name: 'Condition 1: value' }), 'password');
    await userEvent.click(within(search).getByRole('button', { name: 'Add condition' }));
    expect(within(search).getByText('Block when search text contains “password”')).toBeInTheDocument();
    // Search stays Allow: ticked, Ask first off.
    expect(within(search).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Search email' })).toBeChecked();
    expect(within(search).getByRole('switch', { name: /Search email: ask first/ })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    // The condition went to search only.
    expect(within(read).queryByText(/password/)).toBeNull();

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({ path: `/v1/dashboard/rules/${CHATGPT}` });
    expect(writes(calls)[0].body).toEqual({
      changes: [
        {
          action_id: 'gmail.search_messages',
          effect: 'ALLOW',
          conditions: [{ field: 'args.query', operator: 'contains', value: 'password', effect: 'BLOCK' }],
        },
        { action_id: 'gmail.get_message', effect: 'ASK', conditions: [] },
      ],
    });
  });

  it('shows the saved settings again after a reload', async () => {
    setup(
      rulesWithGithubPresets({
        [`${CHATGPT} gmail.search_messages`]: {
          effect: 'ALLOW',
          source: 'cell',
          conditions: [{ field: 'args.query', operator: 'contains', value: 'password', effect: 'BLOCK' }],
        },
        [`${CHATGPT} gmail.get_message`]: { effect: 'ASK', source: 'cell' },
      }),
    );
    renderPage();
    await chooseAgent('ChatGPT · Priya');
    // Allow and Ask under one verb: the overview says Mixed, in words and to assistive technology.
    const cell = await screen.findByRole('checkbox', { name: /^ChatGPT · Priya · Gmail · Read: mixed/ });
    expect(cell).toHaveAttribute('aria-checked', 'mixed');
    expect(within(cell).getByText('Mixed')).toBeInTheDocument();

    const panel = await openPanel('Gmail');
    const search = action(panel, 'gmail.search_messages');
    expect(within(search).getByText('Block when search text contains “password”')).toBeInTheDocument();
    expect(within(search).getByRole('switch', { name: /Search email: ask first/ })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(
      within(action(panel, 'gmail.get_message')).getByRole('switch', { name: /Read an email: ask first/ }),
    ).toHaveAttribute('aria-checked', 'true');
  });
});

describe('scenario 2: Only these repos on github.get_file', () => {
  it('offers the preset only on actions with the repo fact, and saves it on get_file alone', async () => {
    const { calls } = setup();
    renderPage();
    const panel = await openPanel('GitHub');

    // Negative: Read actions without the repo fact get no preset and no condition builder.
    for (const id of ['github.list_repos', 'github.search_issues']) {
      expect(within(action(panel, id)).queryByRole('button', { name: /Only these repos/ })).toBeNull();
      expect(within(action(panel, id)).queryByRole('button', { name: /Add a condition/ })).toBeNull();
    }

    const getFile = action(panel, 'github.get_file');
    await userEvent.click(within(getFile).getByRole('button', { name: 'Add preset to Read a file: Only these repos' }));
    // The builder opens on the preset's row: the repository, "is not one of", Block.
    expect(within(getFile).getByRole('combobox', { name: 'Condition 1: what happens' })).toHaveValue('block');
    expect(within(getFile).getByRole('combobox', { name: 'Condition 1: how to compare' })).toHaveValue('not_in');
    await userEvent.type(within(getFile).getByRole('textbox', { name: 'Condition 1: value' }), 'Acme/Web/{Enter}');
    // Shown as it is saved, so the chip is what the rule matches.
    expect(within(getFile).getByText('acme/web')).toBeInTheDocument();
    await userEvent.click(within(getFile).getByRole('button', { name: 'Add condition' }));
    expect(within(getFile).getByText('Can only use acme/web')).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({ path: '/v1/dashboard/rules/*' });
    expect(writes(calls)[0].body).toEqual({
      changes: [
        {
          action_id: 'github.get_file',
          effect: 'ALLOW',
          conditions: [{ field: 'derived.repo', operator: 'not_in', value: ['acme/web'], effect: 'BLOCK' }],
        },
      ],
    });
  });

  it('copies a condition only as an explicit step that names each action, never to one without the fact, keeping its other conditions', async () => {
    const titleCondition = { field: 'args.title', operator: 'contains', value: 'wip', effect: 'BLOCK' as const };
    const onlyWeb = { field: 'derived.repo', operator: 'not_in', value: ['acme/web'], effect: 'BLOCK' as const };
    const { calls } = setup(
      rulesWithGithubPresets({
        ['* github.get_file']: { effect: 'ALLOW', conditions: [onlyWeb] },
        ['* github.create_issue']: { effect: 'ASK', conditions: [titleCondition] },
      }),
    );
    renderPage();
    const panel = await openPanel('GitHub');

    await userEvent.click(
      within(action(panel, 'github.get_file')).getByRole('button', {
        name: 'Copy condition from Read a file to other actions: Can only use acme/web',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Copy a condition to other GitHub actions' });
    // Every other action is listed with what would happen to it.
    const target = (id: string) => dialog.querySelector<HTMLElement>(`[data-copy-target="${id}"]`)!;
    for (const id of ['github.list_repos', 'github.search_issues']) {
      expect(within(target(id)).getByRole('checkbox')).toBeDisabled();
      expect(target(id)).toHaveTextContent('has no “Repository (owner/name)” to check');
    }
    expect(target('github.create_issue')).toHaveTextContent('Adds it and keeps its condition.');
    expect(target('github.create_pull_request')).toHaveTextContent('Adds it as its first condition.');
    expect(within(dialog).getByRole('button', { name: 'Add' })).toBeDisabled();

    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Copy to Open an issue' }));
    expect(dialog).toHaveTextContent('Changes 1 action: Open an issue.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add to 1 action' }));

    const issue = action(panel, 'github.create_issue');
    expect(within(issue).getByText('Can only use acme/web')).toBeInTheDocument();
    expect(within(issue).getByText('Block when title contains “wip”')).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({
      changes: [{ action_id: 'github.create_issue', effect: 'ASK', conditions: [titleCondition, onlyWeb] }],
    });
  });
});

describe('scenario 3: Ask before targeting the default branch on github.create_pull_request', () => {
  it('adds the Ask condition to pull requests only, with a label that says Ask', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('OpenClaw · Sam');
    const panel = await openPanel('GitHub');

    // Opening an issue has no branch, so it is not offered the preset.
    expect(within(action(panel, 'github.create_issue')).queryByRole('button', { name: /default branch/ })).toBeNull();
    const pr = action(panel, 'github.create_pull_request');
    const button = within(pr).getByRole('button', {
      name: 'Add preset to Open a pull request: Ask before targeting the default branch',
    });
    expect(button).toHaveTextContent('Ask before targeting the default branch');
    expect(button).not.toHaveTextContent(/Never|Block/);
    await userEvent.click(button);
    expect(
      within(pr).getByText('Will ask you before opening a pull request into a default branch'),
    ).toBeInTheDocument();
    // Added once: the button is spent.
    expect(button).toBeDisabled();

    // Pull requests become Allow for this agent; the condition still asks on the default branch.
    await userEvent.click(within(pr).getByRole('switch', { name: /Open a pull request: ask first/ }));

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({ path: `/v1/dashboard/rules/${OPENCLAW}` });
    expect(writes(calls)[0].body).toEqual({
      changes: [
        {
          action_id: 'github.create_pull_request',
          effect: 'ALLOW',
          conditions: [{ field: 'derived.is_default_branch', operator: 'equals', value: true, effect: 'ASK' }],
        },
      ],
    });
  });
});

describe('bulk edits from the overview', () => {
  it('names each action a verb cell changes, keeps their conditions, and saves nothing until applied', async () => {
    const onlyWeb = { field: 'derived.repo', operator: 'not_in', value: ['acme/web'], effect: 'BLOCK' as const };
    const { calls } = setup(
      rulesWithGithubPresets({ ['* github.create_issue']: { effect: 'BLOCK', conditions: [onlyWeb] } }),
    );
    renderPage();

    // Create is mixed: issues off, pull requests ask first.
    const create = await screen.findByRole('checkbox', { name: /^Workspace default · GitHub · Create:/ });
    expect(create).toHaveAttribute('aria-checked', 'mixed');
    await userEvent.click(create);
    const dialog = await screen.findByRole('dialog');
    expect(
      within(within(dialog).getByTestId('confirm-affected'))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Open an issue: Off → Allowed, keeps 1 condition']);
    expect(writes(calls)).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({
      changes: [{ action_id: 'github.create_issue', effect: 'ALLOW', conditions: [onlyWeb] }],
    });
  });
});
