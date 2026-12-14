// Gateway setup's provider forms hold an OAuth app's credentials, not a sign-in. Chrome filled the user's
// saved Gatepoint login into them (the workspace name in GitHub's App ID, the account password in its
// Client secret), so every input must opt out of credential autofill: secrets ask for a new password,
// text fields are off, and no field may look like a username or the current password (negative case).
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { ToastProvider } from '../../../ui';
import GatewaySetup from './GatewaySetup';
import type { ProviderSettings } from './providerSettings';

const github = (secretsSet: Record<string, boolean> = {}): ProviderSettings => ({
  id: 'github',
  name: 'GitHub',
  purpose: 'Lets people connect GitHub.',
  fields: [
    { key: 'app_id', label: 'App ID', env: 'GITHUB_APP_ID', secret: false },
    { key: 'client_id', label: 'Client ID', env: 'GITHUB_CLIENT_ID', secret: false },
    { key: 'client_secret', label: 'Client secret', env: 'GITHUB_CLIENT_SECRET', secret: true },
    { key: 'private_key', label: 'Private key', env: 'GITHUB_PRIVATE_KEY', secret: true },
  ],
  callbackUrls: ['http://gateway.test/v1/connections/github/callback'],
  docsUrl: 'https://github.com/settings/apps/new',
  createApp: null,
  verifies: true,
  configured: Object.values(secretsSet).some(Boolean),
  source: Object.values(secretsSet).some(Boolean) ? 'dashboard' : 'none',
  values: { app_id: Object.values(secretsSet).some(Boolean) ? '123' : null, client_id: null },
  secretsSet,
  updatedAt: null,
  connect: { connected: false, lastAttemptUnfinishedAt: null },
});

function renderSetup(provider: ProviderSettings) {
  render(
    <ToastProvider>
      <GatewaySetup settings={{ vaultConfigured: true, providers: [provider] }} usedBy={{}} onSaved={() => {}} />
    </ToastProvider>,
  );
  return screen.getByRole('form', { name: 'GitHub credentials' });
}

function expectNoCredentialAutofill(input: HTMLElement) {
  const autocomplete = input.getAttribute('autocomplete');
  expect(autocomplete).not.toMatch(/username|current-password|email/);
  expect(input.getAttribute('name') ?? '').not.toMatch(/user|login|email|pass/i);
  expect(input).toHaveAttribute('data-1p-ignore');
  expect(input).toHaveAttribute('data-lpignore', 'true');
  expect(input).toHaveAttribute('data-form-type', 'other');
  if (input.getAttribute('type') === 'password') {
    // Chrome ignores a bare "off" on a password field and fills the saved password anyway.
    expect(autocomplete).toBe('new-password');
  } else {
    expect(autocomplete).toBe('off');
  }
}

describe('GatewaySetup credential autofill', () => {
  it('marks every provider input so browsers and password managers do not fill a saved login', () => {
    const form = renderSetup(github());
    expect(form).toHaveAttribute('autocomplete', 'off');
    expect(form).toHaveAttribute('data-form-type', 'other');

    const appId = within(form).getByLabelText(/App ID/);
    expect(appId).toHaveAttribute('type', 'text');
    expect(appId).toHaveAttribute('autocomplete', 'off');
    const secret = within(form).getByLabelText(/Client secret/);
    expect(secret).toHaveAttribute('type', 'password');
    expect(secret).toHaveAttribute('autocomplete', 'new-password');

    const inputs = form.querySelectorAll('input');
    expect(inputs).toHaveLength(4);
    inputs.forEach(expectNoCredentialAutofill);
  });

  it('keeps a saved secret as "•••• set", and its replacement input is marked the same way', async () => {
    const form = renderSetup(github({ client_secret: true, private_key: true }));
    expect(within(form).queryByLabelText(/Client secret/)).not.toBeInstanceOf(HTMLInputElement);
    expect(within(form).getAllByText('•••• set')).toHaveLength(2);

    await userEvent.click(within(form).getByRole('button', { name: 'Replace Client secret' }));
    const secret = within(form).getByLabelText(/Client secret/);
    expect(secret).toHaveAttribute('type', 'password');
    expect(secret).toHaveValue('');
    expectNoCredentialAutofill(secret);
    expect(within(form).getAllByText('•••• set')).toHaveLength(1);
  });
});
