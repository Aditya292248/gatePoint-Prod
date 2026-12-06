// The gateway's consent API for the MCP OAuth flow (gateway/src/routes/oauth/consent.ts).
// /authorize sends the browser to /connect/consent?request=<id>; that page reads the request
// here and posts the user's decision, then follows redirect_to back to the client.
import { API_BASE_URL } from '../config';
import { csrfHeaders } from '../utils/adminToken';

export type DefaultEffect = 'allow' | 'require_approval' | 'deny';
export type RiskTier = 'READ' | 'WRITE' | 'DESTRUCTIVE';

export interface ConsentTool {
  name: string;
  action_id: string;
  connector_id: string;
  connector_name?: string;
  title: string;
  risk_tier: RiskTier;
  default_effect: DefaultEffect;
  /** Some calls get a different answer than the default (a rule matches them). */
  has_exceptions?: boolean;
  /** Every call is denied; the app never sees this tool. */
  blocked?: boolean;
  /** Rule presets that narrow it, in plain words: "Can only use acme/web". */
  limits?: string[];
  /** The user's connections cover what this tool needs. */
  available: boolean;
  /** Whether the app can use it now, and if not why: no connection, missing scopes, or the rules. */
  availability?: ToolAvailability;
}

export type ToolAvailability = 'available' | 'needs_connection' | 'needs_scopes' | 'blocked';

/**
 * connected: covers every tool. partial: covers some, the rest need more access. needs_scopes:
 * connected without the access any tool needs. reconnect: broken or disconnected. not_connected.
 */
export type ConnectorState = 'connected' | 'partial' | 'needs_scopes' | 'reconnect' | 'not_connected';

/** One connector from the gateway's registry, with the user's account for it. */
export interface ConsentConnector {
  connector_id: string;
  name: string;
  /** The manifest's icon name ("mail"); older gateways leave it out. */
  icon?: string;
  state: ConnectorState;
  /** The app can use at least one of its tools through this account. */
  usable: boolean;
  status: 'ACTIVE' | 'ERROR' | 'REVOKED' | null;
  /** Email address or login. */
  account: string | null;
  /** How to connect an account; available is false when this gateway can't run that flow. */
  connect: { provider: string; path: string; available: boolean } | null;
  tools: Record<ToolAvailability, number>;
}

export interface ConsentDetails {
  request: { id: string; expires_at: string };
  client: {
    client_id: string;
    name: string;
    logo_uri: string | null;
    client_uri: string | null;
    registration: 'dynamic' | 'metadata_document';
    client_id_host: string | null;
    redirect_uri: string;
    redirect_host: string;
    loopback_redirect: boolean;
  };
  workspace: { tenant_id: string; name: string };
  user: { id: string; email: string; display_name: string | null };
  agent: { id: string | null; name: string; exists: boolean };
  tools: ConsentTool[];
  /** Every connector the gateway runs, in its order. */
  connectors: ConsentConnector[];
}

export interface ConsentOutcome {
  decision: 'approve' | 'deny';
  redirect_to: string;
  agent_id?: string;
  grant_id?: string;
}

/** A failed request: `status` 0 means the gateway could not be reached at all. */
export class ConsentApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConsentApiError';
  }
}

const consentUrl = (requestId: string) => `${API_BASE_URL}/v1/oauth/consent/${encodeURIComponent(requestId)}`;

async function send<T>(url: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: 'include', cache: 'no-store', ...init });
  } catch {
    throw new ConsentApiError(0, 'network_error', 'Could not reach Gatepoint.');
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON (a proxy error page, say); the status alone decides.
  }
  if (!response.ok) {
    const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    throw new ConsentApiError(
      response.status,
      typeof error?.code === 'string' ? error.code : 'http_error',
      typeof error?.message === 'string' ? error.message : `Request failed (${response.status}).`,
    );
  }
  return body as T;
}

export const consentApi = {
  getDetails(requestId: string): Promise<ConsentDetails> {
    return send<ConsentDetails>(consentUrl(requestId), { method: 'GET', headers: { Accept: 'application/json' } });
  },

  decide(requestId: string, decision: 'approve' | 'deny'): Promise<ConsentOutcome> {
    return send<ConsentOutcome>(consentUrl(requestId), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...csrfHeaders('POST') },
      body: JSON.stringify({ decision }),
    });
  },

  /** "Connect GitHub" and the like, coming back to `returnTo` (a web app path) when the provider is done. */
  connectUrl(connector: Pick<ConsentConnector, 'connector_id' | 'connect'>, returnTo: string): string | null {
    if (!connector.connect) return null;
    const query = new URLSearchParams({ connector: connector.connector_id, return_to: returnTo });
    return `${API_BASE_URL}${connector.connect.path}?${query.toString()}`;
  },
};
