// Plain-language lines for the consent screen, built only from what the consent API reports
// for each tool (its title, the rules' default effect, whether rules make exceptions, risk
// tier). Nothing here restates a particular policy, so the copy cannot drift from the rules.
import { connectErrorMessage } from '../../app/pages/connections/messages';
import { providerOf } from '../../app/pages/connections/connectors';
import type {
  ConsentApiError,
  ConsentConnector,
  ConsentDetails,
  ConsentTool,
  RiskTier,
  ToolAvailability,
} from '../../services/consentApi';

export type Tone = 'allow' | 'ask' | 'block';

export interface ToolLine {
  key: string;
  tone: Tone;
  text: string;
  detail?: string;
  /** What the rule presets on it say, e.g. "Will ask you before committing to a default branch". */
  limits: string[];
  risk: string;
  /** Needs a connection before the app can use it. */
  needsConnection: boolean;
  /** Why the app can't use it yet, e.g. "Needs GitHub connected". Undefined when it can (or the rules block it). */
  setup?: string;
}

export interface ToolGroup {
  connector: string;
  lines: ToolLine[];
}

const RISK_LABEL: Record<RiskTier, string> = {
  READ: 'Reads',
  WRITE: 'Changes',
  DESTRUCTIVE: 'Permanent',
};

const TONE_ORDER: Record<Tone, number> = { allow: 0, ask: 1, block: 2 };

/** "Search email" -> "search email", for use inside a sentence. Leaves acronyms ("URL") alone. */
export function inSentence(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length > 1 && trimmed[1] === trimmed[1].toUpperCase() && /[A-Z]/.test(trimmed[1])) return trimmed;
  return trimmed.charAt(0).toLowerCase() + trimmed.slice(1);
}

/** The API's availability, or (from an older gateway) what `blocked` and `available` imply. */
export function availabilityOf(tool: ConsentTool): ToolAvailability {
  if (tool.availability) return tool.availability;
  if (tool.blocked) return 'blocked';
  return tool.available ? 'available' : 'needs_connection';
}

function setupNote(tool: ConsentTool, availability: ToolAvailability): string | undefined {
  const connector = tool.connector_name || tool.connector_id;
  if (availability === 'needs_connection') return `Needs ${connector} connected`;
  if (availability === 'needs_scopes') return `Needs more ${connector} access`;
  return undefined;
}

export function describeTool(tool: ConsentTool): ToolLine {
  const what = inSentence(tool.title);
  const availability = availabilityOf(tool);
  const base = {
    key: tool.name,
    risk: RISK_LABEL[tool.risk_tier] ?? tool.risk_tier,
    needsConnection: availability === 'needs_connection' || availability === 'needs_scopes',
    setup: setupNote(tool, availability),
    limits: tool.blocked ? [] : (tool.limits ?? []),
  };

  if (tool.blocked) return { ...base, tone: 'block', text: `Can't ${what}` };
  if (tool.default_effect === 'deny') {
    return { ...base, tone: 'block', text: `Can't ${what}`, detail: 'Except where your rules allow it.' };
  }
  // The limits say which requests the rules treat differently; without any, say only that some are.
  const detail = tool.has_exceptions && !base.limits.length ? 'Your rules treat some requests differently.' : undefined;
  if (tool.default_effect === 'require_approval') {
    return { ...base, tone: 'ask', text: `Will ask you before it can ${what}`, detail };
  }
  return { ...base, tone: 'allow', text: `Can ${what}`, detail };
}

/** Lines grouped by connector (in API order), each group sorted allow, ask, block. */
export function groupTools(tools: ConsentTool[]): ToolGroup[] {
  const groups = new Map<string, ToolLine[]>();
  for (const tool of tools) {
    const connector = tool.connector_name || tool.connector_id;
    const lines = groups.get(connector) ?? [];
    lines.push(describeTool(tool));
    groups.set(connector, lines);
  }
  return [...groups].map(([connector, lines]) => ({
    connector,
    lines: [...lines].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]),
  }));
}

export type ErrorKind =
  'missing_request' | 'not_found' | 'expired' | 'decided' | 'network' | 'session' | 'bad_redirect' | 'unknown';

export function errorKindOf(error: ConsentApiError): ErrorKind {
  if (error.status === 0) return 'network';
  if (error.status === 404) return 'not_found';
  if (error.status === 410) return 'expired';
  if (error.status === 409) return 'decided';
  if (error.status === 403) return 'session';
  return 'unknown';
}

export interface ErrorCopy {
  title: string;
  body: string;
  /** Offer a "Try again" button (the request may still work). */
  retry: boolean;
}

export function errorCopy(kind: ErrorKind, clientName?: string): ErrorCopy {
  const app = clientName || 'the app';
  switch (kind) {
    case 'missing_request':
      return {
        title: 'This link is incomplete',
        body: `It has no connection request in it. Go back to ${app} and connect Gatepoint again.`,
        retry: false,
      };
    case 'not_found':
      return {
        title: "We couldn't find this request",
        body: `It may have been opened with a different Gatepoint account or workspace. Go back to ${app} and connect again.`,
        retry: false,
      };
    case 'expired':
      return {
        title: 'This request expired',
        body: `Connection requests last 15 minutes. Go back to ${app} and connect again.`,
        retry: false,
      };
    case 'decided':
      return {
        title: 'This request was already answered',
        body: `If ${app} is still waiting, go back to it and connect again.`,
        retry: false,
      };
    case 'network':
      return {
        title: "We couldn't reach Gatepoint",
        body: 'Check your internet connection, then try again. Nothing was changed.',
        retry: true,
      };
    case 'session':
      return {
        title: 'Your session changed',
        body: 'Reload this page to continue. If it keeps happening, sign out and connect again.',
        retry: true,
      };
    case 'bad_redirect':
      return {
        title: "We can't send you back to this app",
        body: `${app} gave an address Gatepoint won't open. Contact the app's developer.`,
        retry: false,
      };
    default:
      return {
        title: 'Something went wrong',
        body: 'Gatepoint could not load this request. Try again in a moment.',
        retry: true,
      };
  }
}

/**
 * Whether any connector has an account the app can use. It never gates Allow: with none, the app
 * connects without tools. A gateway that runs no connector at all (or does not report them) counts
 * as having nothing to connect, so the screen shows no "connect an account" note.
 */
export function hasUsableAccount(details: Pick<ConsentDetails, 'connectors'>): boolean {
  const connectors = details.connectors ?? [];
  return connectors.length === 0 || connectors.some((connector) => connector.usable);
}

/** The connector's provider sign-in name ("Google" for Gmail), for error copy. */
const providerName = (connector: ConsentConnector) =>
  connector.connect ? (providerOf({ connect: connector.connect })?.name ?? connector.name) : connector.name;

/** Back from a provider's sign-in: ?connected=<connector> or ?error=<code>&connector=<connector>. */
export type ConnectReturn =
  { kind: 'connected'; connector: string } | { kind: 'error'; connector: string; code: string };

export function connectReturnFrom(params: URLSearchParams): ConnectReturn | null {
  const connected = params.get('connected');
  if (connected) return { kind: 'connected', connector: connected };
  const error = params.get('error');
  const connector = params.get('connector');
  if (error && connector) return { kind: 'error', connector, code: error };
  return null;
}

/** Why "Connect GitHub" came back without a connection (the callback's ?error= code). */
export function connectErrorCopy(code: string, connector: ConsentConnector): string {
  return connectErrorMessage(code, connector.name, providerName(connector));
}

export interface ConnectorCopy {
  /** One line under the connector's name: whose account, and what is missing. */
  status: string;
  tone: 'ok' | 'warn' | 'muted';
  /** "Connect GitHub" or "Reconnect GitHub"; null when nothing needs doing. */
  action: string | null;
}

/** What the consent screen says about one connector and which button it offers. */
export function connectorCopy(connector: ConsentConnector, clientName: string): ConnectorCopy {
  const { name, account } = connector;
  const as = account ? ` as ${account}` : '';
  const needScopes = connector.tools.needs_scopes;
  switch (connector.state) {
    case 'connected':
      return { status: `Connected${as}.`, tone: 'ok', action: null };
    case 'partial':
      return {
        status: `Connected${as}. ${needScopes === 1 ? '1 tool needs' : `${needScopes} tools need`} more access; reconnect to grant it.`,
        tone: 'ok',
        action: `Reconnect ${name}`,
      };
    case 'needs_scopes':
      return {
        status: `Connected${as}, but without the access ${clientName} needs. Reconnect and allow it.`,
        tone: 'warn',
        action: `Reconnect ${name}`,
      };
    case 'reconnect':
      return {
        status:
          connector.status === 'REVOKED'
            ? `${account ?? `Your ${name} account`} was disconnected. Reconnect it so ${clientName} can use ${name}.`
            : `Gatepoint lost access to ${account ?? `your ${name} account`}. Reconnect it so ${clientName} can use ${name}.`,
        tone: 'warn',
        action: `Reconnect ${name}`,
      };
    default:
      return { status: 'Not connected.', tone: 'muted', action: `Connect ${name}` };
  }
}

/** True for a redirect the browser can safely be sent to (not javascript:, data: and the like). */
export function isNavigableRedirect(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return !['javascript:', 'data:', 'vbscript:', 'blob:', 'file:'].includes(url.protocol);
}
