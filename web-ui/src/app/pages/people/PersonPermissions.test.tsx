// My permissions and an admin's view of a person, against a stubbed gateway. First a grid of apps
// with their logos; choosing one shows that app's actions only. The person's own control
// offers only the admin's level or stricter: looser choices are disabled and say "Your admin allows
// up to ...". Negative cases: a disabled looser choice sends nothing; the admin view has no own-setting
// control; a member who is not an admin does not get the person-row control.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import PersonPermissionsPage, { MyPermissionsPage } from './PersonPermissionsPage';

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

const ME = 'user-me';

const layer = (effect: string, layerName: string | null) => ({ effect, layer: layerName, policy_id: null });

const action = (id: string, admin: [string, string], overrides: Record<string, unknown> = {}) => ({
  action_id: id,
  workspace: layer(admin[0], 'default'),
  admin: layer(admin[0], admin[1]),
  person: null,
  self: null,
  self_options: (
    { ALLOW: ['ALLOW', 'ASK', 'BLOCK'], ASK: ['ASK', 'BLOCK'], BLOCK: ['BLOCK'] } as Record<string, string[]>
  )[admin[0]],
  effective: layer(admin[0], admin[1]),
  admin_conditions: [],
  agents: [],
  ...overrides,
});

const catalog = {
  can_edit: false,
  organization_domains: ['acme.com'],
  connectors: [{ id: 'gmail', name: 'Gmail', description: null, verb_labels: {}, icon: 'mail', connect: null }],
  agents: [{ key: '*', name: 'All agents', kind: null }],
  actions: [
    {
      id: 'gmail.forward',
      connector_id: 'gmail',
      verb: 'send',
      title: 'Forward an email',
      description: null,
      risk_tier: 'WRITE',
      scopes: [],
      default_effect: 'ASK',
      args: [],
      condition_fields: [
        {
          field: 'derived.external_recipients',
          kind: 'boolean',
          label: 'Any recipient is outside my organization',
          false_label: null,
          format: null,
          operators: ['equals'],
        },
      ],
      condition_presets: [],
    },
    {
      id: 'gmail.search_messages',
      connector_id: 'gmail',
      verb: 'read',
      title: 'Search email',
      description: null,
      risk_tier: 'READ',
      scopes: [],
      default_effect: 'ALLOW',
      args: [],
      condition_fields: [],
      condition_presets: [],
    },
  ],
  cells: [],
};

function permissions(overrides: Record<string, unknown> = {}, actions = defaultActions()) {
  return {
    person: { user_id: ME, email: 'me@acme.com', name: 'Me', role: 'VIEWER' },
    can_edit_admin: false,
    can_edit_self: true,
    agents: [],
    actions,
    ...overrides,
  };
}

const defaultActions = () => [
  action('gmail.forward', ['ASK', 'person']),
  action('gmail.search_messages', ['ALLOW', 'default']),
];

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <Routes>
          <Route path="/my-permissions" element={<MyPermissionsPage />} />
          <Route path="/workspace/people/:userId" element={<PersonPermissionsPage />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  );
}

const rowOf = async (title: string) => (await screen.findByText(title)).closest('tr') as HTMLElement;

describe('My permissions', () => {
  it('disables choices looser than the admin allows, and says why', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't', name: 'Acme' }, role: 'VIEWER', user_id: ME }),
      'GET /v1/dashboard/rules': () => json(200, catalog),
      [`GET /v1/dashboard/people/${ME}/permissions`]: () => json(200, permissions()),
    });
    renderAt('/my-permissions?app=gmail');

    const forward = await rowOf('Forward an email');
    const allow = within(forward).getByRole('radio', { name: /^Allow/ });
    expect(allow).toBeDisabled();
    expect(allow).toHaveAccessibleName('Allow (Your admin allows up to Ask)');
    expect(within(forward).getByRole('radio', { name: 'Ask' })).toBeEnabled();
    expect(within(forward).getByRole('radio', { name: 'Block' })).toBeEnabled();
    expect(within(forward).getByText('Your admin allows up to Ask.')).toBeInTheDocument();
    // With no setting of their own, the admin's level is what is selected, never a disabled choice,
    // and a condition that only makes sense under Allow is not offered.
    expect(within(forward).getByRole('radio', { name: 'Ask' })).toBeChecked();
    expect(within(forward).queryByRole('checkbox')).not.toBeInTheDocument();
    // Where the admin allows everything, nothing is disabled and no limit is shown.
    const search = await rowOf('Search email');
    expect(
      within(search)
        .getAllByRole('radio')
        .every((radio) => !(radio as HTMLInputElement).disabled),
    ).toBe(true);
    expect(within(search).queryByText(/allows up to/)).not.toBeInTheDocument();
    // No admin control for a member.
    expect(screen.queryByRole('combobox', { name: /Admin setting/ })).not.toBeInTheDocument();
  });

  it('a Block from the admin locks it: only Block can be chosen', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't', name: 'Acme' }, role: 'VIEWER', user_id: ME }),
      'GET /v1/dashboard/rules': () => json(200, catalog),
      [`GET /v1/dashboard/people/${ME}/permissions`]: () =>
        json(200, permissions({}, [action('gmail.forward', ['BLOCK', 'default'])])),
    });
    renderAt('/my-permissions?app=gmail');
    const forward = await rowOf('Forward an email');
    expect(within(forward).getByRole('radio', { name: /^Allow/ })).toBeDisabled();
    expect(within(forward).getByRole('radio', { name: /^Ask/ })).toBeDisabled();
    expect(within(forward).getByRole('radio', { name: 'Block' })).toBeEnabled();
    expect(within(forward).getByText('Your admin blocks this.')).toBeInTheDocument();
  });

  it('saves a stricter choice, and a disabled looser one sends nothing', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't', name: 'Acme' }, role: 'VIEWER', user_id: ME }),
      'GET /v1/dashboard/rules': () => json(200, catalog),
      [`GET /v1/dashboard/people/${ME}/permissions`]: () => json(200, permissions()),
      [`PUT /v1/dashboard/people/${ME}/self-rules/gmail.forward`]: () => json(200, { setting: {} }),
    });
    renderAt('/my-permissions?app=gmail');
    const forward = await rowOf('Forward an email');

    await userEvent.click(within(forward).getByRole('radio', { name: /^Allow/ }));
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(0);

    await userEvent.click(within(forward).getByRole('radio', { name: 'Block' }));
    const puts = calls.filter((call) => call.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ effect: 'BLOCK', conditions: [] });
  });

  it('offers "Ask me before it sends outside my organization" as a condition', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't', name: 'Acme' }, role: 'VIEWER', user_id: ME }),
      'GET /v1/dashboard/rules': () => json(200, catalog),
      [`GET /v1/dashboard/people/${ME}/permissions`]: () =>
        json(200, permissions({}, [action('gmail.forward', ['ALLOW', 'default'])])),
      [`PUT /v1/dashboard/people/${ME}/self-rules/gmail.forward`]: () => json(200, { setting: {} }),
    });
    renderAt('/my-permissions?app=gmail');
    const forward = await rowOf('Forward an email');
    await userEvent.click(within(forward).getByRole('checkbox', { name: /outside my organization/ }));
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      effect: 'ALLOW',
      conditions: [{ field: 'derived.external_recipients', operator: 'equals', value: true, effect: 'ASK' }],
    });
  });
});

describe('choosing an app', () => {
  it('lists each app with its logo and how its actions end, and opens one app at a time', async () => {
    stubFetch({
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't', name: 'Acme' }, role: 'VIEWER', user_id: ME }),
      'GET /v1/dashboard/rules': () => json(200, catalog),
      [`GET /v1/dashboard/people/${ME}/permissions`]: () =>
        json(
          200,
          permissions({}, [
            action('gmail.forward', ['ASK', 'person'], { person: { effect: 'ASK', conditions: [] } }),
            action('gmail.search_messages', ['ALLOW', 'default']),
          ]),
        ),
    });
    renderAt('/my-permissions');

    const apps = await screen.findByRole('list', { name: 'Apps' });
    const gmail = within(apps).getByRole('button', { name: /Gmail/ });
    expect(gmail.querySelector('[data-logo="gmail"]')).not.toBeNull();
    // Search email ends in Allow, Forward in Ask (set for this person).
    expect(gmail).toHaveTextContent('1 Allow');
    expect(gmail).toHaveTextContent('1 Ask');
    expect(gmail).toHaveTextContent('1 set for you');
    // No action table until an app is chosen (negative case).
    expect(screen.queryByRole('table')).not.toBeInTheDocument();

    await userEvent.click(gmail);
    expect(await screen.findByRole('heading', { name: 'Gmail' })).toBeInTheDocument();
    expect(screen.getByText('Forward an email')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Apps' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /All apps/ }));
    expect(await screen.findByRole('list', { name: 'Apps' })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe("an admin's view of a person", () => {
  it('sets the person row, shows where each decision comes from, and has no own-setting control', async () => {
    const { calls } = stubFetch({
      'GET /v1/dashboard/rules': () => json(200, catalog),
      'GET /v1/dashboard/people/user-sam/permissions': () =>
        json(
          200,
          permissions(
            {
              person: { user_id: 'user-sam', email: 'sam@acme.com', name: 'Sam', role: 'VIEWER' },
              can_edit_admin: true,
              can_edit_self: false,
            },
            [
              action('gmail.forward', ['ASK', 'person'], {
                self: { effect: 'BLOCK', conditions: [] },
                effective: layer('BLOCK', 'self'),
              }),
            ],
          ),
        ),
      'PUT /v1/dashboard/people/user-sam/rules/gmail.forward': () => json(200, { setting: {} }),
    });
    renderAt('/workspace/people/user-sam?app=gmail');

    expect(await screen.findByRole('heading', { name: 'Gmail' })).toBeInTheDocument();
    expect(screen.getByText('Permissions for Sam')).toBeInTheDocument();
    const forward = await rowOf('Forward an email');
    expect(within(forward).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(forward).getByText('Their own setting')).toBeInTheDocument();

    await userEvent.selectOptions(within(forward).getByRole('combobox', { name: /Admin setting/ }), 'ALLOW');
    expect(calls.find((call) => call.method === 'PUT')).toMatchObject({
      path: '/v1/dashboard/people/user-sam/rules/gmail.forward',
      body: { effect: 'ALLOW' },
    });
  });
});
