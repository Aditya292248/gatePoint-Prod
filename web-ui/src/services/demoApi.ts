// The hosted demo's visitor API (gateway/src/routes/demo.ts). The invitation secret comes from the
// link's fragment (#invite=...), which the browser never sends anywhere, and is only ever posted
// in a JSON body. The browser key identifies this browser to the invitation: the browser that
// redeemed a link can come back to its demo, another browser cannot.
import { API_BASE_URL } from '../config';
import { csrfHeaders } from '../utils/adminToken';

export type DemoClient = 'claude' | 'chatgpt';
export type InvitationState = 'ready' | 'claimed_here' | 'claimed_elsewhere' | 'expired' | 'ended';

export interface InvitationStatus {
  state: InvitationState;
  client: DemoClient | null;
  redeem_by: string;
  demo_hours: number;
}

export interface RedeemedDemo {
  status: 'created' | 'resumed';
  client: DemoClient;
  tenant_id: string;
  tenant_name: string;
  email: string;
  name: string | null;
  demo_expires_at: string;
  session_expires_at: string;
}

export interface CurrentDemo {
  client: DemoClient | null;
  demo_expires_at: string;
  mcp_url: string;
}

export type ConnectionState = 'not_started' | 'consent_pending' | 'authorized' | 'connected';
export type ForwardStatus =
  'waiting' | 'denied' | 'blocked' | 'expired' | 'approved' | 'executing' | 'executed' | 'failed' | 'outcome_unknown';

/** GET /v1/demo/progress: what the guided setup page shows. */
export interface DemoProgress {
  chosen_client: DemoClient | null;
  demo_expires_at: string;
  mcp_url: string;
  /** Approvals waiting in this workspace, for the shell's badge. */
  pending_approvals: number;
  connection: {
    state: ConnectionState;
    /** kind is set only when the client's OAuth registration proves it is Claude or ChatGPT. */
    client: { kind: DemoClient | null; name: string; verified: boolean } | null;
    agent: { id: string; name: string | null } | null;
  };
  forward: {
    tool_call_id: string;
    approval_id: string | null;
    agent_id: string;
    status: ForwardStatus;
    /** For "blocked": a Block rule, or too many approvals already waiting. */
    blocked_reason: 'rule' | 'approval_limit' | null;
    recipients: string[];
    external: boolean;
    /** From the demo mailbox itself, never from the assistant. */
    message: { id: string; subject: string; from: string; attachments: string[] } | null;
    created_at: string;
    decided_at: string | null;
    /** The assistant that made this forward (kind only when Gatepoint verified it). */
    client: { kind: DemoClient | null; name: string; verified: boolean } | null;
    /** For "executed": whether the simulated mailbox's outbox still holds the message (null: unknown). */
    in_outbox: boolean | null;
    /** Other forwards of this visitor's that are waiting for a decision. */
    others_waiting: number;
    /** Other forwards of this visitor's that were sent. */
    others_sent: number;
    /** Whether this is a forward of the invoice the demo prompt asks for. */
    prompt_invoice: boolean;
  } | null;
}

export class DemoApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DemoApiError';
  }
}

async function demoRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...csrfHeaders(init.method), ...init.headers },
    });
  } catch {
    throw new DemoApiError(0, 'network_error', 'Gatepoint could not be reached. Check your connection and try again.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const error = body?.error ?? {};
    throw new DemoApiError(
      response.status,
      typeof error.code === 'string' ? error.code : 'request_failed',
      typeof error.message === 'string' ? error.message : `Request failed (${response.status}).`,
    );
  }
  return body as T;
}

export const demoApi = {
  status: (invitation: string, browserKey: string) =>
    demoRequest<InvitationStatus>('/v1/demo/invitations/status', {
      method: 'POST',
      body: JSON.stringify({ invitation, browser_key: browserKey }),
    }),
  redeem: (invitation: string, browserKey: string, client: DemoClient) =>
    demoRequest<RedeemedDemo>('/v1/demo/redeem', {
      method: 'POST',
      body: JSON.stringify({ invitation, browser_key: browserKey, client }),
    }),
  current: () => demoRequest<CurrentDemo>('/v1/demo/current'),
  progress: () => demoRequest<DemoProgress>('/v1/demo/progress'),
  /** True when this gateway runs the hosted demo (GET /v1/demo/mode answers 200); false otherwise or on failure. */
  isDemoGateway: async (): Promise<boolean> => {
    try {
      await demoRequest<{ demo: boolean }>('/v1/demo/mode');
      return true;
    } catch {
      return false;
    }
  },
};

const BROWSER_KEY_STORAGE = 'gatepoint.demo.browserKey';

function randomKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

let memoryKey: string | null = null;

/**
 * This browser's demo key, created on first use and kept in localStorage. Where storage is
 * unavailable (some private windows), a key for this page load only: the demo still starts, but
 * reopening the link later in this browser cannot resume it.
 */
export function browserKey(): string {
  try {
    const stored = window.localStorage.getItem(BROWSER_KEY_STORAGE);
    if (stored && /^[A-Za-z0-9_-]{32,128}$/.test(stored)) return stored;
    const created = randomKey();
    window.localStorage.setItem(BROWSER_KEY_STORAGE, created);
    return created;
  } catch {
    memoryKey ??= randomKey();
    return memoryKey;
  }
}

/** The invitation secret in a location hash such as "#invite=gpi_...", or null. */
export function invitationFromHash(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const invite = params.get('invite')?.trim();
  return invite ? invite : null;
}
