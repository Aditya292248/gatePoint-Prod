// The public landing page says only what Gatepoint does today: no made-up numbers, no tools or
// features that are not shipped, the four Gmail actions the connector really has, and every link
// goes to a page or section that exists.
//
// Negative case: a link to "#" (or to a route the app does not serve), link-styled text that is not
// a link, and any third-party tool other than Gmail all fail the page.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LandingPage from './LandingPage';

// The routes App.jsx serves before sign-in, plus /connect (which sends a signed-out visitor to sign-in).
const PUBLIC_ROUTES = new Set(['/', '/docs', '/dashboard', '/connect']);

function renderLanding() {
  return render(
    <MemoryRouter>
      <LandingPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});

describe('LandingPage', () => {
  it('makes no unsupported numeric, availability or integration claims', () => {
    const { container } = renderLanding();
    const text = container.textContent ?? '';

    // Percentages, latencies and "N in production" style numbers.
    expect(text).not.toMatch(/\d+(\.\d+)?\s*%/);
    expect(text).not.toMatch(/\d+\s*ms\b/i);
    expect(text).not.toMatch(/in production/i);
    // Features and tools that are not shipped.
    for (const claim of [
      /enterprise-grade/i,
      /real[- ]?time/i,
      /simulator/i,
      /\bSDK\b/,
      /anomal/i,
      /outlier/i,
      /SIEM/,
      /Slack/,
      /Notion/,
      /Salesforce/,
      /Jira/,
      /Google Drive/i,
      /CRM/,
      /DSL/,
    ]) {
      expect(text, `landing page mentions ${claim}`).not.toMatch(claim);
    }
  });

  it('lists Gmail as the only connected tool', () => {
    renderLanding();
    const tools = screen.getByRole('list', { name: /connected tools/i });
    expect(
      within(tools)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Gmail']);
  });

  it('describes the four Gmail actions that work, and forwarding as held for approval', () => {
    renderLanding();
    const actions = screen.getByRole('list', { name: /gmail actions/i });
    const items = within(actions)
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    expect(items).toHaveLength(4);
    expect(items[0]).toMatch(/search/i);
    expect(items[1]).toMatch(/read a message/i);
    expect(items[2]).toMatch(/draft/i);
    expect(items[3]).toMatch(/forward/i);
    expect(items[3]).toMatch(/approv/i);
  });

  it('sends every link to a route or section that exists', () => {
    const { container } = renderLanding();
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.length).toBeGreaterThan(0);

    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      const label = link.textContent?.trim();
      if (href.startsWith('#')) {
        expect(href, `"${label}" links to an empty anchor`).not.toBe('#');
        expect(container.querySelector(href), `"${label}" links to missing section ${href}`).not.toBeNull();
      } else {
        expect(PUBLIC_ROUTES.has(href), `"${label}" links to ${href || 'nowhere'}`).toBe(true);
      }
    }
  });

  it('does not style plain text as a link', () => {
    renderLanding();
    expect(screen.queryByText(/explore playbook/i)).toBeNull();
  });

  it('switches the example decision when a scenario is picked', async () => {
    renderLanding();
    const example = screen.getByRole('region', { name: /example decision/i });
    expect(example).toHaveTextContent(/allow/i);

    await userEvent.click(screen.getByRole('button', { name: /block/i }));
    expect(example).toHaveTextContent(/block/i);

    await userEvent.click(screen.getByRole('button', { name: /ask me/i }));
    expect(example).toHaveTextContent(/approvals/i);
  });
});
