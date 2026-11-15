// The Permissions page against a stubbed gateway: the grid shows GET /v1/dashboard/rules grouped by
// tool and verb, a cell change sends one PUT per action of its verb (with the CSRF header), an agent
// can follow All agents again (DELETE) or get its own rule (PUT), a custom cell is read-only, and an
// API error shows a toast. Negative case: a VIEWER cannot change a cell (the UI is disabled and the
// gateway's 403 is shown, with the grid back to what the gateway has).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { CHATGPT, EXTERNAL_ASK, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

const renderPage = () =>
  render(
    <MemoryRouter>
      <ToastProvider>
        <PermissionsPage />
      </ToastProvider>
    </MemoryRouter>,
  );

const cell = (name: RegExp) => screen.findByRole('button', { name });
const toast = () => screen.getByRole('status');
const ok = () => json(200, {});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('PermissionsPage', () => {
  it('shows the gateway grid as tools x verbs, one row per agent', async () => {
    stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Permissions' })).toBeInTheDocument();
    expect(screen.getByText('ChatGPT · Priya')).toBeInTheDocument();
    expect(screen.getByText('OpenClaw · Sam')).toBeInTheDocument();
    // Read covers gmail.search_messages and gmail.get_message, both ALLOW on the All agents row.
    expect(await cell(/^All agents, Gmail Read: Allow$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^All agents, Gmail Send \/ Share: Ask me$/ })).toBeInTheDocument();
    // ChatGPT's own forward rule, with its external-recipient condition.
    expect(
      screen.getByRole('button', { name: /^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition$/ }),
    ).toBeInTheDocument();
    // Agents without a rule of their own follow All agents.
    expect(
      screen.getByRole('button', { name: /^OpenClaw · Sam, Gmail Read: Allow, same as All agents$/ }),
    ).toBeInTheDocument();
    // Gmail has no update or delete actions yet.
    expect(screen.getByRole('button', { name: /^All agents, Gmail Delete: no actions yet$/ })).toBeInTheDocument();
    expect(screen.queryByText('Sample data')).toBeNull();
  });

  it('cycles a verb cell with Space: one PUT per action of the verb, with the CSRF header', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'PUT /v1/dashboard/rules/*/gmail.search_messages': ok,
      'PUT /v1/dashboard/rules/*/gmail.get_message': ok,
    });
    renderPage();

    (await cell(/^All agents, Gmail Read: Allow$/)).focus();
    await userEvent.keyboard(' ');

    await waitFor(() => expect(toast()).toHaveTextContent('Ask me · saved'));
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts.map((call) => call.path)).toEqual([
      '/v1/dashboard/rules/*/gmail.search_messages',
      '/v1/dashboard/rules/*/gmail.get_message',
    ]);
    for (const put of puts) {
      expect(put.body).toEqual({ effect: 'ASK', conditions: [] });
      expect(put.headers['x-csrf-token']).toBe('csrf-token');
    }
    // The grid reloads from the gateway after the save.
    await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
  });

  it('gives an agent its own rule, and drops it so the agent follows All agents again', async () => {
    const { calls, routes } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      [`PUT /v1/dashboard/rules/${OPENCLAW}/gmail.forward`]: ok,
      [`DELETE /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
    });
    renderPage();

    // Override: OpenClaw follows All agents (Ask me) for sending; give it Allow.
    await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Send \/ Share: Ask me, same as All agents$/));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('switch', { name: 'Same as All agents' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(within(drawer).getByRole('button', { name: /allow/i }));
    expect(within(drawer).getByRole('switch', { name: 'Same as All agents' })).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: `/v1/dashboard/rules/${OPENCLAW}/gmail.forward`,
      body: { effect: 'ALLOW', conditions: [] },
    });
    await waitFor(() => expect(toast()).toHaveTextContent('Saved. New requests use this rule now.'));

    // Inherit: ChatGPT has its own forward rule; turn "Same as All agents" back on.
    routes['GET /v1/dashboard/rules'] = () =>
      json(
        200,
        rulesResponse({
          cells: { [`${CHATGPT} gmail.forward`]: { effect: 'ASK', source: 'inherited', conditions: [] } },
        }),
      );
    await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition$/));
    const second = await screen.findByRole('dialog');
    await userEvent.click(within(second).getByRole('switch', { name: 'Same as All agents' }));
    await userEvent.click(within(second).getByRole('button', { name: 'Save rule' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'DELETE')).toBe(true));
    expect(calls.find((call) => call.method === 'DELETE')).toMatchObject({
      path: `/v1/dashboard/rules/${CHATGPT}/gmail.forward`,
      headers: expect.objectContaining({ 'x-csrf-token': 'csrf-token' }),
    });
    expect(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Ask me, same as All agents$/)).toBeInTheDocument();
  });

  it('opens the drawer instead of cycling a cell that has conditions of its own', async () => {
    const { calls } = stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
    renderPage();

    (await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition$/)).focus();
    await userEvent.keyboard(' ');

    expect(await screen.findByRole('dialog')).toHaveTextContent('Send / Share in Gmail');
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('keeps conditions set through the API and drops a preset the new decision does not use', async () => {
    const bulk = { field: 'derived.recipient_count', operator: 'greater_than', value: 10, effect: 'BLOCK' as const };
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () =>
        json(200, rulesResponse({ cells: { [`${CHATGPT} gmail.forward`]: { conditions: [EXTERNAL_ASK, bulk] } } })),
      [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
    });
    renderPage();

    await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 2 conditions$/));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('checkbox', { name: /recipient is outside your verified domains/i })).toBeChecked();
    expect(within(drawer).getByRole('list', { name: 'Other conditions' })).toHaveTextContent(
      'derived.recipient_count greater than 10',
    );
    // The external-recipient preset refines Allow only, so Ask me hides it.
    await userEvent.click(within(drawer).getByRole('button', { name: 'Ask me' }));
    expect(within(drawer).queryByRole('checkbox')).toBeNull();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

    await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ effect: 'ASK', conditions: [bulk] });
  });

  it('shows a custom (JSON-edited) cell read-only', async () => {
    const { calls } = stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
    renderPage();

    const custom = await cell(/^OpenClaw · Sam, Gmail Create: Block, edited as JSON$/);
    custom.focus();
    await userEvent.keyboard(' ');
    expect(toast()).toHaveTextContent(/edited as JSON/i);

    await userEvent.click(custom);
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByRole('note')).toHaveTextContent(`grid:${OPENCLAW}:gmail.create_draft`);
    for (const name of ['Allow', 'Ask me', 'Block']) {
      expect(within(drawer).getByRole('button', { name })).toBeDisabled();
    }
    expect(within(drawer).getByRole('switch', { name: 'Same as All agents' })).toBeDisabled();
    expect(within(drawer).queryByRole('button', { name: 'Save rule' })).toBeNull();
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  it('lets an admin remove a custom rule once confirmed: one DELETE per custom policy, then a reload', async () => {
    const policyPath = `/v1/dashboard/policies/${encodeURIComponent(`grid:${OPENCLAW}:gmail.create_draft`)}`;
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      [`DELETE ${policyPath}`]: ok,
    });
    renderPage();

    await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Create: Block, edited as JSON$/));
    const drawer = await screen.findByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Remove custom rule' }));
    // Nothing is sent until the admin confirms; Keep it backs out.
    expect(
      within(drawer).getByText(/OpenClaw · Sam then can't create a draft until you choose another rule here/),
    ).toBeInTheDocument();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Keep it' }));
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Remove custom rule' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Yes, remove custom rule' }));

    await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
    const writes = calls.filter((call) => call.method !== 'GET');
    expect(writes.map((call) => `${call.method} ${call.path}`)).toEqual([`DELETE ${policyPath}`]);
    expect(writes[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(toast()).toHaveTextContent('Removed.');
  });

  it('shows a removed custom rule as Block, not custom, when the reload after it fails', async () => {
    const policyId = `grid:${OPENCLAW}:gmail.create_draft`;
    let loads = 0;
    stubFetch({
      'GET /v1/dashboard/rules': () =>
        ++loads === 1 ? json(200, rulesResponse()) : apiError(500, 'internal_error', 'The database is not reachable.'),
      [`DELETE /v1/dashboard/policies/${encodeURIComponent(policyId)}`]: () =>
        json(200, {
          removed: { policy_id: policyId, disabled_version: 2 },
          replaced_by: {
            policy_id: policyId,
            version: 3,
            agent_key: OPENCLAW,
            action_id: 'gmail.create_draft',
            effect: 'BLOCK',
          },
        }),
    });
    renderPage();

    await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Create: Block, edited as JSON$/));
    const drawer = await screen.findByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Remove custom rule' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Yes, remove custom rule' }));

    await waitFor(() => expect(toast()).toHaveTextContent('Could not reload the rules'));
    expect(await cell(/^OpenClaw · Sam, Gmail Create: Block$/)).toBeInTheDocument();
  });

  it('lets an admin remove a hand-written policy that decides a cell', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () =>
        json(200, rulesResponse({ cells: { [`${OPENCLAW} gmail.forward`]: { overridden_by: 'hand-written' } } })),
      'DELETE /v1/dashboard/policies/hand-written': ok,
    });
    renderPage();

    await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Send \/ Share: Ask me, set by a policy/));
    const drawer = await screen.findByRole('dialog');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Remove that policy' }));
    expect(within(drawer).getByText(/stops applying to every agent and action it covers/)).toBeInTheDocument();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Yes, remove that policy' }));

    await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
    expect(calls.filter((call) => call.method === 'DELETE').map((call) => call.path)).toEqual([
      '/v1/dashboard/policies/hand-written',
    ]);
  });

  it('shows the gateway error in a toast and reloads the grid', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
      'PUT /v1/dashboard/rules/*/gmail.forward': () =>
        apiError(500, 'internal_error', 'The database is not reachable.'),
    });
    renderPage();

    (await cell(/^All agents, Gmail Send \/ Share: Ask me$/)).focus();
    await userEvent.keyboard(' ');

    await waitFor(() => expect(toast()).toHaveTextContent('The database is not reachable.'));
    expect(toast()).toHaveAttribute('data-tone', 'error');
    // Back to what the gateway has, not the unsaved Block.
    await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
    expect(await cell(/^All agents, Gmail Send \/ Share: Ask me$/)).toBeInTheDocument();
  });

  describe('a VIEWER (negative case)', () => {
    it('sees the grid read-only and cannot change a cell', async () => {
      const { calls } = stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse({ canEdit: false })) });
      renderPage();

      expect(await screen.findByText('View only')).toBeInTheDocument();
      const target = await cell(/^All agents, Gmail Read: Allow$/);
      target.focus();
      await userEvent.keyboard(' ');
      expect(toast()).toHaveTextContent('Only workspace admins can change rules.');

      await userEvent.click(target);
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).getByRole('note')).toHaveTextContent(/only workspace admins can change it/i);
      for (const name of ['Allow', 'Ask me', 'Block']) {
        expect(within(drawer).getByRole('button', { name })).toBeDisabled();
      }
      expect(within(drawer).queryByRole('button', { name: 'Save rule' })).toBeNull();
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    });

    it('cannot remove a custom rule or a hand-written policy', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () =>
          json(
            200,
            rulesResponse({
              canEdit: false,
              cells: { [`${OPENCLAW} gmail.forward`]: { overridden_by: 'hand-written' } },
            }),
          ),
      });
      renderPage();

      await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Create: Block, edited as JSON$/));
      let drawer = await screen.findByRole('dialog');
      expect(within(drawer).queryByRole('button', { name: /remove/i })).toBeNull();
      await userEvent.click(within(drawer).getAllByRole('button', { name: 'Close' })[0]);

      await userEvent.click(await cell(/^OpenClaw · Sam, Gmail Send \/ Share: Ask me, set by a policy/));
      drawer = await screen.findByRole('dialog');
      expect(within(drawer).queryByRole('button', { name: /remove/i })).toBeNull();
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    });

    it('shows the gateway 403 and the grid as the gateway has it', async () => {
      // The page thinks it may edit (say the role changed since the page loaded); the gateway refuses.
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'PUT /v1/dashboard/rules/*/gmail.create_draft': () =>
          apiError(403, 'insufficient_role', 'This action requires the ADMIN role or higher.'),
      });
      renderPage();

      (await cell(/^All agents, Gmail Create: Ask me$/)).focus();
      await userEvent.keyboard(' ');

      await waitFor(() => expect(toast()).toHaveTextContent('Only workspace admins can change rules.'));
      expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
      await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
      expect(await cell(/^All agents, Gmail Create: Ask me$/)).toBeInTheDocument();
    });
  });

  it('says so when the rules cannot be loaded', async () => {
    stubFetch({ 'GET /v1/dashboard/rules': () => apiError(401, 'unauthorized', 'Admin authentication is required.') });
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Your session has expired. Sign in again.');
  });

  describe('review fixes', () => {
    it('warns when an All agents condition is looser than the agent’s own Block', async () => {
      const cells = {
        '* gmail.forward': { effect: 'ALLOW' as const, conditions: [EXTERNAL_ASK] },
        [`${OPENCLAW} gmail.forward`]: { effect: 'ALLOW' as const, inherited_conditions: [EXTERNAL_ASK] },
      };
      stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse({ cells })) });
      renderPage();

      await userEvent.click(
        await cell(/^OpenClaw · Sam, Gmail Send \/ Share: Allow, 1 condition, same as All agents$/),
      );
      const drawer = await screen.findByRole('dialog');
      // While it follows All agents, the condition is part of the rule it follows: no warning.
      expect(within(drawer).queryByText(/not every request gets/i)).toBeNull();

      await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
      expect(within(drawer).getByRole('note')).toHaveTextContent(/not every request gets block/i);
      expect(within(drawer).getByRole('note')).toHaveTextContent(/only be changed on the All agents row/i);
      expect(within(drawer).getByRole('list', { name: 'Conditions from All agents' })).toHaveTextContent(
        'Looser than this rule',
      );
    });

    it('flags an API-set condition looser than the new decision and lets the user remove it', async () => {
      const loose = { field: 'derived.recipient_count', operator: 'less_than', value: 2, effect: 'ALLOW' as const };
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () =>
          json(200, rulesResponse({ cells: { [`${CHATGPT} gmail.forward`]: { effect: 'ASK', conditions: [loose] } } })),
        [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
      });
      renderPage();

      await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Ask me, 1 condition$/));
      const drawer = await screen.findByRole('dialog');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
      expect(within(drawer).getByRole('note')).toHaveTextContent(/remove those conditions/i);
      expect(within(drawer).getByRole('list', { name: 'Other conditions' })).toHaveTextContent('Looser than this rule');

      await userEvent.click(within(drawer).getByRole('button', { name: /remove condition derived.recipient_count/i }));
      expect(within(drawer).queryByRole('note')).toBeNull();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

      await waitFor(() => expect(calls.some((call) => call.method === 'PUT')).toBe(true));
      expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({ effect: 'BLOCK', conditions: [] });
    });

    it('shows what the gateway accepted when a save and the reload after it both fail', async () => {
      let loads = 0;
      stubFetch({
        'GET /v1/dashboard/rules': () => (loads++ === 0 ? json(200, rulesResponse()) : apiError(503, 'unavailable')),
        'PUT /v1/dashboard/rules/*/gmail.search_messages': ok,
        'PUT /v1/dashboard/rules/*/gmail.get_message': () => apiError(500, 'internal_error', 'The save failed.'),
      });
      renderPage();

      (await cell(/^All agents, Gmail Read: Allow$/)).focus();
      await userEvent.keyboard(' ');

      await waitFor(() =>
        expect(toast()).toHaveTextContent(/the save failed\. the rules could not be reloaded either/i),
      );
      // search_messages was saved (Ask me), get_message was not (still Allow): not the all-Ask optimistic grid.
      expect(await cell(/^All agents, Gmail Read: Ask me, varies by action$/)).toBeInTheDocument();
    });

    it('keeps an earlier error on screen when a later save succeeds', async () => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'PUT /v1/dashboard/rules/*/gmail.forward': async () => {
          await held;
          return apiError(500, 'internal_error', 'Forward rule not saved.');
        },
        'PUT /v1/dashboard/rules/*/gmail.create_draft': ok,
      });
      renderPage();

      (await cell(/^All agents, Gmail Send \/ Share: Ask me$/)).focus();
      await userEvent.keyboard(' ');
      (await cell(/^All agents, Gmail Create: Ask me$/)).focus();
      await userEvent.keyboard(' ');
      release();

      await waitFor(() => expect(toast()).toHaveTextContent('Forward rule not saved.'));
      // The create save ran after it and succeeded, and the grid reloaded, but the error stays.
      await waitFor(() => expect(calls.filter((call) => call.method === 'GET')).toHaveLength(2));
      expect(calls.filter((call) => call.method === 'PUT').map((call) => call.path)).toEqual([
        '/v1/dashboard/rules/*/gmail.forward',
        '/v1/dashboard/rules/*/gmail.create_draft',
      ]);
      expect(toast()).toHaveTextContent('Forward rule not saved.');
      expect(toast()).toHaveAttribute('data-tone', 'error');
    });

    it.each([
      [
        'whose actions differ',
        { [`${OPENCLAW} gmail.get_message`]: { effect: 'ASK' as const, source: 'cell' as const } },
        /^OpenClaw · Sam, Gmail Read: Ask me, varies by action$/,
      ],
      [
        'decided by a hand-written policy',
        { [`${OPENCLAW} gmail.forward`]: { overridden_by: 'hand-written' } },
        /^OpenClaw · Sam, Gmail Send \/ Share: Ask me, set by a policy, same as All agents$/,
      ],
    ])('opens the drawer instead of cycling a cell %s', async (_label, cells, name) => {
      const { calls } = stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse({ cells })) });
      renderPage();

      (await cell(name)).focus();
      await userEvent.keyboard(' ');

      expect(await screen.findByRole('dialog')).toBeInTheDocument();
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
    });
  });
});
