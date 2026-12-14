// Gateway setup's save, while the gateway checks the credentials with the provider: the button says
// it is checking, and a refusal shows inline, on the fields the provider named.
//
// Negative case: GitHub rejects the client ID and secret (422 provider_rejected): the form keeps what
// was typed, says why, and marks only those fields invalid.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MotionGlobalConfig } from 'framer-motion';
import { beforeAll, describe, expect, it } from 'vitest';

import { json, stubFetch } from '../../../test/fetchStub';
import { ToastProvider } from '../../../ui';
import GatewaySetup from './GatewaySetup';
import type { ProviderSettings } from './providerSettings';

beforeAll(() => {
  MotionGlobalConfig.skipAnimations = true;
});

const field = (key: string, label: string, env: string, secret = false) => ({ key, label, env, secret });

const GITHUB: ProviderSettings = {
  id: 'github',
  name: 'GitHub',
  purpose: 'A GitHub App that people install on their repositories.',
  fields: [
    field('appId', 'App ID', 'GITHUB_APP_ID'),
    field('clientId', 'Client ID', 'GITHUB_APP_CLIENT_ID'),
    field('clientSecret', 'Client secret', 'GITHUB_APP_CLIENT_SECRET', true),
    field('slug', 'App slug', 'GITHUB_APP_SLUG'),
  ],
  callbackUrls: ['https://gatepoint.test/v1/connections/github/callback'],
  docsUrl: 'https://github.com/settings/apps/new',
  createApp: 'github',
  verifies: true,
  configured: false,
  source: 'none',
  values: { appId: null, clientId: null, slug: null },
  secretsSet: { clientSecret: false },
  updatedAt: null,
  connect: { connected: false, lastAttemptUnfinishedAt: null },
};

describe('Gateway setup: saving checks the credentials with the provider', () => {
  it("says it is checking with GitHub, then shows GitHub's refusal on the fields it named (negative case)", async () => {
    let answer: (response: Response) => void = () => {};
    const api = stubFetch({
      'PUT /v1/admin/providers/github': () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <GatewaySetup settings={{ vaultConfigured: true, providers: [GITHUB] }} usedBy={{}} onSaved={() => {}} />
      </ToastProvider>,
    );
    await user.click(screen.getByText('Gateway setup'));
    const github = within(screen.getByRole('form', { name: 'GitHub credentials' }));
    await user.type(github.getByLabelText(/App ID/), '12345');
    await user.type(github.getByLabelText(/Client ID/), 'asdfqwer');
    await user.type(github.getByLabelText(/Client secret/), 'zxcv5678');
    await user.type(github.getByLabelText(/App slug/), 'qwerty');
    await user.click(github.getByRole('button', { name: 'Save GitHub' }));

    const pending = await github.findByRole('button', { name: 'Checking with GitHub…' });
    expect(pending).toHaveAttribute('aria-busy', 'true');
    expect(pending).toBeDisabled();
    expect(api.calls[0].body).toEqual({
      values: { appId: '12345', clientId: 'asdfqwer', clientSecret: 'zxcv5678', slug: 'qwerty' },
    });

    answer(
      json(422, {
        error: {
          code: 'provider_rejected',
          message: 'GitHub rejected this client ID and secret.',
          details: { fields: ['clientId', 'clientSecret'] },
        },
      }),
    );

    const alert = await github.findByRole('alert');
    expect(alert).toHaveTextContent('GitHub rejected this client ID and secret.');
    for (const label of [/Client ID/, /Client secret/]) {
      expect(github.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
      expect(github.getByLabelText(label)).toHaveAccessibleDescription('GitHub rejected this client ID and secret.');
    }
    expect(github.getByLabelText(/App ID/)).not.toHaveAttribute('aria-invalid');
    expect(github.getByLabelText(/Client ID/)).toHaveValue('asdfqwer');
    expect(github.getByRole('button', { name: 'Save GitHub' })).toBeEnabled();
  });
});
