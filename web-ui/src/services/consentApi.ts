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
  connections: {
    gmail: {
      connected: boolean;
      status: string | null;
      email: string | null;
      /** This gateway can run "Connect Gmail" (it has a Google OAuth client). */
      can_connect?: boolean;
    };
  };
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

  /** "Connect Gmail", coming back to `returnTo` (a web app path) when Google is done. */
  googleConnectUrl(returnTo: string): string {
    return `${API_BASE_URL}/v1/connections/google/start?${new URLSearchParams({ return_to: returnTo }).toString()}`;
  },
};
