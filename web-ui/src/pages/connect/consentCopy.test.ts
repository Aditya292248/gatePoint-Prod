// Consent lines for tools narrowed by rule presets: the preset sentences the API sends show under the
// tool, replacing the vague "some requests differ" note, and a blocked tool shows none. Also what
// each tool still needs, whether any connector is usable (Allow never waits for one), each connector's line and
// button, and reading the return from a provider's sign-in.
import { describe, expect, it } from 'vitest';

import type { ConsentConnector, ConsentTool } from '../../services/consentApi';
import {
  availabilityOf,
  connectErrorCopy,
  connectorCopy,
  connectReturnFrom,
  describeTool,
  hasUsableAccount,
} from './consentCopy';

const commitFile: ConsentTool = {
  name: 'github_commit_file',
  action_id: 'github.commit_file',
  connector_id: 'github',
  connector_name: 'GitHub',
  title: 'Commit a file',
  risk_tier: 'WRITE',
  default_effect: 'allow',
  has_exceptions: true,
  blocked: false,
  available: true,
  limits: ['Can only use acme/web', 'Will ask you before committing to a default branch'],
};

describe('describeTool with limits', () => {
  it('lists the limits instead of the generic exceptions note', () => {
    expect(describeTool(commitFile)).toMatchObject({
      tone: 'allow',
      text: 'Can commit a file',
      detail: undefined,
      limits: ['Can only use acme/web', 'Will ask you before committing to a default branch'],
    });
  });

  it('keeps the generic note when rules differ but no preset explains how', () => {
    expect(describeTool({ ...commitFile, limits: [] })).toMatchObject({
      detail: 'Your rules treat some requests differently.',
      limits: [],
    });
    expect(describeTool({ ...commitFile, limits: undefined }).limits).toEqual([]);
  });

  it('shows no limits on a blocked tool', () => {
    expect(describeTool({ ...commitFile, blocked: true }).limits).toEqual([]);
  });
});

describe('describeTool setup notes', () => {
  it('says which connector a tool needs, or that it needs more access', () => {
    expect(describeTool({ ...commitFile, available: false, availability: 'needs_connection' })).toMatchObject({
      needsConnection: true,
      setup: 'Needs GitHub connected',
    });
    expect(describeTool({ ...commitFile, available: false, availability: 'needs_scopes' }).setup).toBe(
      'Needs more GitHub access',
    );
    expect(describeTool(commitFile).setup).toBeUndefined();
  });

  it('says nothing about setup for a blocked tool: the rules decide, not the connection', () => {
    const line = describeTool({ ...commitFile, blocked: true, available: false, availability: 'blocked' });
    expect(line).toMatchObject({ tone: 'block', needsConnection: false, setup: undefined });
  });

  it('falls back to available and blocked from a gateway that sends no availability', () => {
    expect(availabilityOf({ ...commitFile, availability: undefined, available: false })).toBe('needs_connection');
    expect(availabilityOf({ ...commitFile, availability: undefined, blocked: true })).toBe('blocked');
    expect(availabilityOf({ ...commitFile, availability: undefined })).toBe('available');
  });
});

const github = (overrides: Partial<ConsentConnector> = {}): ConsentConnector => ({
  connector_id: 'github',
  name: 'GitHub',
  state: 'connected',
  usable: true,
  status: 'ACTIVE',
  account: 'priya-acme',
  connect: { provider: 'github', path: '/v1/connections/github/start', available: true },
  tools: { available: 8, needs_connection: 0, needs_scopes: 0, blocked: 0 },
  ...overrides,
});
const gmailMissing = (): ConsentConnector => ({
  ...github(),
  connector_id: 'gmail',
  name: 'Gmail',
  state: 'not_connected',
  usable: false,
  status: null,
  account: null,
  connect: { provider: 'google', path: '/v1/connections/google/start', available: true },
});

describe('hasUsableAccount', () => {
  it('is true once any connector is usable, whichever it is', () => {
    expect(hasUsableAccount({ connectors: [gmailMissing(), github()] })).toBe(true);
    expect(hasUsableAccount({ connectors: [gmailMissing(), github({ state: 'partial' })] })).toBe(true);
  });

  it('is false while no connector is usable (Allow still works; the screen shows a note)', () => {
    expect(hasUsableAccount({ connectors: [gmailMissing(), github({ state: 'reconnect', usable: false })] })).toBe(
      false,
    );
    expect(hasUsableAccount({ connectors: [gmailMissing()] })).toBe(false);
  });

  it('has nothing to connect on a gateway with no connectors', () => {
    expect(hasUsableAccount({ connectors: [] })).toBe(true);
  });
});

describe('connectorCopy', () => {
  it.each([
    [github(), 'Connected as priya-acme.', null],
    [
      github({ state: 'partial', tools: { available: 5, needs_connection: 0, needs_scopes: 3, blocked: 0 } }),
      'Connected as priya-acme. 3 tools need more access; reconnect to grant it.',
      'Reconnect GitHub',
    ],
    [
      github({ state: 'needs_scopes', usable: false }),
      'Connected as priya-acme, but without the access Claude needs. Reconnect and allow it.',
      'Reconnect GitHub',
    ],
    [
      github({ state: 'reconnect', usable: false, status: 'REVOKED' }),
      'priya-acme was disconnected. Reconnect it so Claude can use GitHub.',
      'Reconnect GitHub',
    ],
    [
      github({ state: 'reconnect', usable: false, status: 'ERROR', account: null }),
      'Gatepoint lost access to your GitHub account. Reconnect it so Claude can use GitHub.',
      'Reconnect GitHub',
    ],
    [gmailMissing(), 'Not connected.', 'Connect Gmail'],
  ])('%#: %s', (connector, status, action) => {
    expect(connectorCopy(connector, 'Claude')).toMatchObject({ status, action });
  });
});

describe('connect return', () => {
  it('reads ?connected and ?error&connector for any connector', () => {
    expect(connectReturnFrom(new URLSearchParams('request=r&connected=github'))).toEqual({
      kind: 'connected',
      connector: 'github',
    });
    expect(connectReturnFrom(new URLSearchParams('request=r&error=access_denied&connector=gmail'))).toEqual({
      kind: 'error',
      connector: 'gmail',
      code: 'access_denied',
    });
    expect(connectReturnFrom(new URLSearchParams('request=r&error=access_denied'))).toBeNull();
    expect(connectReturnFrom(new URLSearchParams('request=r'))).toBeNull();
  });

  it('words errors for the connector and its provider, and never runs an inherited key as a code', () => {
    expect(connectErrorCopy('access_denied', gmailMissing())).toMatch(/allow access on Google/);
    expect(connectErrorCopy('access_denied', github())).toMatch(/allow access on GitHub/);
    expect(connectErrorCopy('constructor', github())).toBe("GitHub couldn't be connected. Try again.");
  });
});
