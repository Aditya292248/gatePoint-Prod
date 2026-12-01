// What the Connections page shows for each tool, read from the gateway rather than written here:
// the connectors it supports and how each connects (GET /v1/dashboard/rules → connectors, from the
// connector manifests), each action's scopes (→ actions[].scopes), and the accounts connected
// (GET /v1/dashboard/connections). Adding a connector to the gateway adds its panel here with no
// change to this file. The only per-provider knowledge is below (PROVIDERS): who signs the person in,
// where to remove access by hand, and the gateway settings a provider's connect flow needs. Many
// connectors share one provider (Gmail, Calendar and Drive would all be "google").
import { Calendar, Github, HardDrive, Mail, Plug, type LucideIcon } from 'lucide-react';
import { API_BASE_URL } from '../../../config';
import type { PermissionAction, Tool } from '../../data/types';
import { githubPermissionsInWords, scopesInWords } from './messages';

/** Whether this gateway can connect accounts for a tool: unknown when it could not be told. */
export type Setup = 'ready' | 'missing' | 'unknown';

export interface Provider {
  /** "Google" */
  name: string;
  /** Where to remove access by hand when the provider did not confirm a revoke. */
  revokeHint: string;
  /** What the gateway needs before anyone can connect an account through this provider. */
  requirement: {
    title: string;
    description: string;
    /** For admins: "a Google OAuth client and a credential vault key". */
    adminNeeds: string;
    /** For everyone else: "Google sign-in and the credential vault". */
    memberNeeds: string;
  };
  /** Granted scopes in words, for when the gateway's action list is not available. */
  scopesInWords: (scopes: string[]) => string[];
}

const PROVIDERS: Record<string, Provider> = {
  google: {
    name: 'Google',
    revokeHint: 'Also remove Gatepoint at myaccount.google.com/permissions to be sure.',
    requirement: {
      title: 'Google sign-in and credential vault',
      description: 'Connect account needs a Google OAuth client and the vault key that encrypts saved sign-ins.',
      adminNeeds: 'a Google OAuth client and a credential vault key',
      memberNeeds: 'Google sign-in and the credential vault',
    },
    scopesInWords,
  },
  github: {
    name: 'GitHub',
    revokeHint: 'Also remove Gatepoint at github.com/settings/apps/authorizations to be sure.',
    requirement: {
      title: 'GitHub App and credential vault',
      description: 'Connect account needs a GitHub App and the vault key that encrypts saved sign-ins.',
      adminNeeds: 'a GitHub App and a credential vault key',
      memberNeeds: 'the GitHub App and the credential vault',
    },
    scopesInWords: githubPermissionsInWords,
  },
};

const titleCase = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replace(/[_-]+/g, ' ');

/** The provider a tool connects through, or null when it has no connect flow. Unknown providers get plain wording. */
export function providerOf(tool: Pick<Tool, 'connect'>): Provider | null {
  if (!tool.connect) return null;
  const known = Object.prototype.hasOwnProperty.call(PROVIDERS, tool.connect.provider)
    ? PROVIDERS[tool.connect.provider]
    : null;
  if (known) return known;
  const name = titleCase(tool.connect.provider);
  return {
    name,
    revokeHint: `Also remove Gatepoint from your ${name} account settings to be sure.`,
    requirement: {
      title: `${name} sign-in and credential vault`,
      description: `Connect account needs ${name} sign-in set up on the gateway and the vault key that encrypts saved sign-ins.`,
      adminNeeds: `${name} sign-in and a credential vault key`,
      memberNeeds: `${name} sign-in and the credential vault`,
    },
    scopesInWords: (scopes) => scopes,
  };
}

/** Whether "Connect account" can run for this tool on this gateway. */
export const setupOf = (tool: Pick<Tool, 'connect'>): Setup =>
  !tool.connect ? 'unknown' : tool.connect.available ? 'ready' : 'missing';

/** The gateway URL that starts connecting an account, returning to `returnPath` in the web app. */
export const connectUrl = (tool: Pick<Tool, 'connect'>, returnPath: string): string | null =>
  tool.connect
    ? `${API_BASE_URL}${tool.connect.path}?${new URLSearchParams({ return_to: returnPath }).toString()}`
    : null;

/**
 * What agents can do with an account: the titles of the tool's actions whose scopes the account
 * granted, in the gateway's order. Without the gateway's action list, the provider's scope words.
 */
export function grantedActions(tool: Tool, actions: PermissionAction[] | null, granted: string[]): string[] {
  const own = actions?.filter((action) => action.toolId === tool.id) ?? [];
  if (own.length && own.some((action) => action.scopes.length)) {
    const have = new Set(granted);
    return own.filter((action) => action.scopes.every((scope) => have.has(scope))).map((action) => action.title);
  }
  return providerOf(tool)?.scopesInWords(granted) ?? granted;
}

const ICONS: Record<string, LucideIcon> = { gmail: Mail, calendar: Calendar, drive: HardDrive, github: Github };

export const connectorIcon = (id: string): LucideIcon => ICONS[id] ?? Plug;

/** A tool the page only knows from an account connected to it (the gateway no longer lists it, or the list failed). */
export const unlistedTool = (id: string): Tool => ({
  id,
  name: titleCase(id),
  icon: 'activity',
  description: null,
  verbLabels: {},
  connect: null,
});

/**
 * The tools to show, in the gateway's order: every tool it supports, then any tool an account is
 * connected to that it no longer lists.
 */
export function toolsToShow(supported: Tool[], connectedIds: string[]): Tool[] {
  const tools = [...supported];
  for (const id of connectedIds) {
    if (!tools.some((tool) => tool.id === id)) tools.push(unlistedTool(id));
  }
  return tools;
}
