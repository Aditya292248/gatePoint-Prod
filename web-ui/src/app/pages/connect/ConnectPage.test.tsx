// The Connect page against a stubbed gateway: the copy button copies the exact /mcp URL the
// gateway reports, each app's tab shows its own steps, settings link and commands, and the tabs
// work from the keyboard. Negative cases: a failed load shows no link or commands to copy, and
// only the selected tab is in the Tab order. A link to another ?client= switches the open page's tab.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import type { OnboardingState } from '../../../services/dashboardApi';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import { CHATGPT_SETTINGS_URL, CLAUDE_SETTINGS_URL } from './clients';
import ConnectPage from './ConnectPage';

const MCP_URL = 'https://gatepoint.example.test/mcp';

const onboarding: OnboardingState = {
  mcp_url: MCP_URL,
  gmail: { connected: false, email: null, can_connect: true },
  client: { connected: false },
};

beforeEach(() => {
  document.cookie = 'gp_csrf=test-csrf; path=/';
});

function renderPage(path = '/connect', respond = () => json(200, onboarding)) {
  const api = stubFetch({ 'GET /v1/dashboard/onboarding': respond });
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

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const visiblePanel = () => screen.getByRole('tabpanel');

describe('ConnectPage', () => {
  it('copies the exact /mcp URL the gateway reports', async () => {
    const user = userEvent.setup();
    const api = renderPage();

    const copy = await screen.findByRole('button', { name: 'Copy your Gatepoint link' });
    expect(screen.getAllByText(MCP_URL)[0]).toBeInTheDocument();
    await user.click(copy);

    expect(await navigator.clipboard.readText()).toBe(MCP_URL);
    expect(copy).toHaveTextContent('Copied');
    expect(api.calls.map((call) => call.url)).toEqual(['http://gateway.test/v1/dashboard/onboarding']);
  });

  it('shows ChatGPT first, with a link to its connector settings', async () => {
    renderPage();

    expect(await screen.findByRole('tab', { name: /ChatGPT/ })).toHaveAttribute('aria-selected', 'true');
    const panel = visiblePanel();
    expect(within(panel).getByRole('heading', { name: 'Add Gatepoint to ChatGPT' })).toBeInTheDocument();
    expect(within(panel).getByText(/Add custom MCP server/)).toBeInTheDocument();
    expect(within(panel).getByText(/Business, Enterprise or Edu/)).toBeInTheDocument();
    const settings = within(panel).getByRole('link', { name: /Open ChatGPT plugins/ });
    expect(settings).toHaveAttribute('href', CHATGPT_SETTINGS_URL);
    expect(settings).toHaveAttribute('target', '_blank');
    expect(within(panel).queryByText(/claude mcp add/)).not.toBeInTheDocument();
  });

  it('shows the Claude steps and its connector settings link', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: /^Claude claude\.ai/ }));

    const panel = visiblePanel();
    expect(within(panel).getByRole('heading', { name: 'Add Gatepoint to Claude' })).toBeInTheDocument();
    expect(within(panel).getByText(/Add custom connector/)).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: /Open Claude settings/ })).toHaveAttribute(
      'href',
      CLAUDE_SETTINGS_URL,
    );
    expect(screen.queryByRole('heading', { name: 'Add Gatepoint to ChatGPT' })).not.toBeInTheDocument();
  });

  it('shows the Claude Code commands with the /mcp URL, and copies the token variant', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('tab', { name: /Claude Code/ }));

    const panel = visiblePanel();
    const command = `claude mcp add --transport http gatepoint ${MCP_URL}`;
    const tokenCommand = `${command} --header "Authorization: Bearer gp_agt_..."`;
    expect(within(panel).getByText(command)).toBeInTheDocument();
    expect(within(panel).getByText(tokenCommand)).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: /Create a token/ })).toHaveAttribute('href', '/agents');

    await user.click(within(panel).getByRole('button', { name: 'Copy the command with a token header' }));
    expect(await navigator.clipboard.readText()).toBe(tokenCommand);

    await user.click(within(panel).getByRole('button', { name: 'Copy the Claude Code command' }));
    expect(await navigator.clipboard.readText()).toBe(command);
  });

  it('opens the tab named in ?client=', async () => {
    renderPage('/connect?client=claude-code');

    expect(await screen.findByRole('tab', { name: /Claude Code/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(visiblePanel()).getByRole('heading', { name: 'Add Gatepoint to Claude Code' })).toBeInTheDocument();
  });

  it('moves between tabs with the arrow, Home and End keys', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole('tablist', { name: 'Choose your AI app' });

    const chatgpt = tab(/ChatGPT/);
    const claude = tab(/^Claude claude\.ai/);
    const claudeCode = tab(/Claude Code/);

    // Only the selected tab is in the Tab order; Tab from it goes to its panel.
    expect([chatgpt, claude, claudeCode].map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    chatgpt.focus();

    await user.keyboard('{ArrowRight}');
    expect(claude).toHaveFocus();
    expect(claude).toHaveAttribute('aria-selected', 'true');
    expect(chatgpt).toHaveAttribute('aria-selected', 'false');
    expect(visiblePanel()).toHaveAttribute('aria-labelledby', claude.id);

    await user.keyboard('{End}');
    expect(claudeCode).toHaveFocus();
    expect(claudeCode).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowRight}');
    expect(chatgpt).toHaveFocus();

    await user.keyboard('{ArrowLeft}');
    expect(claudeCode).toHaveFocus();

    await user.keyboard('{Home}');
    expect(chatgpt).toHaveFocus();
    expect(chatgpt).toHaveAttribute('aria-selected', 'true');

    await user.tab();
    expect(visiblePanel()).toHaveFocus();
  });

  it('tells people to switch off the built-in Gmail connector', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Switch off the built-in Gmail connector' })).toBeInTheDocument();
  });

  it('says where requests that ask you first wait, and promises no Slack or email sending', async () => {
    renderPage();

    const card = await screen.findByRole('region', { name: 'When a request needs you' });
    expect(card).toHaveTextContent('waits in Approvals until you approve or deny it');
    expect(within(card).getByRole('link', { name: 'Open Approvals' })).toHaveAttribute('href', '/approvals');
    expect(card).toHaveTextContent("Approval cards in Slack aren't available yet");
    expect(document.body.textContent).not.toMatch(/cannot send email/);
  });

  it('shows an error and nothing to copy when the link cannot be loaded', async () => {
    renderPage('/connect', () => apiError(500, 'internal'));

    expect(await screen.findByText(/Couldn't load your link/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });
  it('follows a link to another ?client= while the page is open', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET /v1/dashboard/onboarding': () => json(200, onboarding) });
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

    expect(await screen.findByRole('tab', { name: /ChatGPT/ })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('link', { name: 'Set up Claude Code' }));

    expect(tab(/^Claude Code/)).toHaveAttribute('aria-selected', 'true');
    expect(within(visiblePanel()).getByRole('heading', { name: 'Add Gatepoint to Claude Code' })).toBeInTheDocument();
  });
});
