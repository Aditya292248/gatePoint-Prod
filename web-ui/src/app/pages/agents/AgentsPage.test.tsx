// The Agents page against a stubbed gateway: a table of agents (name and added date, client type in
// plain words, access status from their grants, last request) with one "Add agent" primary action to
// /connect and a search; Manage opens a drawer with the agent's grants, a link to its row in
// Permissions and to Activity. "Create token" posts a grant and shows the token once with a ready-made
// Claude Code command; grants can be revoked after a confirm.
// Negative cases: the token is shown once. After Done, after reopening the dialog and after leaving the
// page and coming back it is never shown again, and it is never in local storage, session storage or
// the address. Cancel creates nothing and revokes nothing; OAuth apps get no Create token; a failed
// create shows no token; one agent whose grants cannot be loaded does not hide the others. Only an admin
// can delete an agent (others are told who can), only after a confirm, and a refused delete keeps it.
// There is no "New token agent" here: it lives in the Add agent flow (ConnectPage.test.tsx).
import type React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import AgentsPage from './AgentsPage';

// Made-up values, spelled out in parts so a secret scanner does not take them for a real key.
const NEW_ID = ['0123', '4567', '89ab'].join('');
const TOKEN = `gp_agt_${NEW_ID}_${['AbCdEfGhIjKlMnOpQrStUvWxYz', '0123456789-_AbCdEfG'].join('')}`;
const COMMAND = `claude mcp add --transport http gatepoint https://gatepoint.test/mcp --header "Authorization: Bearer ${TOKEN}"`;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const wireAgent = (id: string, name: string) => ({
  id,
  name,
  status: 'active',
  pendingCount: 0,
  color: 'from-blue-600 to-blue-800',
  tenantId: 't1',
  createdAt: ago(10 * 86400_000),
  registeredAt: null,
});

const wireGrant = (over: Record<string, unknown> = {}) => ({
  id: 'g1',
  agent_id: 'a-code',
  user_id: 'u1',
  token_prefix: 'aaaaaaaaaaaa',
  created_at: ago(5 * 86400_000),
  last_used_at: ago(3 * 3600_000),
  revoked_at: null,
  ...over,
});

const AGENTS = [wireAgent('a-claude', 'Claude'), wireAgent('a-code', 'Claude Code laptop')];

const Where: React.FC = () => {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search + location.hash}</p>;
};

function renderPage({
  agents = AGENTS,
  admin = false,
  routes = {},
}: { agents?: unknown[]; admin?: boolean; routes?: Parameters<typeof stubFetch>[0] } = {}) {
  const api = stubFetch({
    'GET /v1/dashboard/agents': () => json(200, { agents }),
    'GET /v1/dashboard/rules': () =>
      json(200, {
        can_edit: admin,
        agents: [
          { key: '*', name: 'All agents', kind: null },
          { key: 'a-claude', name: 'Claude', kind: 'MCP_CLIENT' },
          { key: 'a-code', name: 'Claude Code laptop', kind: 'SDK' },
        ],
      }),
    'GET /v1/dashboard/agents/a-claude/grants': () =>
      json(200, {
        grants: [wireGrant({ id: 'g-app', agent_id: 'a-claude', token_prefix: null, last_used_at: ago(60_000) })],
      }),
    'GET /v1/dashboard/agents/a-code/grants': () =>
      json(200, {
        grants: [
          wireGrant(),
          wireGrant({ id: 'g-old', token_prefix: 'bbbbbbbbbbbb', last_used_at: null }),
          wireGrant({ id: 'g-revoked', token_prefix: 'cccccccccccc', revoked_at: ago(1000) }),
        ],
      }),
    ...routes,
  });
  const view = render(
    <MemoryRouter initialEntries={['/agents']}>
      <ToastProvider>
        <Routes>
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/connect" element={<p>Connect page</p>} />
          <Route path="/permissions" element={<p>Permissions page</p>} />
        </Routes>
        <Where />
      </ToastProvider>
    </MemoryRouter>,
  );
  return { api, ...view };
}

/** The agent's row in the table, found by its name cell. */
const row = async (name: string) =>
  (await screen.findByText(name, { selector: 'th[scope="row"] span' })).closest('tr') as HTMLElement;

/** Opens the agent's Manage drawer. */
const manage = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(within(await row(name)).getByRole('button', { name: `Manage ${name}` }));
  return screen.findByRole('dialog', { name });
};

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('AgentsPage', () => {
  it('lists agents with their client type, added date, access and last request, from the real endpoints', async () => {
    const { api } = renderPage();

    const app = within(await row('Claude'));
    expect(app.getByText('AI app (OAuth)')).toBeInTheDocument();
    expect(app.getByText('Active')).toBeInTheDocument();
    expect(app.getByText('1 min ago')).toBeInTheDocument();
    expect(app.getByText(/^Added [A-Z][a-z]{2} \d{1,2}, \d{4}$/)).toBeInTheDocument();

    const token = within(await row('Claude Code laptop'));
    expect(token.getByText('Token')).toBeInTheDocument();
    expect(token.getByText('Active')).toBeInTheDocument();
    // The latest use of any live grant: the 3 h old one.
    expect(token.getByText('3 h ago')).toBeInTheDocument();

    expect(screen.getByText('2 connected')).toBeInTheDocument();
    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(
      expect.arrayContaining([
        'GET /v1/dashboard/agents',
        'GET /v1/dashboard/rules',
        'GET /v1/dashboard/agents/a-claude/grants',
        'GET /v1/dashboard/agents/a-code/grants',
      ]),
    );
  });

  it('has exactly one "Add agent" primary action, linking to /connect, and no second creation button', async () => {
    const user = userEvent.setup();
    renderPage({ admin: true });
    await row('Claude');

    const add = screen.getAllByRole('link', { name: 'Add agent' });
    expect(add).toHaveLength(1);
    expect(add[0]).toHaveAttribute('href', '/connect');
    expect(add[0]).toHaveClass('bg-gp-primary');
    // New token agent moved into the Add agent flow's connection help.
    expect(screen.queryByRole('button', { name: 'New token agent' })).not.toBeInTheDocument();

    await user.click(add[0]);
    expect(screen.getByText('Connect page')).toBeInTheDocument();
  });

  it('says "No access" for an agent without live grants and "Never" when it has made no request', async () => {
    renderPage({ routes: { 'GET /v1/dashboard/agents/a-code/grants': () => json(200, { grants: [] }) } });

    const token = within(await row('Claude Code laptop'));
    expect(token.getByText('No access')).toBeInTheDocument();
    expect(token.getByText('Never')).toBeInTheDocument();
    expect(token.queryByText('Active')).not.toBeInTheDocument();
  });

  it("doesn't hide the other agents when one agent's grants fail to load, and says its access is unknown", async () => {
    const user = userEvent.setup();
    renderPage({ routes: { 'GET /v1/dashboard/agents/a-code/grants': () => apiError(500, 'internal_error') } });

    expect(within(await row('Claude Code laptop')).getByText('Unknown')).toBeInTheDocument();
    expect(within(await row('Claude')).getByText('Active')).toBeInTheDocument();

    const drawer = await manage(user, 'Claude Code laptop');
    expect(within(drawer).getByText("Couldn't load the tokens for this agent.")).toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('filters the table by name, and says when nothing matches', async () => {
    const user = userEvent.setup();
    renderPage();
    await row('Claude');

    const search = screen.getByRole('searchbox', { name: 'Search agents' });
    await user.type(search, 'laptop');
    expect(screen.getByText('Claude Code laptop', { selector: 'th[scope="row"] span' })).toBeInTheDocument();
    expect(screen.queryByText('Claude', { selector: 'th[scope="row"] span' })).not.toBeInTheDocument();

    await user.clear(search);
    await user.type(search, 'nobody');
    expect(screen.getByText(/No agents match/)).toHaveTextContent('No agents match “nobody”.');
    // The count is of the workspace's agents, not of the search.
    expect(screen.getByText('2 connected')).toBeInTheDocument();
  });

  it('opens a Manage drawer with live grants, the Permissions row and Activity, leaving revoked grants out', async () => {
    const user = userEvent.setup();
    renderPage();

    const drawer = within(await manage(user, 'Claude Code laptop'));
    const items = within(drawer.getByRole('list', { name: 'Access for Claude Code laptop' })).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Token gp_agt_aaaaaaaaaaaa…');
    expect(items[0]).toHaveTextContent(/Last used 3 h ago/);
    expect(items[1]).toHaveTextContent(/Last used never/);
    expect(screen.queryByText(/cccccccccccc/)).not.toBeInTheDocument();

    expect(drawer.getByRole('link', { name: /Review permissions/ })).toHaveAttribute(
      'href',
      '/permissions#agent-a-code',
    );
    expect(drawer.getByRole('link', { name: /View activity/ })).toHaveAttribute('href', '/activity');

    await user.click(drawer.getByRole('link', { name: /Review permissions/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/permissions#agent-a-code');
  });

  it('offers Create token for token agents, not for OAuth apps', async () => {
    const user = userEvent.setup();
    renderPage();

    const app = within(await manage(user, 'Claude'));
    expect(app.getByText('App sign-in')).toBeInTheDocument();
    expect(app.queryByRole('button', { name: /Create token/ })).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(
      within(await manage(user, 'Claude Code laptop')).getByRole('button', {
        name: 'Create token for Claude Code laptop',
      }),
    ).toBeInTheDocument();
  });

  it('shows an empty state with Add agent inside the panel, and still one primary action', async () => {
    renderPage({ agents: [] });

    const panel = await screen.findByRole('region', { name: 'Agents' });
    expect(await within(panel).findByRole('heading', { name: 'No agents yet' })).toBeInTheDocument();
    const links = screen.getAllByRole('link', { name: 'Add agent' });
    for (const link of links) expect(link).toHaveAttribute('href', '/connect');
    expect(within(panel).getByRole('link', { name: 'Add agent' })).not.toHaveClass('bg-gp-primary');
    expect(links.filter((link) => link.classList.contains('bg-gp-primary'))).toHaveLength(1);
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('shows a load failure with a retry', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderPage({
      routes: {
        'GET /v1/dashboard/agents': () =>
          fail ? apiError(500, 'internal_error', 'Server broke') : json(200, { agents: AGENTS }),
      },
    });

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the agents: Server broke");
    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await row('Claude')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Create token', () => {
  const tokenRoutes = () => ({
    'POST /v1/dashboard/agents/a-code/grants': () =>
      json(201, {
        grant: wireGrant({ id: 'g-new', token_prefix: NEW_ID }),
        token: TOKEN,
        mcp_url: 'https://gatepoint.test/mcp',
        claude_code_command: COMMAND,
      }),
  });

  /** Opens the Create token dialog from the agent's drawer (opening the drawer first if needed). */
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    if (!screen.queryByRole('dialog', { name: 'Claude Code laptop' })) await manage(user, 'Claude Code laptop');
    await user.click(await screen.findByRole('button', { name: 'Create token for Claude Code laptop' }));
    return screen.findByRole('dialog', { name: 'Create a token for Claude Code laptop' });
  };

  const tokenDialogGone = () =>
    waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /token for Claude Code laptop/i })).not.toBeInTheDocument(),
    );

  const storedText = () =>
    JSON.stringify([
      { ...window.localStorage },
      { ...window.sessionStorage },
      window.location.href,
      screen.getByTestId('where').textContent,
    ]);

  it('creates nothing until the person confirms', async () => {
    const user = userEvent.setup();
    const { api } = renderPage({ routes: tokenRoutes() });

    const dialog = await openDialog(user);
    expect(dialog).toHaveTextContent("You'll see the token once");
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await tokenDialogGone();
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('shows the token once with the Claude Code command and a clear warning', async () => {
    const user = userEvent.setup();
    const { api } = renderPage({ routes: tokenRoutes() });

    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));

    const shown = await screen.findByRole('dialog', { name: 'Token for Claude Code laptop' });
    expect(within(shown).getByText(/You won't see this token again/)).toBeInTheDocument();
    expect(within(shown).getByRole('button', { name: 'Copy the token' })).toBeInTheDocument();
    expect(within(shown).getByRole('button', { name: 'Copy the Claude Code command' })).toBeInTheDocument();
    expect(within(shown).getByText(TOKEN)).toBeInTheDocument();
    expect(within(shown).getByText(COMMAND)).toBeInTheDocument();

    await user.click(within(shown).getByRole('button', { name: 'Copy the token' }));
    expect(await navigator.clipboard.readText()).toBe(TOKEN);

    const posts = api.calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe('http://gateway.test/v1/dashboard/agents/a-code/grants');
    expect(posts[0].headers['x-csrf-token']).toBe('csrf-token');
  });

  it('never shows the token again: not after Done, not when the dialog is reopened, not after leaving the page', async () => {
    const user = userEvent.setup();
    const { api, unmount } = renderPage({ routes: tokenRoutes() });

    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Create token' }));
    const shown = await screen.findByRole('dialog', { name: 'Token for Claude Code laptop' });
    expect(within(shown).getByText(TOKEN)).toBeInTheDocument();
    // Not in the address, local storage or session storage while it is on screen either.
    expect(storedText()).not.toContain(`gp_agt_${NEW_ID}_`);

    await user.click(within(shown).getByRole('button', { name: 'Done' }));
    await tokenDialogGone();
    expect(document.body).not.toHaveTextContent(TOKEN);
    expect(document.body).not.toHaveTextContent('claude mcp add');

    // The list refreshed to include the new grant, without the token.
    await waitFor(() =>
      expect(
        api.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/a-code/grants')).length,
      ).toBeGreaterThan(1),
    );

    // Reopening starts from the confirm step: no token, and nothing is created until asked.
    const again = await openDialog(user);
    expect(again).not.toHaveTextContent('gp_agt_');
    expect(api.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(storedText()).not.toContain(`gp_agt_${NEW_ID}_`);
    await user.click(within(again).getByRole('button', { name: 'Cancel' }));

    // Leaving the page and coming back (a reload) shows nothing either.
    unmount();
    expect(document.body).not.toHaveTextContent(TOKEN);
    renderPage({ routes: tokenRoutes() });
    await row('Claude Code laptop');
    expect(document.body).not.toHaveTextContent(TOKEN);
    expect(storedText()).not.toContain(`gp_agt_${NEW_ID}_`);
  });

  it('closes without a token when the person presses Escape after seeing it', async () => {
    const user = userEvent.setup();
    renderPage({ routes: tokenRoutes() });

    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Create token' }));
    await screen.findByText(TOKEN);
    await user.keyboard('{Escape}');

    await tokenDialogGone();
    expect(document.body).not.toHaveTextContent(TOKEN);
  });

  it('shows the error and no token when creating fails, and lets the person try again', async () => {
    const user = userEvent.setup();
    renderPage({
      routes: {
        'POST /v1/dashboard/agents/a-code/grants': () =>
          apiError(404, 'agent_not_found', 'Agent not found for this tenant.'),
      },
    });

    const dialog = await openDialog(user);
    await user.click(within(dialog).getByRole('button', { name: 'Create token' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Agent not found for this tenant.');
    expect(document.body).not.toHaveTextContent('claude mcp add');
    expect(screen.queryByRole('button', { name: 'Copy the token' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create token' })).toBeEnabled();
  });
});

describe('Revoke', () => {
  const REVOKE_G1 = 'Revoke Token gp_agt_aaaaaaaaaaaa… for Claude Code laptop';

  it('asks first, then calls DELETE for that grant and refreshes the list', async () => {
    const user = userEvent.setup();
    let revoked = false;
    const { api } = renderPage({
      routes: {
        'GET /v1/dashboard/agents/a-code/grants': () =>
          json(200, {
            grants: revoked
              ? [wireGrant({ id: 'g-old', token_prefix: 'bbbbbbbbbbbb' })]
              : [wireGrant(), wireGrant({ id: 'g-old', token_prefix: 'bbbbbbbbbbbb' })],
          }),
        'DELETE /v1/dashboard/agents/a-code/grants/g1': () => {
          revoked = true;
          return json(200, { revoked: true, grant: wireGrant({ revoked_at: ago(0) }) });
        },
      },
    });

    await user.click(within(await manage(user, 'Claude Code laptop')).getByRole('button', { name: REVOKE_G1 }));
    const dialog = await screen.findByRole('dialog', { name: 'Revoke Token gp_agt_aaaaaaaaaaaa…?' });
    expect(dialog).toHaveTextContent('stops working straight away');
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(screen.queryByText('Token gp_agt_aaaaaaaaaaaa…')).not.toBeInTheDocument());
    const deletes = api.calls.filter((call) => call.method === 'DELETE');
    expect(deletes).toHaveLength(1);
    expect(deletes[0].url).toBe('http://gateway.test/v1/dashboard/agents/a-code/grants/g1');
    expect(deletes[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(screen.getByText('Token gp_agt_bbbbbbbbbbbb…')).toBeInTheDocument();
  });

  it('sends nothing when the person cancels', async () => {
    const user = userEvent.setup();
    const { api } = renderPage();

    await user.click(within(await manage(user, 'Claude Code laptop')).getByRole('button', { name: REVOKE_G1 }));
    const dialog = await screen.findByRole('dialog', { name: /^Revoke / });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Revoke / })).not.toBeInTheDocument());
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(screen.getByText('Token gp_agt_aaaaaaaaaaaa…')).toBeInTheDocument();
  });

  it('keeps the grant and says why when the gateway refuses', async () => {
    const user = userEvent.setup();
    renderPage({
      routes: {
        'DELETE /v1/dashboard/agents/a-code/grants/g1': () =>
          apiError(403, 'insufficient_role', "Only the grant's owner or an ADMIN can revoke it."),
      },
    });

    await user.click(within(await manage(user, 'Claude Code laptop')).getByRole('button', { name: REVOKE_G1 }));
    const dialog = await screen.findByRole('dialog', { name: /^Revoke / });
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Only the person who made this access, or a workspace admin, can revoke it.',
    );
    expect(screen.getAllByText('Token gp_agt_aaaaaaaaaaaa…').length).toBeGreaterThan(0);
  });
});

// Deleting an agent lived on the old /agents/:id/settings page, which now redirects here.
describe('Delete agent', () => {
  it('is for admins only, and tells everyone else who can do it', async () => {
    const user = userEvent.setup();
    renderPage({ admin: false });

    const drawer = within(await manage(user, 'Claude Code laptop'));
    expect(drawer.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
    expect(drawer.getByText('Only workspace admins can delete an agent.')).toBeInTheDocument();
  });

  it('asks first, then calls DELETE for that agent, closes the drawer and drops it from the list', async () => {
    const user = userEvent.setup();
    let deleted = false;
    const { api } = renderPage({
      admin: true,
      routes: {
        'GET /v1/dashboard/agents': () => json(200, { agents: deleted ? [AGENTS[0]] : AGENTS }),
        'DELETE /v1/dashboard/agents/a-code': () => {
          deleted = true;
          return json(200, { deleted: true, deleted_at: ago(0) });
        },
      },
    });

    await user.click(
      within(await manage(user, 'Claude Code laptop')).getByRole('button', { name: 'Delete Claude Code laptop' }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Delete Claude Code laptop?' });
    expect(dialog).toHaveTextContent('its tokens and its own rules');
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Delete agent' }));

    await waitFor(() =>
      expect(screen.queryByText('Claude Code laptop', { selector: 'th[scope="row"] span' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const deletes = api.calls.filter((call) => call.method === 'DELETE');
    expect(deletes.map((call) => call.path)).toEqual(['/v1/dashboard/agents/a-code']);
    expect(deletes[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(await row('Claude')).toBeInTheDocument();
  });

  it('sends nothing when the person cancels, and keeps the agent when the gateway refuses', async () => {
    const user = userEvent.setup();
    const { api } = renderPage({
      admin: true,
      routes: { 'DELETE /v1/dashboard/agents/a-code': () => apiError(500, 'internal', 'Gateway unavailable.') },
    });

    await user.click(
      within(await manage(user, 'Claude Code laptop')).getByRole('button', { name: 'Delete Claude Code laptop' }),
    );
    const confirm = await screen.findByRole('dialog', { name: 'Delete Claude Code laptop?' });
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Delete Claude Code laptop?' })).not.toBeInTheDocument(),
    );
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Delete Claude Code laptop' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Claude Code laptop?' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete agent' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Gateway unavailable.');
    expect(screen.getByText('Claude Code laptop', { selector: 'th[scope="row"] span' })).toBeInTheDocument();
  });
});
