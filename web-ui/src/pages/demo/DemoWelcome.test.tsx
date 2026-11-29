// The demo welcome page against a stubbed gateway: opening the link only reads its status, the
// visitor's choice redeems it once (a double click included) and removes the secret from the
// address bar, a browser that already started the demo resumes it, and every refusal shows what to
// do next.
//
// Negative case: a link already used in another browser shows the recovery message and offers no
// way to start, and nothing is ever redeemed before a choice is clicked.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '../../context/AuthContext';
import { apiError, json, stubFetch, type RecordedCall } from '../../test/fetchStub';
import DemoWelcome from './DemoWelcome';

const SECRET = `gpi_${'a'.repeat(43)}`;

const ready = { state: 'ready', client: null, redeem_by: '2026-12-05T00:00:00Z', demo_hours: 72 };
const redeemed = (client: string) => ({
  status: 'created',
  client,
  tenant_id: 't-demo',
  tenant_name: 'Gatepoint demo 1a2b',
  email: 'visitor-1a2b@demo.gatepoint.invalid',
  name: 'Demo visitor',
  demo_expires_at: '2026-12-01T00:00:00Z',
  session_expires_at: '2026-11-29T00:00:00Z',
});

function Where() {
  const location = useLocation();
  return <p data-testid="where">{`${location.pathname}${location.search}`}</p>;
}

function renderAt(hash: string) {
  window.history.replaceState(null, '', `/demo${hash}`);
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={['/demo']}>
        <Routes>
          <Route path="/demo" element={<DemoWelcome />} />
          <Route path="/demo/setup" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

const redeemCalls = (calls: RecordedCall[]) =>
  calls.filter((call) => call.method === 'POST' && call.path === '/v1/demo/redeem');

describe('DemoWelcome', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('shows both choices without redeeming, then redeems for the chosen client and drops the secret from the URL', async () => {
    const { calls } = stubFetch({
      'POST /v1/demo/invitations/status': () => json(200, ready),
      'POST /v1/demo/redeem': () => json(201, redeemed('chatgpt')),
    });
    renderAt(`#invite=${SECRET}`);

    expect(
      await screen.findByRole('heading', { name: 'Try Gatepoint with your own AI assistant' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try with Claude' })).toBeEnabled();
    expect(screen.getByText(/lasts 72 hours/)).toBeInTheDocument();
    expect(redeemCalls(calls)).toHaveLength(0);
    const status = calls.find((call) => call.path === '/v1/demo/invitations/status')!;
    expect(status.body).toMatchObject({ invitation: SECRET });
    // The secret is never in a request URL.
    expect(calls.every((call) => !call.url.includes(SECRET))).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Try with ChatGPT' }));

    expect(await screen.findByTestId('where')).toHaveTextContent('/demo/setup?client=chatgpt');
    const [redeem] = redeemCalls(calls);
    const body = redeem.body as { invitation: string; browser_key: string; client: string };
    expect(body).toMatchObject({ invitation: SECRET, client: 'chatgpt' });
    expect(body.browser_key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The same key is kept for this browser, so it can come back to the demo.
    expect(window.localStorage.getItem('gatepoint.demo.browserKey')).toBe(body.browser_key);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/demo');
    expect(window.localStorage.getItem('gatepoint.portalTenantName')).toBe('Gatepoint demo 1a2b');
  });

  it('sends one redemption for a double click', async () => {
    let release: () => void = () => undefined;
    const { calls } = stubFetch({
      'POST /v1/demo/invitations/status': () => json(200, ready),
      'POST /v1/demo/redeem': () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(json(201, redeemed('claude')));
        }),
    });
    renderAt(`#invite=${SECRET}`);
    const claude = await screen.findByRole('button', { name: 'Try with Claude' });

    await userEvent.dblClick(claude);
    expect(screen.getByRole('button', { name: /Try with ChatGPT/ })).toBeDisabled();
    release();

    expect(await screen.findByTestId('where')).toHaveTextContent('/demo/setup?client=claude');
    expect(redeemCalls(calls)).toHaveLength(1);
  });

  it('offers to continue in the browser that already started the demo', async () => {
    const { calls } = stubFetch({
      'POST /v1/demo/invitations/status': () => json(200, { ...ready, state: 'claimed_here', client: 'claude' }),
      'POST /v1/demo/redeem': () => json(200, { ...redeemed('claude'), status: 'resumed' }),
    });
    renderAt(`#invite=${SECRET}`);

    await userEvent.click(await screen.findByRole('button', { name: 'Continue the demo' }));

    expect(await screen.findByTestId('where')).toHaveTextContent('/demo/setup?client=claude');
    expect(redeemCalls(calls)[0].body).toMatchObject({ client: 'claude' });
  });

  it('shows the recovery message, and no way to start, for a link used in another browser', async () => {
    const { calls } = stubFetch({
      'POST /v1/demo/invitations/status': () => json(200, { ...ready, state: 'claimed_elsewhere' }),
    });
    renderAt(`#invite=${SECRET}`);

    expect(await screen.findByRole('alert')).toHaveTextContent('This invitation is already in use');
    expect(screen.getByRole('alert')).toHaveTextContent('browser where you first started');
    expect(screen.queryByRole('button', { name: /Try with/ })).not.toBeInTheDocument();
    expect(redeemCalls(calls)).toHaveLength(0);
  });

  it.each([
    ['expired', 'This invitation has expired'],
    ['ended', 'This demo has ended'],
  ])('explains a %s invitation', async (state, title) => {
    stubFetch({ 'POST /v1/demo/invitations/status': () => json(200, { ...ready, state }) });
    renderAt(`#invite=${SECRET}`);
    expect(await screen.findByRole('alert')).toHaveTextContent(title);
  });

  it('explains an unknown link, and a redemption the gateway refuses after the choice', async () => {
    stubFetch({ 'POST /v1/demo/invitations/status': () => apiError(404, 'invitation_not_found') });
    renderAt('#invite=gpi_typo');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link does not work');
  });

  it('shows the refusal when another browser wins the race between the status check and the click', async () => {
    stubFetch({
      'POST /v1/demo/invitations/status': () => json(200, ready),
      'POST /v1/demo/redeem': () => apiError(409, 'invitation_used'),
    });
    renderAt(`#invite=${SECRET}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Try with Claude' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This invitation is already in use');
    expect(window.location.hash).toBe(`#invite=${SECRET}`);
  });

  it('offers a retry when the gateway cannot be reached', async () => {
    let up = false;
    stubFetch({
      'POST /v1/demo/invitations/status': () => (up ? json(200, ready) : apiError(503, 'unavailable', 'Down')),
    });
    renderAt(`#invite=${SECRET}`);
    await screen.findByRole('alert');
    up = true;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Try with Claude' })).toBeInTheDocument();
  });

  it('resumes a signed-in visitor who refreshes /demo after the secret was removed', async () => {
    document.cookie = 'gp_csrf=csrf-token; path=/';
    stubFetch({
      'GET /v1/demo/current': () =>
        json(200, { client: 'chatgpt', demo_expires_at: '2026-12-01T00:00:00Z', mcp_url: 'https://demo.example/mcp' }),
      'GET /v1/dashboard/tenant': () => json(200, { tenant: { id: 't-demo', name: 'Gatepoint demo' }, role: 'ADMIN' }),
    });
    renderAt('');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/demo/setup?client=chatgpt'));
  });

  it('asks a visitor without a link or session to open their invitation', async () => {
    stubFetch({});
    renderAt('');
    expect(await screen.findByRole('heading', { name: 'Open your invitation link' })).toBeInTheDocument();
  });
});
