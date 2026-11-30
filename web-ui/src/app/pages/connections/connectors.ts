// What the Connections page knows about each tool beyond what the gateway reports. The gateway lists
// the tools it supports (its connector manifests, via GET /v1/dashboard/rules) and the accounts
// connected to them; this table adds how to connect an account in the browser, its permissions in
// words, and what the gateway needs to be set up. A tool missing from this table still gets its own
// panel and its accounts, but no Connect button: the page says connecting it here isn't available yet.
import { Calendar, HardDrive, Mail, Plug, type LucideIcon } from 'lucide-react';
import { consentApi } from '../../../services/consentApi';
import type { OnboardingState } from '../../../services/dashboardApi';
import { CONNECT_ERROR_FALLBACK, connectErrorMessage, scopesInWords } from './messages';

/** Whether this gateway can connect accounts for a tool: unknown when it could not be told. */
export type Setup = 'ready' | 'missing' | 'unknown';

export interface ConnectorUi {
  /** Where the account lives, for revoke wording: "Google". */
  provider: string;
  /** Sends the browser to the gateway, which signs in at the provider and returns to `returnPath`. */
  connectUrl: (returnPath: string) => string;
  /** From the onboarding answer; null when it could not be read. */
  setup: (onboarding: OnboardingState | null) => Setup;
  /** One line for an empty panel: what connecting this tool lets agents do. */
  pitch: string;
  /** The granted scopes as things agents can do. */
  scopesInWords: (scopes: string[]) => string[];
  /** A failed connect, from the callback's ?error=<code>. */
  connectError: (code: string) => string;
  /** Where to remove access by hand when the provider did not confirm a revoke. */
  revokeHint: string;
  /** What the gateway needs before anyone can connect an account. */
  requirement: {
    title: string;
    description: string;
    /** For admins: "a Google OAuth client and a credential vault key". */
    adminNeeds: string;
    /** For everyone else: "Google sign-in and the credential vault". */
    memberNeeds: string;
  };
}

const KNOWN: Record<string, ConnectorUi> = {
  gmail: {
    provider: 'Google',
    connectUrl: (returnPath) => consentApi.googleConnectUrl(returnPath),
    setup: (onboarding) => (!onboarding ? 'unknown' : onboarding.gmail.can_connect ? 'ready' : 'missing'),
    pitch:
      'Connect a Gmail account so your agents can read, draft and send email, with every request going through your rules.',
    scopesInWords,
    connectError: connectErrorMessage,
    revokeHint: 'Also remove Gatepoint at myaccount.google.com/permissions to be sure.',
    requirement: {
      title: 'Google sign-in and credential vault',
      description: 'Connect account needs a Google OAuth client and the vault key that encrypts saved sign-ins.',
      adminNeeds: 'a Google OAuth client and a credential vault key',
      memberNeeds: 'Google sign-in and the credential vault',
    },
  },
};

export const connectorUi = (id: string): ConnectorUi | null =>
  Object.prototype.hasOwnProperty.call(KNOWN, id) ? KNOWN[id] : null;

const ICONS: Record<string, LucideIcon> = { gmail: Mail, calendar: Calendar, drive: HardDrive };

export const connectorIcon = (id: string): LucideIcon => ICONS[id] ?? Plug;

export interface Tool {
  id: string;
  name: string;
}

/** "gmail" -> "Gmail" when the gateway did not name it. */
const nameFromId = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replace(/[_-]+/g, ' ');

/**
 * The tools to show, in the gateway's order: every tool it supports, then any tool an account is
 * connected to that it no longer lists. Without the gateway's list (the rules could not be read),
 * the tools this page knows how to connect stand in for it.
 */
export function toolsToShow(supported: Tool[], connectedIds: string[]): Tool[] {
  const base = supported.length ? supported : Object.keys(KNOWN).map((id) => ({ id, name: nameFromId(id) }));
  const tools = [...base];
  for (const id of connectedIds) {
    if (!tools.some((tool) => tool.id === id)) tools.push({ id, name: nameFromId(id) });
  }
  return tools;
}

/** A failed connect for a tool this page does not know: a plain fallback. */
export const connectErrorFor = (id: string | null, code: string): string =>
  id
    ? (connectorUi(id)?.connectError(code) ?? CONNECT_ERROR_FALLBACK.replace('Gmail', nameFromId(id)))
    : connectErrorMessage(code);
