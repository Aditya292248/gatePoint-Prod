// The Connect an agent page (/connect) against a stubbed gateway: the copy button copies the exact
// /mcp URL the gateway reports, a local or plain-http URL gets a warning that ChatGPT and Claude need
// public HTTPS (with the README's tunnel steps), the chooser switches the panel to each client's own steps, settings link and
// commands, ?client= deep links (also while the page is open) pick the client, and the requirements,
// token setup and other help sit in "Requirements and connection help". Admins can add a token agent
// there and go straight on to its token. The Claude tab has the silent tutorial video, muted and not
// autoplaying.
// Negative cases: a public HTTPS URL gets no warning, nor does Claude Code on a local one; a failed
// load shows no address or commands to copy; only the chosen client's steps show; no other tab has
// the video; a member gets no New token agent (and is told who can); a refused create shows the
// gateway's reason and creates no token.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { OnboardingState } from '../../../services/dashboardApi';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import {
  CHATGPT_SETTINGS_URL,
  CLAUDE_SETTINGS_URL,
  CLAUDE_VIDEO,
  TUNNEL_DOCS_URL,
  publicHttpsProblem,
} from './clients';
import ConnectPage from './ConnectPage';

const MCP_URL = 'https://gatepoint.example.test/mcp';
const COMMAND = `claude mcp add --transport http gatepoint ${MCP_URL}`;
const TOKEN_COMMAND = `${COMMAND} --header "Authorization: Bearer gp_agt_..."`;

const onboarding: OnboardingState = {
  mcp_url: MCP_URL,
  gmail: { connected: false, email: null, can_connect: true },
  client: { connected: false },
};

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

function renderPage(
  path = '/connect',
  {
    respond = () => json(200, onboarding),
    admin = false,
    routes = {},
  }: {
    respond?: () => Response;
    admin?: boolean;
    routes?: Parameters<typeof stubFetch>[0];
  } = {},
) {
  const api = stubFetch({
    'GET /v1/dashboard/onboarding': respond,
    'GET /v1/dashboard/rules': () =>
      json(200, { can_edit: admin, agents: [], connectors: [{ id: 'gmail', name: 'Gmail' }] }),
    ...routes,
  });
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/connect" element={<ConnectPage />} />
        <Route path="/agents" element={<p>Agents page</p>} />
      </Routes>
    </MemoryRouter>,
  );
  return api;
}

const HTTPS_WARNING = 'ChatGPT and Claude need a public HTTPS address';
const withUrl = (mcpUrl: string) => () => json(200, { ...onboarding, mcp_url: mcpUrl });

const chooser = () => screen.getByRole('tablist', { name: 'Choose a client' });
const choice = (name: string) => within(chooser()).getByRole('tab', { name });
/** The client's panel, once the server address has loaded into it. */
const panel = async (client: string) => {
  const region = await screen.findByRole('tabpanel', { name: `Connect ${client}` });
  await within(region).findByRole('button', { name: 'Copy the server address' });
  return region;
};
const steps = (region: HTMLElement) =>
  within(within(region).getAllByRole('list')[0])
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);
const help = (region: HTMLElement) => region.querySelector('details') as HTMLDetailsElement;

describe('ConnectPage', () => {
  it('is the Connect an agent flow: the server address and the chosen client steps, with a way back to Agents', async () => {
    const user = userEvent.setup();
    const api = renderPage();

    expect(screen.getByRole('heading', { level: 1, name: 'Connect an agent' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to agents' })).toHaveAttribute('href', '/agents');

    const copy = await screen.findByRole('button', { name: 'Copy the server address' });
    expect(screen.getByText(MCP_URL)).toBeInTheDocument();
    await user.click(copy);

    expect(await navigator.clipboard.readText()).toBe(MCP_URL);
    expect(copy).toHaveTextContent('Copied');
    expect(api.calls.map((call) => call.path)).toEqual(
      expect.arrayContaining(['/v1/dashboard/onboarding', '/v1/dashboard/rules']),
    );
    expect(api.calls.every((call) => call.method === 'GET')).toBe(true);
    // A public HTTPS address needs no tunnel.
    expect(screen.queryByText(HTTPS_WARNING)).not.toBeInTheDocument();
  });

  it('shows ChatGPT first, with its steps and a link to its plugin settings', async () => {
    renderPage();

    const region = await panel('ChatGPT');
    expect(choice('ChatGPT')).toHaveAttribute('aria-selected', 'true');
    expect(choice('Claude')).toHaveAttribute('aria-selected', 'false');
    expect(steps(region)).toEqual(['Open Plugins', 'Add Gatepoint', 'Sign in and allow']);
    expect(within(region).getByText(/Add custom MCP server/)).toBeInTheDocument();
    const settings = within(region).getByRole('link', { name: /Open ChatGPT plugins/ });
    expect(settings).toHaveAttribute('href', CHATGPT_SETTINGS_URL);
    expect(settings).toHaveAttribute('target', '_blank');
    expect(within(region).queryByText(/claude mcp add/)).not.toBeInTheDocument();
    // The plan requirements are in the help, not in the steps.
    expect(within(help(region)).getByText(/Business, Enterprise or Edu/)).toBeInTheDocument();
  });

  it('switches the steps when another client is chosen', async () => {
    const user = userEvent.setup();
    renderPage();
    const before = steps(await panel('ChatGPT'));

    await user.click(choice('Claude'));

    const region = await panel('Claude');
    expect(choice('Claude')).toHaveAttribute('aria-selected', 'true');
    expect(choice('ChatGPT')).toHaveAttribute('aria-selected', 'false');
    expect(steps(region)).toEqual(['Open connector settings', 'Add a custom connector', 'Connect and sign in']);
    expect(steps(region)).not.toEqual(before);
    expect(within(region).getByRole('link', { name: /Open Claude settings/ })).toHaveAttribute(
      'href',
      CLAUDE_SETTINGS_URL,
    );
    expect(screen.queryByRole('region', { name: 'Connect ChatGPT' })).not.toBeInTheDocument();
    expect(screen.queryByText('Open Plugins')).not.toBeInTheDocument();
  });

  it('shows the Claude tutorial video on the Claude tab, muted, with controls and nothing playing on its own', async () => {
    renderPage('/connect?client=claude');

    const region = await panel('Claude');
    const figure = within(region).getByRole('figure', { name: CLAUDE_VIDEO.label });
    const video = figure.querySelector('video') as HTMLVideoElement;
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute('src', CLAUDE_VIDEO.src);
    expect(video).toHaveAttribute('poster', CLAUDE_VIDEO.poster);
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('playsinline');
    expect(video).toHaveAttribute('preload', 'metadata');
    expect(video.muted).toBe(true);
    expect(video).not.toHaveAttribute('autoplay');
  });

  it.each(['ChatGPT', 'Claude Code', 'Custom client'])('shows no tutorial video on the %s tab', async (tab) => {
    const user = userEvent.setup();
    renderPage('/connect?client=claude');
    await panel('Claude');

    await user.click(choice(tab));

    const region = await panel(tab === 'Custom client' ? 'a custom client' : tab);
    expect(region.querySelector('video')).toBeNull();
    expect(within(region).queryByText(CLAUDE_VIDEO.label)).not.toBeInTheDocument();
  });

  it('shows the Claude Code command, and the token variant under connection help', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: 'Claude Code' }));

    const region = await panel('Claude Code');
    expect(steps(region)).toEqual(['Run this command', 'Sign in']);
    expect(within(region).getByText(COMMAND)).toBeInTheDocument();
    await user.click(within(region).getByRole('button', { name: 'Copy the Claude Code command' }));
    expect(await navigator.clipboard.readText()).toBe(COMMAND);

    const details = help(region);
    expect(details.open).toBe(false);
    await user.click(within(details).getByText('Requirements and connection help'));
    expect(details.open).toBe(true);
    expect(within(details).getByText(TOKEN_COMMAND)).toBeInTheDocument();
    await user.click(within(details).getByRole('button', { name: 'Copy the command with a token header' }));
    expect(await navigator.clipboard.readText()).toBe(TOKEN_COMMAND);
  });

  it('offers a custom client with the same server address', async () => {
    const user = userEvent.setup();
    renderPage();
    await panel('ChatGPT');

    await user.click(choice('Custom client'));

    const region = await panel('a custom client');
    expect(choice('Custom client')).toHaveAttribute('aria-selected', 'true');
    expect(choice('ChatGPT')).toHaveAttribute('aria-selected', 'false');
    expect(within(region).getByText(MCP_URL)).toBeInTheDocument();
    expect(steps(region)).toEqual(['Add a remote MCP server', 'Sign in with OAuth']);
  });

  it('opens the client named in ?client=', async () => {
    renderPage('/connect?client=claude-code');

    expect(await panel('Claude Code')).toBeInTheDocument();
    expect(choice('Claude Code')).toHaveAttribute('aria-selected', 'true');
  });

  it('falls back to the first client for an unknown ?client=', async () => {
    renderPage('/connect?client=constructor');

    expect(await panel('ChatGPT')).toBeInTheDocument();
  });

  it('follows a link to another ?client= while the page is open', async () => {
    const user = userEvent.setup();
    stubFetch({
      'GET /v1/dashboard/onboarding': () => json(200, onboarding),
      'GET /v1/dashboard/rules': () => json(200, { can_edit: false, agents: [] }),
    });
    render(
      <MemoryRouter initialEntries={['/connect?client=chatgpt']}>
        <Routes>
          <Route
            path="/connect"
            element={
              <>
                <Link to="/connect?client=claude-code">Set up Claude Code</Link>
                <ConnectPage />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    await panel('ChatGPT');
    await user.click(screen.getByRole('link', { name: 'Set up Claude Code' }));

    expect(await panel('Claude Code')).toBeInTheDocument();
    expect(choice('Claude Code')).toHaveAttribute('aria-selected', 'true');
  });

  it("names the gateway's tools when it says to switch off the client's own connectors, and keeps the approval guidance", async () => {
    renderPage();

    const details = help(await panel('ChatGPT'));
    const own = within(details).getByRole('region', { name: "Switch off the client's own connectors" });
    expect(own).toHaveTextContent('If the client has its own connector for Gmail turned on');
    const needsYou = within(details).getByRole('region', { name: 'When a request needs you' });
    expect(needsYou).toHaveTextContent('waits in Approvals until you approve or deny it');
    expect(within(needsYou).getByRole('link', { name: 'Open Approvals' })).toHaveAttribute('href', '/approvals');
    expect(needsYou).toHaveTextContent("Approval cards in Slack aren't available yet");
    expect(document.body.textContent).not.toMatch(/cannot send email/);
  });

  it('shows an error with a retry and nothing to copy when the address cannot be loaded', async () => {
    const user = userEvent.setup();
    let fail = true;
    renderPage('/connect', { respond: () => (fail ? apiError(500, 'internal') : json(200, onboarding)) });

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your server address");
    expect(screen.queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Open Plugins')).not.toBeInTheDocument();

    fail = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Copy the server address' })).toBeInTheDocument();
  });
});

describe('New token agent', () => {
  it('is for admins only; members are told who can create one', async () => {
    renderPage('/connect?client=claude-code', { admin: false });

    const details = help(await panel('Claude Code'));
    expect(within(details).queryByRole('button', { name: 'New token agent' })).not.toBeInTheDocument();
    expect(details).toHaveTextContent('Only workspace admins can create a token agent.');
  });

  it('is not offered for clients that sign in only', async () => {
    renderPage('/connect?client=chatgpt', { admin: true });

    const details = help(await panel('ChatGPT'));
    expect(within(details).queryByRole('button', { name: 'New token agent' })).not.toBeInTheDocument();
  });

  it('creates the agent with its name through POST /v1/dashboard/agents, then goes on to its token', async () => {
    const user = userEvent.setup();
    const api = renderPage('/connect?client=claude-code', {
      admin: true,
      routes: {
        'POST /v1/dashboard/agents': () => json(201, { agent: { id: 'a-new', name: 'Build bot' } }),
      },
    });

    const details = help(await panel('Claude Code'));
    await user.click(within(details).getByText('Requirements and connection help'));
    await user.click(await within(details).findByRole('button', { name: 'New token agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'New token agent' });
    await user.type(within(dialog).getByLabelText('Name'), '  Build bot ');
    await user.click(within(dialog).getByRole('button', { name: 'Create agent' }));

    expect(await screen.findByRole('dialog', { name: 'Create a token for Build bot' })).toBeInTheDocument();
    const post = api.calls.find((call) => call.method === 'POST' && call.path === '/v1/dashboard/agents');
    expect(post?.body).toEqual({ name: 'Build bot' });
    expect(post?.headers['x-csrf-token']).toBe('test-csrf');
    // Only the agent exists so far: no token was created without a click.
    expect(api.calls.filter((call) => call.path.endsWith('/grants') && call.method === 'POST')).toHaveLength(0);
  });

  it('shows the gateway message when it refuses', async () => {
    const user = userEvent.setup();
    renderPage('/connect?client=claude-code', {
      admin: true,
      routes: {
        'POST /v1/dashboard/agents': () =>
          apiError(400, 'invalid_request', 'Agent name must be at most 128 characters'),
      },
    });

    const details = help(await panel('Claude Code'));
    await user.click(within(details).getByText('Requirements and connection help'));
    await user.click(await within(details).findByRole('button', { name: 'New token agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'New token agent' });
    await user.click(within(dialog).getByRole('button', { name: 'Create agent' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Agent name must be at most 128 characters');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Create a token/ })).not.toBeInTheDocument());
  });
});

describe('Public HTTPS warning', () => {
  const LOCAL = 'http://localhost:3000/mcp';

  it('warns on a localhost address, links the tunnel steps, and still shows the address to copy', async () => {
    const user = userEvent.setup();
    renderPage('/connect', { respond: withUrl(LOCAL) });

    const region = await panel('ChatGPT');
    const warning = within(region).getByRole('note');
    expect(warning).toHaveTextContent(HTTPS_WARNING);
    expect(warning).toHaveTextContent('This address only works on this computer.');
    const tunnel = within(warning).getByRole('link', { name: /Set up a tunnel/ });
    expect(tunnel).toHaveAttribute('href', TUNNEL_DOCS_URL);
    expect(tunnel).toHaveAttribute('target', '_blank');

    await user.click(within(region).getByRole('button', { name: 'Copy the server address' }));
    expect(await navigator.clipboard.readText()).toBe(LOCAL);

    await user.click(choice('Claude'));
    expect(within(await panel('Claude')).getByRole('note')).toHaveTextContent(HTTPS_WARNING);
  });

  it('warns on a plain-http public address', async () => {
    renderPage('/connect?client=claude', { respond: withUrl('http://gatepoint.example.test/mcp') });

    const warning = within(await panel('Claude')).getByRole('note');
    expect(warning).toHaveTextContent('This address is plain http, not HTTPS.');
  });

  it('does not warn for Claude Code, which runs on this computer', async () => {
    renderPage('/connect?client=claude-code', { respond: withUrl(LOCAL) });

    const region = await panel('Claude Code');
    expect(within(region).queryByText(HTTPS_WARNING)).not.toBeInTheDocument();
    expect(within(region).getByText(`claude mcp add --transport http gatepoint ${LOCAL}`)).toBeInTheDocument();
  });

  it('does not warn for a public HTTPS address on any client', async () => {
    const user = userEvent.setup();
    renderPage('/connect', { respond: withUrl('https://abc-def.trycloudflare.com/mcp') });

    for (const client of ['ChatGPT', 'Claude', 'Custom client']) {
      await user.click(choice(client));
      const region = await panel(client === 'Custom client' ? 'a custom client' : client);
      expect(within(region).queryByText(HTTPS_WARNING)).not.toBeInTheDocument();
    }
  });
});

describe('publicHttpsProblem', () => {
  it.each([
    ['http://localhost:3000/mcp', 'local'],
    ['https://localhost/mcp', 'local'],
    ['http://127.0.0.1:3000/mcp', 'local'],
    ['http://[::1]:3000/mcp', 'local'],
    ['http://gatepoint.localhost/mcp', 'local'],
    ['http://0.0.0.0:3000/mcp', 'local'],
    ['https://localhost./mcp', 'local'],
    // Private and link-local addresses: HTTPS doesn't help, ChatGPT and Claude still can't reach them.
    ['https://192.168.1.5/mcp', 'local'],
    ['https://10.0.0.2/mcp', 'local'],
    ['https://172.16.4.1/mcp', 'local'],
    ['https://169.254.10.10/mcp', 'local'],
    ['https://gatepoint.local/mcp', 'local'],
    ['https://[fd12:3456::1]/mcp', 'local'],
    ['https://[fe80::1]/mcp', 'local'],
    ['https://[::ffff:127.0.0.1]/mcp', 'local'],
    // Public addresses next to the private ranges are not local.
    ['https://172.32.0.1/mcp', null],
    ['https://8.8.8.8/mcp', null],
    ['not a url', 'local'],
    ['http://gatepoint.example.test/mcp', 'http'],
    ['https://gatepoint.example.test/mcp', null],
    ['https://abc-def.trycloudflare.com/mcp', null],
    // A public host that only starts like a loopback one.
    ['https://localhost.example.test/mcp', null],
    ['https://127.example.test/mcp', null],
  ] as const)('%s -> %s', (url, expected) => {
    expect(publicHttpsProblem(url)).toBe(expected);
  });
});
