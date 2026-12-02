// Plain-language lines for the consent screen, built only from what the consent API reports
// for each tool (its title, the rules' default effect, whether rules make exceptions, risk
// tier). Nothing here restates a particular policy, so the copy cannot drift from the rules.
import type { ConsentApiError, ConsentTool, RiskTier } from '../../services/consentApi';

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

export function describeTool(tool: ConsentTool): ToolLine {
  const what = inSentence(tool.title);
  const base = {
    key: tool.name,
    risk: RISK_LABEL[tool.risk_tier] ?? tool.risk_tier,
    needsConnection: !tool.available && !tool.blocked,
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

/** Why "Connect Gmail" came back without a connection (the callback's ?error= code). */
export function gmailErrorCopy(code: string): string {
  switch (code) {
    case 'access_denied':
      return 'You cancelled on Google’s screen, so Gmail was not connected.';
    case 'scope_not_granted':
      return 'Google did not grant Gmail access. Connect again and leave the Gmail boxes ticked.';
    case 'state_expired':
      return 'That took longer than 10 minutes. Connect Gmail again.';
    case 'no_refresh_token':
      return 'Google did not let Gatepoint stay connected. Connect Gmail again.';
    default:
      return 'Gmail could not be connected. Try again.';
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
