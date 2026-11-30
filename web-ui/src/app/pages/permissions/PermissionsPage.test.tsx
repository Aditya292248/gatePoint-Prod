// The Permissions page against a stubbed gateway: the grid shows GET /v1/dashboard/rules grouped by
// tool and verb, a cell change sends one PUT per action of its verb (with the CSRF header), an agent
// can follow All agents again (DELETE) or get its own rule (PUT), a custom cell is read-only, and an
// API error shows a toast. Negative case: a VIEWER cannot change a cell (the UI is disabled and the
// gateway's 403 is shown, with the grid back to what the gateway has).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { CHATGPT, EXTERNAL_ASK, OPENCLAW, rulesResponse } from '../../../test/rulesFixture';
import { ToastProvider } from '../../ui/Toast';
import PermissionsPage from './PermissionsPage';

const renderPage = (path = '/permissions') =>
  render(
    <MemoryRouter initialEntries={[path]}>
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

afterEach(() => {
  // Only the scroll test stubs it; jsdom has none.
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

describe('PermissionsPage', () => {
  it("scrolls to an agent's row for a link from the Agents page (/permissions#agent-<id>)", async () => {
    stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    renderPage(`/permissions#agent-${OPENCLAW}`);

    await screen.findByText('OpenClaw · Sam');
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById(`agent-${OPENCLAW}`));
    expect(document.getElementById(`agent-${OPENCLAW}`)).toHaveTextContent('OpenClaw · Sam');
  });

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
      screen.getByRole('button', {
        name: /^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition: Ask me when any recipient is outside my organization$/,
      }),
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
    await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition:/));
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

    (await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition:/)).focus();
    await userEvent.keyboard(' ');

    expect(await screen.findByRole('dialog')).toHaveTextContent('Send / Share in Gmail');
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);
  });

  describe('condition builder', () => {
    const openAllAgentsSend = async () => {
      await userEvent.click(await cell(/^All agents, Gmail Send \/ Share: Ask me$/));
      const drawer = await screen.findByRole('dialog');
      // The drawer puts focus on its first button once it opens; wait for it, as a person would.
      await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus());
      return drawer;
    };
    const putBody = (calls: Array<{ method: string; body?: unknown }>) =>
      calls.find((call) => call.method === 'PUT')?.body;

    it('builds the demo rule without typing: Allow, but Ask me when any recipient is outside my organization', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'PUT /v1/dashboard/rules/*/gmail.forward': ok,
      });
      renderPage();

      const drawer = await openAllAgentsSend();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Allow' }));
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));

      // The new row has focus, starts on the first fact, and asks (one step stricter than Allow).
      const effect = within(drawer).getByRole('combobox', { name: 'Condition 1: what happens' });
      expect(effect).toHaveFocus();
      expect(effect).toHaveValue('ask');
      const row = within(drawer).getByRole('listitem', { name: 'Condition 1' });
      expect(row).toHaveTextContent('Ask me when any recipient is outside my organization');
      expect(row).toHaveTextContent('My organization means your verified domains: acme.com.');
      expect(drawer).toHaveTextContent(
        'Can forward an email without asking, but asks you first when any recipient is outside my organization.',
      );

      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({ effect: 'ALLOW', conditions: [EXTERNAL_ASK] });
    });

    it('names the domains: Ask me when any recipient is outside acme.com and partner.com', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'PUT /v1/dashboard/rules/*/gmail.forward': ok,
      });
      renderPage();

      const drawer = await openAllAgentsSend();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Allow' }));
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
      await userEvent.selectOptions(
        within(drawer).getByRole('combobox', { name: 'Condition 1: what to check' }),
        'Recipient domains',
      );
      // Only the operators the gateway allows for a domain field, in words.
      const compare = within(drawer).getByRole('combobox', { name: 'Condition 1: how to compare' });
      expect(
        within(compare)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['include one outside', 'include one at']);
      // Starts with the workspace's verified domains, one entry each.
      const entries = within(drawer).getByRole('list', { name: 'Condition 1: entries' });
      expect(
        within(entries)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['acme.com']);
      const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
      expect(value).toHaveValue('');
      await userEvent.type(value, 'Partner.com{Enter}');
      expect(value).toHaveValue('');
      expect(
        within(entries)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual(['acme.com', 'partner.com']);
      expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toHaveTextContent(
        'Ask me when any recipient is outside acme.com and partner.com',
      );

      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({
        effect: 'ALLOW',
        conditions: [
          {
            field: 'derived.recipient_domains',
            operator: 'any_domain_not_in',
            value: ['acme.com', 'partner.com'],
            effect: 'ASK',
          },
        ],
      });
    });

    it('edits a saved row: its effect and what it checks', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
      });
      renderPage();

      await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition:/));
      const drawer = await screen.findByRole('dialog');
      const what = within(drawer).getByRole('combobox', { name: 'Condition 1: what to check' });
      expect(what).toHaveDisplayValue('Any recipient is outside my organization');

      await userEvent.selectOptions(
        within(drawer).getByRole('combobox', { name: 'Condition 1: what happens' }),
        'Block',
      );
      await userEvent.selectOptions(what, 'Number of recipients');
      await userEvent.selectOptions(
        within(drawer).getByRole('combobox', { name: 'Condition 1: how to compare' }),
        'is more than',
      );
      await userEvent.type(within(drawer).getByRole('textbox', { name: 'Condition 1: value' }), '20');
      expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toHaveTextContent(
        'Block when number of recipients is more than 20',
      );

      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({
        effect: 'ALLOW',
        conditions: [{ field: 'derived.recipient_count', operator: 'greater_than', value: 20, effect: 'BLOCK' }],
      });
    });

    // Audit #7: list entries used to be edited as one comma-joined text and split again on save, so
    // saving anything on this cell turned "Acme, Inc." into "Acme" and "Inc.": an Allow for far more.
    describe('a list of entries with punctuation', () => {
      const ACME_ALLOW = {
        field: 'args.note',
        operator: 'contains_any',
        value: ['Acme, Inc.', 'say "hi"; then bye'],
        effect: 'ALLOW' as const,
      };
      const blockWithAcme = () =>
        json(
          200,
          rulesResponse({
            cells: {
              [`${CHATGPT} gmail.forward`]: { effect: 'BLOCK', source: 'cell', conditions: [ACME_ALLOW, EXTERNAL_ASK] },
            },
          }),
        );
      const entriesOf = (drawer: HTMLElement, n: number) =>
        within(within(drawer).getByRole('list', { name: `Condition ${n}: entries` }))
          .getAllByRole('listitem')
          .map((item) => item.textContent);

      it('saves it back entry for entry when another setting changes (negative case)', async () => {
        const { calls } = stubFetch({
          'GET /v1/dashboard/rules': blockWithAcme,
          [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
        });
        renderPage();

        await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Block, 2 conditions:/));
        const drawer = await screen.findByRole('dialog');
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye']);
        expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toHaveTextContent(
          'Allow when note contains any of “Acme, Inc.” or “say "hi"; then bye”',
        );

        // The rule Block -> Ask me, and the other row's effect Ask me -> Allow.
        await userEvent.click(within(drawer).getByRole('button', { name: 'Ask me' }));
        await userEvent.selectOptions(
          within(drawer).getByRole('combobox', { name: 'Condition 2: what happens' }),
          'Allow',
        );
        await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

        await waitFor(() => expect(putBody(calls)).toBeDefined());
        expect(putBody(calls)).toEqual({
          effect: 'ASK',
          conditions: [ACME_ALLOW, { ...EXTERNAL_ASK, effect: 'ALLOW' }],
        });
      });

      it('adds a typed entry whole on Enter and removes one entry at a time', async () => {
        const { calls } = stubFetch({
          'GET /v1/dashboard/rules': blockWithAcme,
          [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
        });
        renderPage();

        await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Block, 2 conditions:/));
        const drawer = await screen.findByRole('dialog');
        // The drawer puts focus on its first button once it opens.
        await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus());
        const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
        await userEvent.type(value, 'Initech{Enter}');
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye', 'Initech']);
        expect(within(drawer).getByText('Added “Initech”.')).toBeInTheDocument();
        await userEvent.click(
          within(drawer).getByRole('button', { name: 'Remove “say "hi"; then bye” from condition 1' }),
        );
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'Initech']);
        expect(within(drawer).getByText('Removed “say "hi"; then bye”.')).toBeInTheDocument();
        // Enter adds an entry; it does not save the rule.
        expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);

        await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
        await waitFor(() => expect(putBody(calls)).toBeDefined());
        expect(putBody(calls)).toEqual({
          effect: 'BLOCK',
          conditions: [{ ...ACME_ALLOW, value: ['Acme, Inc.', 'Initech'] }, EXTERNAL_ASK],
        });
      });

      const openAcme = async () => {
        await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Block, 2 conditions:/));
        const drawer = await screen.findByRole('dialog');
        await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus());
        return drawer;
      };

      // Review W1: the old box split on commas, and its placeholder taught "invoice, payment".
      it('asks whether typed text with a comma is one entry or several, and saves nothing until it is answered', async () => {
        const { calls } = stubFetch({
          'GET /v1/dashboard/rules': blockWithAcme,
          [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
        });
        renderPage();
        const drawer = await openAcme();
        const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
        expect(value).not.toHaveAttribute('placeholder', expect.stringContaining(','));

        await userEvent.type(value, 'invoice, wire transfer{Enter}');
        expect(value).toHaveValue('invoice, wire transfer');
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye']);
        await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
        expect(
          within(drawer).getByText(/has a comma\. Choose whether to add it as 2 entries or as one\./),
        ).toBeVisible();
        expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);

        await userEvent.click(within(drawer).getByRole('button', { name: 'Add as 2 entries' }));
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye', 'invoice', 'wire transfer']);
        expect(value).toHaveValue('');
        await userEvent.type(value, 'Globex, LLC');
        await userEvent.click(within(drawer).getByRole('button', { name: 'Keep as one entry' }));
        expect(entriesOf(drawer, 1)).toEqual([
          'Acme, Inc.',
          'say "hi"; then bye',
          'invoice',
          'wire transfer',
          'Globex, LLC',
        ]);

        await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
        await waitFor(() => expect(putBody(calls)).toBeDefined());
        expect(putBody(calls)).toEqual({
          effect: 'BLOCK',
          conditions: [
            { ...ACME_ALLOW, value: ['Acme, Inc.', 'say "hi"; then bye', 'invoice', 'wire transfer', 'Globex, LLC'] },
            EXTERNAL_ASK,
          ],
        });
      });

      it('adds each line of a multi-line paste as its own entry', async () => {
        stubFetch({ 'GET /v1/dashboard/rules': blockWithAcme });
        renderPage();
        const drawer = await openAcme();
        const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
        await userEvent.click(value);
        await userEvent.paste('invoice\nGlobex, LLC\n');
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye', 'invoice', 'Globex, LLC']);
        expect(value).toHaveValue('');
        // A one-line paste goes into the box as usual.
        await userEvent.paste('wire');
        expect(value).toHaveValue('wire');
      });

      it('does not add an entry on the Enter that confirms an input method composition', async () => {
        stubFetch({ 'GET /v1/dashboard/rules': blockWithAcme });
        renderPage();
        const drawer = await openAcme();
        const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
        await userEvent.type(value, 'にほん');
        fireEvent.keyDown(value, { key: 'Enter', isComposing: true });
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye']);
        fireEvent.keyDown(value, { key: 'Enter' });
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'say "hi"; then bye', 'にほん']);
      });

      // Review W3: removing a chip used to drop focus to the page.
      it('keeps keyboard focus in the list when entries are removed', async () => {
        stubFetch({ 'GET /v1/dashboard/rules': blockWithAcme });
        renderPage();
        const drawer = await openAcme();
        const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
        await userEvent.type(value, 'Initech{Enter}');
        const remove = (entry: string) =>
          within(drawer).getByRole('button', { name: `Remove “${entry}” from condition 1` });

        // The middle one: focus moves to the next entry.
        remove('say "hi"; then bye').focus();
        await userEvent.keyboard('{Enter}');
        expect(entriesOf(drawer, 1)).toEqual(['Acme, Inc.', 'Initech']);
        expect(remove('Initech')).toHaveFocus();
        // The last one: to the one before it.
        await userEvent.keyboard('{Enter}');
        expect(remove('Acme, Inc.')).toHaveFocus();
        // The only one: to the box.
        await userEvent.keyboard('{Enter}');
        expect(within(drawer).queryByRole('list', { name: 'Condition 1: entries' })).toBeNull();
        expect(value).toHaveFocus();
      });
    });

    it('removes a row and returns focus to Add condition', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
      });
      renderPage();

      await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition:/));
      const drawer = await screen.findByRole('dialog');
      // The drawer puts focus on its first button once it opens.
      await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Close' })).toHaveFocus());
      await userEvent.click(within(drawer).getByRole('button', { name: 'Remove condition 1' }));
      expect(within(drawer).queryByRole('listitem', { name: 'Condition 1' })).toBeNull();
      expect(within(drawer).getByRole('button', { name: 'Add condition' })).toHaveFocus();

      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({ effect: 'ALLOW', conditions: [] });
    });

    it('sends nothing until a row is complete, and says what to fix (negative case)', async () => {
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () => json(200, rulesResponse()),
        'PUT /v1/dashboard/rules/*/gmail.forward': ok,
      });
      renderPage();

      const drawer = await openAllAgentsSend();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
      await userEvent.selectOptions(
        within(drawer).getByRole('combobox', { name: 'Condition 1: what to check' }),
        'Recipient domains',
      );
      const value = within(drawer).getByRole('textbox', { name: 'Condition 1: value' });
      await userEvent.clear(value);
      await userEvent.type(value, 'not a domain');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

      expect(value).toHaveAttribute('aria-invalid', 'true');
      expect(value).toHaveAccessibleDescription(/is not a domain/);
      expect(value).toHaveFocus();
      expect(calls.filter((call) => call.method !== 'GET')).toEqual([]);

      await userEvent.clear(value);
      await userEvent.type(value, 'acme.com');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));
      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({
        effect: 'ASK',
        conditions: [
          { field: 'derived.recipient_domains', operator: 'any_domain_not_in', value: ['acme.com'], effect: 'BLOCK' },
        ],
      });
    });

    it('offers only the fields every action of the cell has, and none on a cell without any', async () => {
      stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
      renderPage();

      await userEvent.click(await cell(/^All agents, Gmail Create: Ask me$/));
      let drawer = await screen.findByRole('dialog');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
      const options = within(within(drawer).getByRole('combobox', { name: 'Condition 1: what to check' }))
        .getAllByRole('option')
        .map((option) => option.textContent);
      expect(options).toEqual([
        'Any recipient is outside my organization',
        'Every recipient is in my organization',
        'Recipient domains',
        'Number of recipients',
        'It has attachments',
        'It has no attachments',
        'Number of attachments',
        'Subject',
        'Body',
      ]);
      await userEvent.click(within(drawer).getByRole('button', { name: 'Cancel' }));

      // Read is search + read an email: read an email has no condition fields, so neither does the cell.
      await userEvent.click(await cell(/^All agents, Gmail Read: Allow$/));
      drawer = await screen.findByRole('dialog');
      expect(within(drawer).queryByRole('button', { name: 'Add condition' })).toBeNull();
    });

    it('says every recipient counts as outside when the workspace has no verified domains', async () => {
      stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse({ organizationDomains: [] })) });
      renderPage();

      const drawer = await openAllAgentsSend();
      await userEvent.click(within(drawer).getByRole('button', { name: 'Add condition' }));
      expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toHaveTextContent(
        /no verified domains yet, so every recipient counts as outside/,
      );
    });

    it('keeps a row saved through the API that the builder cannot show', async () => {
      const presence = { field: 'args.note', operator: 'exists', effect: 'BLOCK' as const };
      const { calls } = stubFetch({
        'GET /v1/dashboard/rules': () =>
          json(
            200,
            rulesResponse({ cells: { [`${CHATGPT} gmail.forward`]: { conditions: [EXTERNAL_ASK, presence] } } }),
          ),
        [`PUT /v1/dashboard/rules/${CHATGPT}/gmail.forward`]: ok,
      });
      renderPage();

      await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 2 conditions:/));
      const drawer = await screen.findByRole('dialog');
      expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toBeInTheDocument();
      expect(within(drawer).getByRole('list', { name: 'Other conditions' })).toHaveTextContent('args.note exists');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Ask me' }));
      await userEvent.click(within(drawer).getByRole('button', { name: 'Save rule' }));

      await waitFor(() => expect(putBody(calls)).toBeDefined());
      expect(putBody(calls)).toEqual({ effect: 'ASK', conditions: [EXTERNAL_ASK, presence] });
    });
  });

  it('marks a cell with conditions with a badge, and says them in its name and tooltip', async () => {
    stubFetch({ 'GET /v1/dashboard/rules': () => json(200, rulesResponse()) });
    renderPage();

    const withConditions = await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Allow, 1 condition:/);
    expect(within(withConditions).getByTestId('condition-badge')).toHaveTextContent('1 condition');
    expect(withConditions).toHaveAttribute(
      'title',
      'Can forward an email without asking. Ask me when any recipient is outside my organization.',
    );
    const plain = screen.getByRole('button', { name: /^All agents, Gmail Send \/ Share: Ask me$/ });
    expect(within(plain).queryByTestId('condition-badge')).toBeNull();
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

  it('says the user was removed when the gateway answers not_a_member', async () => {
    stubFetch({
      'GET /v1/dashboard/rules': () => apiError(401, 'not_a_member', 'You are no longer a member of this workspace.'),
    });
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('You were removed from this workspace.');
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
        await cell(/^OpenClaw · Sam, Gmail Send \/ Share: Allow, 1 condition: .*, same as All agents$/),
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

      await userEvent.click(await cell(/^ChatGPT · Priya, Gmail Send \/ Share: Ask me, 1 condition:/));
      const drawer = await screen.findByRole('dialog');
      await userEvent.click(within(drawer).getByRole('button', { name: 'Block' }));
      expect(within(drawer).getByRole('note')).toHaveTextContent(/change or remove those conditions/i);
      expect(within(drawer).getByRole('listitem', { name: 'Condition 1' })).toHaveTextContent(
        'Looser than this rule: a matching request gets Allow.',
      );

      await userEvent.click(within(drawer).getByRole('button', { name: 'Remove condition 1' }));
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
