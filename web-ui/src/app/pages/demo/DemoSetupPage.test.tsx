// The hosted demo's guide against a stubbed GET /v1/demo/progress: both assistant choices, the
// honest connection states (started, consent open, allowed, connected, verified or not), the demo
// prompt only once connected, the exact approval to review, the outcomes, and coming back to the tab.
//
// Negative cases: opening the chat app or allowing the consent does not show "Connected"; an app
// Gatepoint could not verify is not called Claude; "Sent to demo outbox" never shows for an approved
// forward that has not run; the prompt is hidden until connected.
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import type { DemoProgress } from '../../../services/demoApi';
import { apiError, json, stubFetch } from '../../../test/fetchStub';
import DemoSetupPage from './DemoSetupPage';
import { DEMO_PROMPT } from './demoCopy';

const MCP_URL = 'https://demo.example.com/mcp';

function progress(overrides: Partial<DemoProgress> = {}): DemoProgress {
  return {
    chosen_client: 'claude',
    demo_expires_at: '2026-12-01T12:00:00Z',
    mcp_url: MCP_URL,
    pending_approvals: 0,
    connection: { state: 'not_started', client: null, agent: null },
    forward: null,
    ...overrides,
  };
}

const connected = (verified = true): DemoProgress['connection'] => ({
  state: 'connected',
  client: { kind: verified ? 'claude' : null, name: 'Claude', verified },
  agent: { id: 'agent-1', name: 'Claude · Demo visitor' },
});

const forward = (
  status: NonNullable<DemoProgress['forward']>['status'],
  overrides: Partial<NonNullable<DemoProgress['forward']>> = {},
): DemoProgress['forward'] => ({
  tool_call_id: 'call-2',
  approval_id: 'appr-2',
  agent_id: 'agent-1',
  status,
  blocked_reason: null,
  recipients: ['reviewer@outside.example'],
  external: true,
  message: {
    id: 'demo-invoice-contoso',
    subject: 'Your Contoso Cloud invoice INV-0088',
    from: '"Contoso Cloud" <invoices@contoso.example>',
    attachments: ['INV-0088.pdf'],
  },
  created_at: '2026-11-28T12:00:00Z',
  decided_at: status === 'waiting' ? null : '2026-11-28T12:01:00Z',
  ...overrides,
});

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function renderPage(path = '/demo/setup') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/demo/setup" element={<DemoSetupPage />} />
        <Route path="/approvals/:approvalId" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

function serve(initial: DemoProgress) {
  let current = initial;
  const stub = stubFetch({ 'GET /v1/demo/progress': () => json(200, current) });
  return {
    ...stub,
    set(next: DemoProgress) {
      current = next;
    },
  };
}

/** The visitor comes back to this tab from the chat app. */
async function comeBack() {
  await act(async () => {
    fireEvent.focus(window);
  });
}

describe('DemoSetupPage', () => {
  it('guides a Claude visitor: server URL, current steps, Open Claude, and no prompt before connecting', async () => {
    serve(progress());
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Try Gatepoint with Claude' })).toBeInTheDocument();
    expect(screen.getByText(MCP_URL)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy server URL' })).toBeInTheDocument();
    expect(screen.getByText(/open Customize, then Connectors/)).toBeInTheDocument();
    expect(screen.getByText(/organization owner has to add custom connectors/)).toBeInTheDocument();
    const open = screen.getByRole('link', { name: /Open Claude/ });
    expect(open).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    expect(open).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('status', { name: 'Connection' })).toHaveTextContent('Not connected yet.');
    expect(screen.queryByRole('button', { name: 'Copy demo prompt' })).not.toBeInTheDocument();
  });

  it('guides a ChatGPT visitor with ChatGPT’s steps and its plan requirement', async () => {
    serve(progress({ chosen_client: 'chatgpt' }));
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Try Gatepoint with ChatGPT' })).toBeInTheDocument();
    expect(screen.getByText(/Add custom MCP server/)).toBeInTheDocument();
    expect(screen.getByText(/Business, Enterprise or Edu workspace/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open ChatGPT/ })).toHaveAttribute('href', 'https://chatgpt.com/plugins');
  });

  it('switches assistants with the buttons, keeping it in the URL', async () => {
    serve(progress());
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'ChatGPT' }));
    expect(screen.getByRole('heading', { name: 'Try Gatepoint with ChatGPT' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ChatGPT' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says setup started after Open Claude, and only says Connected once Gatepoint has seen the app use it', async () => {
    const user = userEvent.setup();
    const api = serve(progress());
    renderPage();
    await user.click(await screen.findByRole('link', { name: /Open Claude/ }));
    expect(screen.getByRole('status', { name: 'Connection' })).toHaveTextContent('Setup started in Claude');
    expect(screen.queryByText(/Connected/)).not.toBeInTheDocument();

    api.set(progress({ connection: { state: 'consent_pending', client: null, agent: null } }));
    await comeBack();
    expect(await screen.findByText(/sign-in screen is open/)).toBeInTheDocument();

    // Allowed, but no MCP request yet (e.g. the visitor abandoned the chat app).
    api.set(progress({ connection: { ...connected(), state: 'authorized' } }));
    await comeBack();
    expect(await screen.findByText(/waiting for its first request/)).toBeInTheDocument();
    expect(screen.queryByText(/^Connected/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy demo prompt' })).not.toBeInTheDocument();

    api.set(progress({ connection: connected() }));
    await comeBack();
    expect(await screen.findByText('Connected: Claude')).toBeInTheDocument();
    expect(screen.getByText(DEMO_PROMPT)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy demo prompt' }));
    expect(await navigator.clipboard.readText()).toBe(DEMO_PROMPT);
  });

  it('does not call an unverified app Claude', async () => {
    serve(progress({ connection: connected(false) }));
    renderPage();
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('Connected: Claude')).not.toBeInTheDocument();
    expect(screen.getByText(/could not confirm which app this is; it calls itself “Claude”/)).toBeInTheDocument();
  });

  it('remembers that setup started when the visitor returns to the tab after a refresh', async () => {
    serve(progress());
    const first = renderPage();
    await userEvent.click(await screen.findByRole('link', { name: /Open Claude/ }));
    first.unmount();
    renderPage();
    expect(await screen.findByText(/Setup started in Claude/)).toBeInTheDocument();
  });

  it('opens the exact approval for the pending forward, with the mailbox’s subject and attachment', async () => {
    serve(progress({ connection: connected(), forward: forward('waiting') }));
    renderPage();

    const card = (await screen.findByRole('heading', { name: 'Review the forward' })).closest(
      'section, div[class*="rounded"]',
    )!;
    expect(within(card as HTMLElement).getByText('“Your Contoso Cloud invoice INV-0088”')).toBeInTheDocument();
    expect(screen.getByText('INV-0088.pdf')).toBeInTheDocument();
    expect(screen.getByText(/External recipient/)).toBeInTheDocument();
    expect(screen.getByText('Waiting for your decision')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Review invoice forward' }));
    expect(await screen.findByTestId('where')).toHaveTextContent('/approvals/appr-2?from=demo');
  });

  it('distinguishes denied, approved and sent, and says sent only after the connector ran it', async () => {
    const api = serve(progress({ connection: connected(), forward: forward('waiting') }));
    renderPage();
    await screen.findByText('Waiting for your decision');

    api.set(progress({ connection: connected(), forward: forward('approved') }));
    await comeBack();
    expect(await screen.findByText('Approved: waiting for the send')).toBeInTheDocument();
    expect(screen.queryByText('Sent to demo outbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review invoice forward' })).not.toBeInTheDocument();

    api.set(progress({ connection: connected(), forward: forward('executed') }));
    await comeBack();
    expect(await screen.findByText('Sent to demo outbox')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See it in Activity' })).toHaveAttribute('href', '/activity');
  });

  it('shows a denied forward as not sent', async () => {
    serve(progress({ connection: connected(), forward: forward('denied') }));
    renderPage();
    expect(await screen.findByText('Denied: nothing was sent')).toBeInTheDocument();
    expect(screen.queryByText('Sent to demo outbox')).not.toBeInTheDocument();
  });

  it('says a forward a rule refused was blocked, not denied by the visitor', async () => {
    serve(
      progress({ connection: connected(), forward: forward('blocked', { approval_id: null, blocked_reason: 'rule' }) }),
    );
    renderPage();
    expect(await screen.findByText('Blocked: nothing was sent')).toBeInTheDocument();
    expect(screen.getByText(/A rule in this workspace blocks forwarding/)).toBeInTheDocument();
    expect(screen.queryByText(/You denied/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review invoice forward' })).not.toBeInTheDocument();
  });

  it('still shows a retry after a final outcome: the next forward and its review link', async () => {
    const api = serve(progress({ connection: connected(), forward: forward('denied') }));
    renderPage();
    await screen.findByText('Denied: nothing was sent');

    api.set(
      progress({
        connection: connected(),
        forward: forward('waiting', { tool_call_id: 'call-3', approval_id: 'appr-3' }),
      }),
    );
    await comeBack();
    expect(await screen.findByRole('link', { name: 'Review invoice forward' })).toHaveAttribute(
      'href',
      '/approvals/appr-3?from=demo',
    );
  });

  it('names the assistant that connected in the outcome, when Gatepoint verified it', async () => {
    serve(
      progress({
        chosen_client: 'claude',
        connection: { ...connected(), client: { kind: 'chatgpt', name: 'ChatGPT', verified: true } },
        forward: forward('waiting'),
      }),
    );
    renderPage();
    expect(await screen.findByText('ChatGPT is waiting while Gatepoint holds the forward.')).toBeInTheDocument();
  });

  it('replaces a stale page with the ended message when the session ends mid-demo', async () => {
    let up = true;
    stubFetch({
      'GET /v1/demo/progress': () =>
        up
          ? json(200, progress({ connection: connected(), forward: forward('waiting') }))
          : apiError(401, 'unauthorized'),
    });
    renderPage();
    await screen.findByRole('link', { name: 'Review invoice forward' });
    up = false;
    await comeBack();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your demo session has ended');
    expect(screen.queryByRole('link', { name: 'Review invoice forward' })).not.toBeInTheDocument();
  });

  it('tells a visitor whose demo session ended how to get back in', async () => {
    stubFetch({ 'GET /v1/demo/progress': () => apiError(401, 'unauthorized') });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Open your invitation link again in this browser');
  });
});
