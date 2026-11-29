// The Agents page against a stubbed gateway: it lists agents (name, OAuth app vs token agent, created,
// last used from their grants) with a link to each one's row in Permissions and a "Connect an agent"
// link to /connect; "Create token" posts a grant and shows the token once with a ready-made Claude
// Code command; grants can be revoked after a confirm; admins can add a token agent.
// Negative cases: the token is shown once. After Done, after reopening the dialog and after leaving the
// page and coming back it is never shown again, and it is never in local storage, session storage or
// the address. Cancel creates nothing and revokes nothing; OAuth apps get no Create token; a failed
// create shows no token; one agent whose grants cannot be loaded does not hide the others. Only an admin
// can delete an agent, only after a confirm, and a refused delete keeps the agent.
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
        </Routes>
        <Where />
      </ToastProvider>
    </MemoryRouter>,
  );
  return { api, ...view };
}

const card = async (name: string) =>
  (await screen.findByRole('heading', { name, level: 2 })).closest('li') as HTMLElement;

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=csrf-token; path=/';
});

describe('AgentsPage', () => {
  it('lists agents with their kind, created date and last use, from the real endpoints', async () => {
    const { api } = renderPage();

    const app = within(await card('Claude'));
    expect(app.getByText('App you signed in to')).toBeInTheDocument();
    expect(app.getByText(/Last used 1 min ago/, { selector: 'p' })).toBeInTheDocument();
    expect(app.getByText(/Created [A-Z][a-z]{2} \d{1,2}, \d{4}/, { selector: 'p' })).toBeInTheDocument();

    const token = within(await card('Claude Code laptop'));
    expect(token.getByText('Token agent')).toBeInTheDocument();
    // The latest use of any live grant: the 3 h old one.
    expect(token.getByText(/Last used 3 h ago/, { selector: 'p' })).toBeInTheDocument();

    expect(api.calls.map((call) => `${call.method} ${call.path}`)).toEqual(
      expect.arrayContaining([
        'GET /v1/dashboard/agents',
        'GET /v1/dashboard/rules',
        'GET /v1/dashboard/agents/a-claude/grants',
        'GET /v1/dashboard/agents/a-code/grants',
      ]),
    );
  });

  it("links each agent to its row in Permissions and offers 'Connect an agent'", async () => {
    const user = userEvent.setup();
    renderPage();

    const token = within(await card('Claude Code laptop'));
    expect(token.getByRole('link', { name: 'Permissions for Claude Code laptop' })).toHaveAttribute(
      'href',
      '/permissions#agent-a-code',
    );
    expect(within(await card('Claude')).getByRole('link', { name: 'Permissions for Claude' })).toHaveAttribute(
      'href',
      '/permissions#agent-a-claude',
    );

    await user.click(screen.getByRole('link', { name: 'Connect an agent' }));
    expect(screen.getByText('Connect page')).toBeInTheDocument();
  });

  it('shows an empty state that points to /connect', async () => {
    renderPage({ agents: [] });

    expect(await screen.findByText('No agents yet')).toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Connect an agent' })) {
      expect(link).toHaveAttribute('href', '/connect');
    }
  });

  it('lists live grants with created and last used, and leaves revoked ones out', async () => {
    renderPage();

    const grants = within(await screen.findByRole('list', { name: 'Access for Claude Code laptop' }));
    const items = grants.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Token gp_agt_aaaaaaaaaaaa…');
    expect(items[0]).toHaveTextContent(/Last used 3 h ago/);
    expect(items[1]).toHaveTextContent(/Last used never/);
    expect(screen.queryByText(/cccccccccccc/)).not.toBeInTheDocument();

    const app = within(await screen.findByRole('list', { name: 'Access for Claude' }));
    expect(app.getByText('App sign-in')).toBeInTheDocument();
  });

  it("doesn't hide the other agents when one agent's grants fail to load", async () => {
    renderPage({ routes: { 'GET /v1/dashboard/agents/a-code/grants': () => apiError(500, 'internal_error') } });

    expect(
      within(await card('Claude Code laptop')).getByText("Couldn't load the tokens for this agent."),
    ).toBeInTheDocument();
    expect(within(await card('Claude')).getByText('App sign-in')).toBeInTheDocument();
  });

  it('offers Create token for token agents, not for OAuth apps', async () => {
    renderPage();

    expect(
      within(await card('Claude Code laptop')).getByRole('button', { name: 'Create token for Claude Code laptop' }),
    ).toBeInTheDocument();
    expect(within(await card('Claude')).queryByRole('button', { name: /Create token/ })).not.toBeInTheDocument();
  });

  it('shows a load failure', async () => {
    renderPage({ routes: { 'GET /v1/dashboard/agents': () => apiError(500, 'internal_error', 'Server broke') } });

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the agents: Server broke');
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

  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Create token for Claude Code laptop' }));
    return screen.findByRole('dialog', { name: 'Create a token for Claude Code laptop' });
  };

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
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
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
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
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
    await card('Claude Code laptop');
    expect(document.body).not.toHaveTextContent(TOKEN);
    expect(storedText()).not.toContain(`gp_agt_${NEW_ID}_`);
  });

  it('closes without a token when the person presses Escape after seeing it', async () => {
    const user = userEvent.setup();
    renderPage({ routes: tokenRoutes() });

    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Create token' }));
    await screen.findByText(TOKEN);
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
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

    await user.click(
      await screen.findByRole('button', { name: 'Revoke Token gp_agt_aaaaaaaaaaaa… for Claude Code laptop' }),
    );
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

    await user.click(
      await screen.findByRole('button', { name: 'Revoke Token gp_agt_aaaaaaaaaaaa… for Claude Code laptop' }),
    );
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);
  });

  it('keeps the grant and says why when the gateway refuses', async () => {
    const user = userEvent.setup();
    renderPage({
      routes: {
        'DELETE /v1/dashboard/agents/a-code/grants/g1': () =>
          apiError(403, 'insufficient_role', "Only the grant's owner or an ADMIN can revoke it."),
      },
    });

    await user.click(
      await screen.findByRole('button', { name: 'Revoke Token gp_agt_aaaaaaaaaaaa… for Claude Code laptop' }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Only the person who made this access, or a workspace admin, can revoke it.',
    );
    expect(screen.getAllByText('Token gp_agt_aaaaaaaaaaaa…').length).toBeGreaterThan(0);
  });
});

describe('New token agent', () => {
  it('is for admins only', async () => {
    renderPage({ admin: false });

    await card('Claude');
    expect(screen.queryByRole('button', { name: 'New token agent' })).not.toBeInTheDocument();
  });

  it('creates the agent with its name through POST /v1/dashboard/agents, then goes on to its token', async () => {
    const user = userEvent.setup();
    const { api } = renderPage({
      admin: true,
      routes: {
        'POST /v1/dashboard/agents': () => json(201, { agent: wireAgent('a-new', 'Build bot') }),
        'GET /v1/dashboard/agents/a-new/grants': () => json(200, { grants: [] }),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'New token agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'New token agent' });
    await user.type(within(dialog).getByLabelText('Name'), '  Build bot ');
    await user.click(within(dialog).getByRole('button', { name: 'Create agent' }));

    const post = api.calls.find((call) => call.method === 'POST' && call.path === '/v1/dashboard/agents');
    await waitFor(() => expect(post).toBeDefined());
    expect(post?.body).toEqual({ name: 'Build bot' });
    expect(post?.headers['x-csrf-token']).toBe('csrf-token');
    expect(await screen.findByRole('dialog', { name: 'Create a token for Build bot' })).toBeInTheDocument();
    // Only the agent exists so far: no token was created without a click.
    expect(api.calls.filter((call) => call.path.endsWith('/grants') && call.method === 'POST')).toHaveLength(0);
  });

  it('shows the gateway message when it refuses', async () => {
    const user = userEvent.setup();
    renderPage({
      admin: true,
      routes: {
        'POST /v1/dashboard/agents': () =>
          apiError(400, 'invalid_request', 'Agent name must be at most 128 characters'),
      },
    });

    await user.click(await screen.findByRole('button', { name: 'New token agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'New token agent' });
    await user.click(within(dialog).getByRole('button', { name: 'Create agent' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Agent name must be at most 128 characters');
  });
});

// Deleting an agent lived on the old /agents/:id/settings page, which now redirects here.
describe('Delete agent', () => {
  it('is for admins only', async () => {
    renderPage({ admin: false });

    await card('Claude');
    expect(screen.queryByRole('button', { name: /^Delete / })).not.toBeInTheDocument();
  });

  it('asks first, then calls DELETE for that agent and drops it from the list', async () => {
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

    await user.click(await screen.findByRole('button', { name: 'Delete Claude Code laptop' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete Claude Code laptop?' });
    expect(dialog).toHaveTextContent('its tokens and its own rules');
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(within(dialog).getByRole('button', { name: 'Delete agent' }));

    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Claude Code laptop' })).not.toBeInTheDocument());
    const deletes = api.calls.filter((call) => call.method === 'DELETE');
    expect(deletes.map((call) => call.path)).toEqual(['/v1/dashboard/agents/a-code']);
    expect(deletes[0].headers['x-csrf-token']).toBe('csrf-token');
    expect(screen.getByRole('heading', { name: 'Claude' })).toBeInTheDocument();
  });

  it('sends nothing when the person cancels, and keeps the agent when the gateway refuses', async () => {
    const user = userEvent.setup();
    const { api } = renderPage({
      admin: true,
      routes: { 'DELETE /v1/dashboard/agents/a-code': () => apiError(500, 'internal', 'Gateway unavailable.') },
    });

    await user.click(await screen.findByRole('button', { name: 'Delete Claude Code laptop' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false);

    await user.click(screen.getByRole('button', { name: 'Delete Claude Code laptop' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete agent' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Gateway unavailable.');
    // Behind the open dialog, so outside the accessibility tree for now.
    expect(screen.getByRole('heading', { name: 'Claude Code laptop', hidden: true })).toBeInTheDocument();
  });
});
