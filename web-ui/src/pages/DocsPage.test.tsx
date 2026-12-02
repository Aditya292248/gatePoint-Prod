// The public docs page (linked from every landing button labelled "Explore the docs") describes only
// shipped features, and its navbar link back to the landing page's section works from /docs.
//
// Negative case: SIEM forwarding, a "Create Test Scenarios" tool, Slack/refund/infrastructure examples,
// a /docs/api page and reviewer invites do not exist, so no section may mention them.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import DocsPage from './DocsPage';

function renderDocs() {
  return render(
    <MemoryRouter initialEntries={['/docs']}>
      <DocsPage />
    </MemoryRouter>,
  );
}

const SECTIONS = [
  'Overview',
  'Connect an agent',
  'Permissions',
  'Security',
  'Examples',
  'Rule preview',
  'API reference',
];

describe('DocsPage', () => {
  it('has a page for every sidebar entry', () => {
    renderDocs();
    for (const title of SECTIONS) {
      expect(screen.getByRole('button', { name: title })).toBeInTheDocument();
    }
  });

  it('mentions no feature that is not shipped, on any page', async () => {
    const { container } = renderDocs();
    for (const title of SECTIONS) {
      await userEvent.click(screen.getByRole('button', { name: title }));
      const text = container.querySelector('main')?.textContent ?? '';
      for (const claim of [
        /SIEM/,
        /Create Test Scenarios/i,
        /Slack/,
        /refund/i,
        /payout/i,
        /ledger/i,
        /cloud account/i,
        /regulated/i,
        /risk threshold/i,
        /invite reviewers/i,
        /\/docs\/api/,
        /CSV/,
      ]) {
        expect(text, `"${title}" mentions ${claim}`).not.toMatch(claim);
      }
    }
  });

  it('links "How it works" back to the landing page section', () => {
    renderDocs();
    expect(screen.getByRole('link', { name: 'How it works' })).toHaveAttribute('href', '/#how-it-works');
  });
});
