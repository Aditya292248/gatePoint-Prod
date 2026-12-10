// The Permissions page against a stubbed gateway: one agent (or the workspace default) at a time,
// one row per connector, a checkbox cell per verb that rolls up the actions under it, and a side
// panel per connector. Every save is one PATCH /v1/dashboard/rules/:agentKey (with the CSRF header)
// to exactly the scope on screen. Negative cases: editing an agent never writes to "*" and editing
// the workspace default never writes to an agent, a custom (JSON) cell is read-only, a viewer
// cannot change anything, a risky change waits for a confirmation, and a failed save puts the
// table back to what the gateway has.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch, type RecordedCall } from '../../../test/fetchStub';
import { CHATGPT, EXTERNAL_ASK, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

type Response = ReturnType<typeof rulesResponse>;

const saved = () => json(200, { agent_key: '*', saved: [], reset: [], unchanged: [] });

const gmailConnection = {
  id: 'conn-1',
  connector_id: 'gmail',
  user_id: 'u1',
  user_email: 'admin@acme.com',
  external_email: 'admin@acme.com',
  granted_scopes: [],
  status: 'ACTIVE',
  last_error: null,
  created_at: '2026-11-01T00:00:00.000Z',
  last_used_at: null,
};

function setup(response: Response = rulesResponse(), routes: Parameters<typeof stubFetch>[0] = {}) {
  return stubFetch({
    'GET /v1/dashboard/rules': () => json(200, response),
    'GET /v1/dashboard/connections': () => json(200, { connections: [gmailConnection] }),
    'PATCH /v1/dashboard/rules/*': saved,
    [`PATCH /v1/dashboard/rules/${CHATGPT}`]: saved,
    [`PATCH /v1/dashboard/rules/${OPENCLAW}`]: saved,
    ...routes,
  });
}

const renderPage = (path = '/permissions') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <PermissionsPage />
      </ToastProvider>
    </MemoryRouter>,
  );

const writes = (calls: RecordedCall[]) => calls.filter((call) => call.method !== 'GET' && call.method !== 'POST');

const cell = (name: string) => screen.findByRole('checkbox', { name: new RegExp(`^${escape(name)}:`) });
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function chooseAgent(name: string) {
  const select = await screen.findByRole('combobox', { name: 'Agent' });
  const option = within(select).getByRole('option', { name });
  await userEvent.selectOptions(select, option);
}

async function openPanel(tool: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Open ${tool} details` }));
  return screen.findByRole('dialog', { name: tool });
}

/** A bulk change waits for a confirmation that names every action it changes; Apply saves it. */
async function applyBulk(expected?: string[]) {
  const dialog = await screen.findByRole('dialog');
  const list = within(dialog).getByTestId('confirm-affected');
  if (expected)
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(expected);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
}

const wire = (decision: 'ALLOW' | 'ASK' | 'BLOCK', conditions: unknown[] = []) => ({ effect: decision, conditions });

/** The two-connector grid with GitHub's id and name replaced, to show a connector the fixture lacks. */
function withGithubAs(id: string, name: string): Response {
  const response = rulesResponse({ withGithub: true });
  response.connectors[1] = { ...response.connectors[1], id, name };
  for (const action of response.actions) if (action.connector_id === 'github') action.connector_id = id;
  return response;
}

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('PermissionsPage overview', () => {
  it('shows one row per connector and one checkbox column per verb, for the workspace default', async () => {
    setup(rulesResponse({ withGithub: true }));
    renderPage();

    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Connector', 'Read', 'Create', 'Update', 'Send / Share', 'Delete', 'Actions']);
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((th) => th.textContent),
    ).toEqual(['GmailConnected', 'GitHubNot connected']);
    expect(screen.getByText('Editing the workspace default')).toBeInTheDocument();

    // Roll-ups: all allowed, all ask (·N for conditions comes later), off, and "–" with no actions.
    expect(await cell('Workspace default · Gmail · Read')).toHaveAttribute('aria-checked', 'true');
    expect(await cell('Workspace default · Gmail · Read')).toHaveAccessibleName(
      'Workspace default · Gmail · Read: allowed',
    );
    expect(await cell('Workspace default · Gmail · Send / Share')).toHaveAccessibleName(
      'Workspace default · Gmail · Send / Share: ask first',
    );
    expect(await cell('Workspace default · GitHub · Delete')).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('checkbox', { name: /Gmail · Update/ })).toBeNull();
    expect(screen.getByText('Gmail has no Update actions')).toBeInTheDocument();
    // Status is in words, not only color.
    expect(within(await cell('Workspace default · GitHub · Delete')).getByText('Off')).toBeInTheDocument();
    expect(within(await cell('Workspace default · Gmail · Send / Share')).getByText('Ask')).toBeInTheDocument();
    expect(screen.getByTestId('agent-summary')).toHaveTextContent(/^By default, an agent can search email/);
  });

  it('shows mixed cells, condition counts, and which values an agent takes from the default', async () => {
    setup(
      rulesResponse({
        cells: { [`${OPENCLAW} gmail.get_message`]: { effect: 'BLOCK', source: 'cell' } },
      }),
    );
    renderPage();
    await chooseAgent('OpenClaw · Sam');

    const read = await cell('OpenClaw · Sam · Gmail · Read');
    expect(read).toHaveAttribute('aria-checked', 'mixed');
    expect(read).toHaveAccessibleName('OpenClaw · Sam · Gmail · Read: mixed, partly set for this agent');
    expect(await cell('OpenClaw · Sam · Gmail · Send / Share')).toHaveAccessibleName(
      'OpenClaw · Sam · Gmail · Send / Share: ask first, from the workspace default',
    );
    expect(within(await cell('OpenClaw · Sam · Gmail · Send / Share')).getByText('default')).toBeInTheDocument();

    await chooseAgent('ChatGPT · Priya');
    const send = await cell('ChatGPT · Priya · Gmail · Send / Share');
    expect(send).toHaveAccessibleName(
      'ChatGPT · Priya · Gmail · Send / Share: allowed, set for this agent, 1 condition',
    );
    expect(within(send).getByTestId('condition-count')).toHaveTextContent('·1');
    expect(screen.getByTestId('scope-note')).toHaveTextContent('Changes save for ChatGPT · Priya only.');
  });

  it('selects the agent a link from the Agents page names', async () => {
    setup();
    renderPage(`/permissions#agent-${OPENCLAW}`);
    expect(await screen.findByRole('combobox', { name: 'Agent' })).toHaveValue(OPENCLAW);
    expect(screen.getByText('Editing OpenClaw · Sam only')).toBeInTheDocument();
  });

  it("opens the connector a tool's page links to", async () => {
    setup();
    renderPage('/permissions?tool=gmail&verb=send');
    expect(await screen.findByRole('dialog', { name: 'Gmail' })).toBeInTheDocument();
  });

  it('opens nothing for a tool link this gateway does not have (negative case)', async () => {
    setup();
    renderPage('/permissions?tool=nope&verb=send');
    await screen.findByRole('combobox', { name: 'Agent' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('PermissionsPage saving', () => {
  it('clicking a cell sets every action under the verb in one PATCH, with the CSRF header', async () => {
    const { calls } = setup();
    renderPage();

    await userEvent.click(await cell('Workspace default · Gmail · Read'));
    // Two actions change, so it is a bulk edit: nothing is saved until the admin sees both and applies.
    expect(writes(calls)).toHaveLength(0);
    await applyBulk(['Search email: Allowed → Off', 'Read an email: Allowed → Off']);

    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    const [patch] = writes(calls);
    expect(patch).toMatchObject({ method: 'PATCH', path: '/v1/dashboard/rules/*' });
    expect(patch.headers['x-csrf-token']).toBe('csrf-token');
    expect(patch.body).toEqual({
      changes: [
        { action_id: 'gmail.search_messages', ...wire('BLOCK') },
        { action_id: 'gmail.get_message', ...wire('BLOCK') },
      ],
    });
    expect(await screen.findByText('All changes saved.')).toBeInTheDocument();
  });

  it("negative case: editing an agent never writes to '*', and editing the default never writes to an agent", async () => {
    const { calls } = setup();
    renderPage();

    await chooseAgent('OpenClaw · Sam');
    await userEvent.click(await cell('OpenClaw · Sam · Gmail · Read'));
    await applyBulk();
    await waitFor(() => expect(writes(calls)).toHaveLength(1));

    await chooseAgent('All agents (workspace default)');
    await userEvent.click(await cell('Workspace default · Gmail · Send / Share'));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));

    // Through the panel too.
    await chooseAgent('ChatGPT · Priya');
    const panel = await openPanel('Gmail');
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Search email' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(3));

    expect(writes(calls).map((call) => `${call.method} ${call.path}`)).toEqual([
      `PATCH /v1/dashboard/rules/${OPENCLAW}`,
      'PATCH /v1/dashboard/rules/*',
      `PATCH /v1/dashboard/rules/${CHATGPT}`,
    ]);
    // The agent's batch names only that agent's actions; nothing in it addresses another row.
    expect(writes(calls)[0].body).toEqual({
      changes: [
        { action_id: 'gmail.search_messages', ...wire('BLOCK') },
        { action_id: 'gmail.get_message', ...wire('BLOCK') },
      ],
    });
    expect(writes(calls)[2].body).toEqual({ changes: [{ action_id: 'gmail.search_messages', ...wire('BLOCK') }] });
  });

  it("turning a cell on keeps each action's conditions", async () => {
    const blockExternal = { ...EXTERNAL_ASK, effect: 'BLOCK' as const };
    const { calls } = setup(
      rulesResponse({
        cells: { [`${CHATGPT} gmail.forward`]: { effect: 'BLOCK', source: 'cell', conditions: [blockExternal] } },
      }),
    );
    renderPage();
    await chooseAgent('ChatGPT · Priya');

    await userEvent.click(await cell('ChatGPT · Priya · Gmail · Send / Share'));

    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    // Send / Share turns on with Ask first; the Block condition is sent back exactly.
    expect(writes(calls)[0].body).toEqual({
      changes: [{ action_id: 'gmail.forward', ...wire('ASK', [blockExternal]) }],
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before a change would remove a condition, and sends nothing when cancelled', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');

    await userEvent.click(await cell('ChatGPT · Priya · Gmail · Send / Share'));
    const dialog = await screen.findByRole('dialog', { name: 'Change Gmail · Send / Share for ChatGPT · Priya?' });
    expect(dialog).toHaveTextContent(
      'Removes the condition “Ask for approval when any recipient is outside my organization” from forward an email',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(writes(calls)).toHaveLength(0);

    await userEvent.click(await cell('ChatGPT · Priya · Gmail · Send / Share'));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'gmail.forward', ...wire('BLOCK') }] });
  });

  it('asks before changing a mixed cell', async () => {
    const { calls } = setup(rulesResponse({ cells: { [`* gmail.get_message`]: { effect: 'BLOCK', source: 'cell' } } }));
    renderPage();

    await userEvent.click(await cell('Workspace default · Gmail · Read'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      'Gmail · Read is set differently per action (Search email: Allowed, Read an email: Off)',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'gmail.get_message', ...wire('ALLOW') }] });
  });

  it('resets an agent to the workspace default, from the row and with Delete on a cell', async () => {
    const { calls } = setup();
    renderPage();

    // The workspace default has nothing to reset to.
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reset Gmail/ })).toBeNull();

    await chooseAgent('ChatGPT · Priya');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reset Gmail to the workspace default for ChatGPT · Priya' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Reset Gmail for ChatGPT · Priya?' });
    expect(dialog).toHaveTextContent("Removes ChatGPT · Priya's own condition");
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({
      path: `/v1/dashboard/rules/${CHATGPT}`,
      body: { changes: [{ action_id: 'gmail.forward', reset: true }] },
    });

    // Delete on a cell does the same for that verb.
    const send = await cell('ChatGPT · Priya · Gmail · Send / Share');
    send.focus();
    await userEvent.keyboard('{Delete}');
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(writes(calls)[1].body).toEqual({ changes: [{ action_id: 'gmail.forward', reset: true }] });
  });

  it('turning on a delete-tier action states the consequence and waits for a confirmation', async () => {
    const { calls } = setup(rulesResponse({ withGithub: true }));
    renderPage();

    await userEvent.click(await cell('Workspace default · GitHub · Delete'));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(
      "Every agent that follows the workspace default will be able to delete a branch once you approve each request. Deleting can't be undone.",
    );
    expect(writes(calls)).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'github.delete_branch', ...wire('ASK') }] });
  });

  it('applies a preset as one PATCH for the whole row, never a loop of saves', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');

    const preset = screen.getByRole('combobox', { name: 'Preset for ChatGPT · Priya' });
    expect(preset).toHaveValue('custom');
    await userEvent.selectOptions(preset, 'assistant');
    const dialog = await screen.findByRole('dialog', { name: 'Apply Assistant to ChatGPT · Priya?' });
    expect(dialog).toHaveTextContent('Read and Create are on. Update and Send / Share ask first. Delete is off.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0]).toMatchObject({ method: 'PATCH', path: `/v1/dashboard/rules/${CHATGPT}` });
    expect(writes(calls)[0].body).toEqual({
      changes: [
        { action_id: 'gmail.search_messages', ...wire('ALLOW') },
        { action_id: 'gmail.get_message', ...wire('ALLOW') },
        { action_id: 'gmail.create_draft', ...wire('ALLOW') },
        // Ask first now, and its condition is kept.
        { action_id: 'gmail.forward', ...wire('ASK', [EXTERNAL_ASK]) },
      ],
    });
  });

  it('shows the error and puts the table back when the gateway refuses a save', async () => {
    let refused = false;
    setup(rulesResponse(), {
      'PATCH /v1/dashboard/rules/*': () => {
        refused = true;
        return apiError(409, 'conflict', 'This cell was saved concurrently. Reload and try again.');
      },
    });
    renderPage();

    await userEvent.click(await cell('Workspace default · Gmail · Read'));
    await applyBulk();

    expect(await screen.findByText('This cell was saved concurrently. Reload and try again.')).toBeInTheDocument();
    expect(refused).toBe(true);
    expect(await screen.findByText('The last change was not saved.')).toBeInTheDocument();
    await waitFor(async () =>
      expect(await cell('Workspace default · Gmail · Read')).toHaveAttribute('aria-checked', 'true'),
    );
  });
});

describe('PermissionsPage side panel', () => {
  it('maps the Ask first switch to ASK and keeps the conditions', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');

    const panel = await openPanel('Gmail');
    expect(within(panel).getByTestId('panel-scope')).toHaveTextContent('Editing: ChatGPT · Priya only');
    const forward = within(panel).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Forward an email' });
    expect(forward).toBeChecked();
    const ask = within(panel).getByRole('switch', { name: 'ChatGPT · Priya · Gmail · Forward an email: ask first' });
    expect(ask).toHaveAttribute('aria-checked', 'false');
    expect(
      within(panel).getByText('Ask for approval when any recipient is outside my organization'),
    ).toBeInTheDocument();

    await userEvent.click(ask);
    expect(ask).toHaveAttribute('aria-checked', 'true');
    // Unticking hides Ask first: an action that can't run has nothing to ask about.
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Read an email' }));
    expect(within(panel).queryByRole('switch', { name: /Read an email: ask first/ })).toBeNull();

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({
      changes: [
        { action_id: 'gmail.get_message', ...wire('BLOCK') },
        { action_id: 'gmail.forward', ...wire('ASK', [EXTERNAL_ASK]) },
      ],
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Gmail' })).toBeNull());
  });

  it('asks before turning Ask first off for a send/share action', async () => {
    const { calls } = setup();
    renderPage();
    const panel = await openPanel('Gmail');
    const ask = within(panel).getByRole('switch', { name: 'Workspace default · Gmail · Forward an email: ask first' });

    await userEvent.click(ask);
    let confirm = await screen.findByRole('dialog', { name: 'Confirm this change' });
    expect(confirm).toHaveTextContent(
      'Every agent that follows the workspace default will forward an email without asking you first.',
    );
    await userEvent.click(within(confirm).getByRole('button', { name: 'Keep it as it was' }));
    expect(ask).toHaveAttribute('aria-checked', 'true');

    await userEvent.click(ask);
    confirm = await screen.findByRole('dialog', { name: 'Confirm this change' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Yes, change it' }));
    expect(ask).toHaveAttribute('aria-checked', 'false');

    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'gmail.forward', ...wire('ALLOW') }] });
  });

  it('ticking a delete-tier action in the panel waits for a confirmation', async () => {
    setup(rulesResponse({ withGithub: true }));
    renderPage();
    const panel = await openPanel('GitHub');
    const del = within(panel).getByRole('checkbox', { name: 'Workspace default · GitHub · Delete a branch' });

    await userEvent.click(del);
    const confirm = await screen.findByRole('dialog', { name: 'Confirm this change' });
    expect(confirm).toHaveTextContent('will be able to delete a branch once you approve each request');
    expect(del).not.toBeChecked();
    await userEvent.click(within(confirm).getByRole('button', { name: 'Yes, change it' }));
    expect(del).toBeChecked();
    expect(
      within(panel).getByRole('switch', { name: 'Workspace default · GitHub · Delete a branch: ask first' }),
    ).toHaveAttribute('aria-checked', 'true');
  });

  it('adds and removes conditions with the condition builder', async () => {
    const { calls } = setup();
    renderPage();
    const panel = await openPanel('Gmail');

    await userEvent.click(within(panel).getByRole('button', { name: 'Add a condition to Create a draft' }));
    // The draft asks first, so a new row starts one step stricter: Block.
    expect(within(panel).getByRole('combobox', { name: 'Condition 1: what happens' })).toHaveValue('block');
    await userEvent.click(within(panel).getByRole('button', { name: 'Add condition' }));
    const chip = 'Block when any recipient is outside my organization';
    expect(within(panel).getByText(chip)).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole('button', { name: `Remove condition from Create a draft: ${chip}` }));
    expect(within(panel).queryByText(chip)).toBeNull();

    await userEvent.click(within(panel).getByRole('button', { name: 'Add a condition to Create a draft' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Add condition' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({
      changes: [{ action_id: 'gmail.create_draft', ...wire('ASK', [{ ...EXTERNAL_ASK, effect: 'BLOCK' }]) }],
    });
  });

  it("resets an agent's action to the default from the panel, after saying which condition goes", async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');
    const panel = await openPanel('Gmail');

    await userEvent.click(
      within(panel).getByRole('button', { name: 'Reset Forward an email to the workspace default' }),
    );
    const forwardRow = panel.querySelector<HTMLElement>('[data-action="gmail.forward"]')!;
    expect(within(forwardRow).getByText('On, asks first · default')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Save' }));
    const confirm = await screen.findByRole('dialog', { name: 'Save these changes?' });
    expect(confirm).toHaveTextContent(
      'Resetting Forward an email removes the condition “Ask for approval when any recipient is outside my organization”.',
    );
    await userEvent.click(within(confirm).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'gmail.forward', reset: true }] });
  });

  it('shows a plain-English summary of the draft', async () => {
    setup();
    renderPage();
    await chooseAgent('ChatGPT · Priya');
    const panel = await openPanel('Gmail');
    expect(
      within(panel).getByText(
        'ChatGPT · Priya can search email, read an email and forward an email, and will ask you before it can create a draft and forward an email when any recipient is outside my organization.',
      ),
    ).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'ChatGPT · Priya · Gmail · Forward an email' }));
    expect(within(panel).getByText(/and can't send or share anything\.$/)).toBeInTheDocument();
  });
});

describe('PermissionsPage read-only cases', () => {
  it('keeps custom (JSON) cells read-only', async () => {
    const { calls } = setup();
    renderPage();
    await chooseAgent('OpenClaw · Sam');

    const create = await cell('OpenClaw · Sam · Gmail · Create');
    expect(create).toHaveAttribute('aria-readonly', 'true');
    expect(create).toHaveAccessibleName(/custom JSON policy, read-only/);
    await userEvent.click(create);
    expect(await screen.findByText(/custom JSON policy, which this page cannot change/)).toBeInTheDocument();
    expect(writes(calls)).toHaveLength(0);

    const panel = await openPanel('Gmail');
    expect(within(panel).getByRole('checkbox', { name: 'OpenClaw · Sam · Gmail · Create a draft' })).toBeDisabled();
    expect(within(panel).getByText('Custom JSON policy')).toBeInTheDocument();
  });

  it('shows a viewer everything read-only and saves nothing', async () => {
    const { calls } = setup(rulesResponse({ canEdit: false }));
    renderPage();

    expect(await screen.findByText('View only')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Preset/ })).toBeNull();
    const read = await cell('Workspace default · Gmail · Read');
    expect(read).toHaveAttribute('aria-readonly', 'true');
    await userEvent.click(read);
    expect(await screen.findByText('Only workspace admins can change rules.')).toBeInTheDocument();

    const panel = await openPanel('Gmail');
    expect(within(panel).getByRole('checkbox', { name: 'Workspace default · Gmail · Search email' })).toBeDisabled();
    expect(within(panel).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(writes(calls)).toHaveLength(0);
  });
});

describe('PermissionsPage keyboard', () => {
  it('moves with the arrow keys, toggles with Space, opens with Enter and closes with Esc', async () => {
    const { calls } = setup(rulesResponse({ withGithub: true }));
    renderPage();

    const read = await cell('Workspace default · Gmail · Read');
    // One cell is in the tab order at a time.
    expect(read).toHaveAttribute('tabindex', '0');
    expect(await cell('Workspace default · Gmail · Create')).toHaveAttribute('tabindex', '-1');
    read.focus();

    await userEvent.keyboard('{ArrowRight}');
    expect(await cell('Workspace default · Gmail · Create')).toHaveFocus();
    // Gmail has no Update action: the arrow skips to Send / Share.
    await userEvent.keyboard('{ArrowRight}');
    expect(await cell('Workspace default · Gmail · Send / Share')).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(await cell('Workspace default · GitHub · Send / Share')).toHaveFocus();

    await userEvent.keyboard(' ');
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls)[0].body).toEqual({ changes: [{ action_id: 'github.commit_file', ...wire('BLOCK') }] });

    await userEvent.keyboard('{Enter}');
    const panel = await screen.findByRole('dialog', { name: 'GitHub' });
    await waitFor(() =>
      expect(within(panel).getByRole('checkbox', { name: 'Workspace default · GitHub · Commit a file' })).toHaveFocus(),
    );
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await cell('Workspace default · GitHub · Send / Share')).toHaveFocus();
  });
});

describe('PermissionsPage states and filters', () => {
  it('shows loading, then an error with a retry', async () => {
    let fail = true;
    stubFetch({
      'GET /v1/dashboard/rules': () =>
        fail ? apiError(500, 'internal', 'The gateway is down.') : json(200, rulesResponse()),
      'GET /v1/dashboard/connections': () => json(200, { connections: [] }),
    });
    renderPage();

    expect(screen.getByLabelText('Loading the rules')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the rules: The gateway is down.");
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('says so when there are no connectors', async () => {
    setup({ ...rulesResponse(), connectors: [], actions: [], cells: [] });
    renderPage();
    expect(await screen.findByText('No connectors to set rules for yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Connections' })).toHaveAttribute('href', '/connections');
  });

  it("shows each connector's logo, named by the connector, in its row and its panel", async () => {
    setup(rulesResponse({ withGithub: true }));
    renderPage();

    const table = await screen.findByRole('table');
    for (const name of ['Gmail', 'GitHub']) {
      const logo = within(table).getByRole('img', { name });
      expect(logo.tagName).toBe('IMG');
      expect(logo.getAttribute('src')).toBeTruthy();
    }

    // In the panel the logo is decorative, so the drawer is still named by the connector alone.
    const panel = await openPanel('Gmail');
    expect(panel.querySelector('[data-logo="gmail"] img')).not.toBeNull();
  });

  it.each([
    ['slack', 'Slack'],
    ['outlook_mail', 'Outlook Mail'],
    ['outlook_calendar', 'Outlook Calendar'],
  ])('shows the logo for %s', async (id, name) => {
    setup(withGithubAs(id, name));
    renderPage();

    const table = await screen.findByRole('table');
    expect(within(table).getByRole('img', { name })).toHaveAttribute('src');
  });

  it('shows the line icon, not a broken image, for a connector with no logo', async () => {
    // A connector the dashboard has no logo for.
    setup(withGithubAs('acme-crm', 'Acme CRM'));
    renderPage();

    const table = await screen.findByRole('table');
    const row = table.querySelector('[data-tool-row="acme-crm"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('img')).toBeNull();
    expect(row!.querySelector('svg')).not.toBeNull();
    expect(within(table).queryByRole('img', { name: 'Acme CRM' })).toBeNull();
    expect(within(table).getByRole('img', { name: 'Gmail' })).toBeInTheDocument();
  });

  it('filters by text, by connection and by changes from the default', async () => {
    setup(rulesResponse({ withGithub: true }));
    renderPage();
    const rows = async () =>
      within(await screen.findByRole('table'))
        .getAllByRole('rowheader')
        .map((th) => th.textContent);

    await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter connectors and actions' }), 'branch');
    expect(await rows()).toEqual(['GitHubNot connected']);
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter connectors and actions' }));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Only connected' }));
    expect(await rows()).toEqual(['GmailConnected']);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Only connected' }));

    await chooseAgent('ChatGPT · Priya');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Only changed from default' }));
    expect(await rows()).toEqual(['GmailConnected']);

    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter connectors and actions' }), 'nothing like this');
    expect(await screen.findByText('No connectors match')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await rows()).toEqual(['GmailConnected', 'GitHubNot connected']);
  });
});
