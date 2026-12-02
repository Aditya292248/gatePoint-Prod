// The public landing page says only what Gatepoint does today: no made-up numbers, no tools or
// features that are not shipped (Gmail now, GitHub marked as next), the four Gmail actions the
// connector really has, and every link goes to a page or section that exists, or to the source.
//
// Negative case: a link to "#" (or to a route the app does not serve), a third-party tool other than
// Gmail listed as connected, and an animation without a way to pause it all fail the page.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LandingPage from './LandingPage';
import { GITHUB_URL } from '../landing/links';

// The routes App.jsx serves before sign-in.
const PUBLIC_ROUTES = new Set(['/', '/docs', '/dashboard', '/demo']);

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
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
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
      /integrations/i,
    ]) {
      expect(text, `landing page mentions ${claim}`).not.toMatch(claim);
    }
  });

  it('lists Gmail as the only connected tool, and GitHub as coming next', () => {
    renderLanding();
    const names = (label: RegExp) =>
      within(screen.getByRole('list', { name: label }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    expect(names(/connected tools/i)).toEqual(['Gmail']);
    expect(names(/tools coming next/i)).toEqual(['GitHub']);
  });

  it('names the four Gmail actions the connector has', () => {
    renderLanding();
    const items = within(screen.getByRole('list', { name: /gmail actions/i }))
      .getAllByRole('listitem')
      .map((item) => item.textContent ?? '');
    expect(items).toHaveLength(4);
    expect(items[0]).toMatch(/search/i);
    expect(items[1]).toMatch(/read a message/i);
    expect(items[2]).toMatch(/draft/i);
    expect(items[3]).toMatch(/forward/i);
  });

  it('sends every link to a route or section that exists, or to the source on GitHub', () => {
    const { container } = renderLanding();
    const links = Array.from(container.querySelectorAll('a'));
    expect(links.length).toBeGreaterThan(0);

    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      const label = link.textContent?.trim() || link.getAttribute('aria-label');
      if (href.startsWith('#')) {
        expect(href, `"${label}" links to an empty anchor`).not.toBe('#');
        expect(container.querySelector(href), `"${label}" links to missing section ${href}`).not.toBeNull();
      } else if (href.startsWith('http')) {
        expect(href, `"${label}" leaves the site`).toBe(GITHUB_URL);
        expect(link).toHaveAttribute('rel', 'noreferrer');
      } else {
        expect(PUBLIC_ROUTES.has(href), `"${label}" links to ${href || 'nowhere'}`).toBe(true);
      }
    }
  });

  it('offers the demo and the source as calls to action', () => {
    renderLanding();
    expect(screen.getAllByRole('link', { name: /try the demo/i })[0]).toHaveAttribute('href', '/demo');
    expect(screen.getAllByRole('link', { name: /view on github/i })[0]).toHaveAttribute('href', GITHUB_URL);
  });

  it('explains what the forwarding rule does when a different rule is picked', async () => {
    renderLanding();
    const example = screen.getByRole('region', { name: /example decision/i });
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveAttribute('aria-pressed', 'true');
    expect(example).toHaveTextContent(/approvals inbox/i);

    await userEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(screen.getByRole('button', { name: 'Block' })).toHaveAttribute('aria-pressed', 'true');
    expect(example).toHaveTextContent(/refuses/i);

    await userEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(example).toHaveTextContent(/straight away/i);
  });

  it('describes the hero animation in words and lets it be paused', async () => {
    renderLanding();
    const figure = screen.getByRole('figure', { name: /holds the call/i });
    expect(figure).toHaveAccessibleName(/outside-mail\.example/);

    await userEvent.click(within(figure).getByRole('button', { name: /pause animation/i }));
    expect(within(figure).getByRole('button', { name: /play animation/i })).toBeInTheDocument();
  });
});
