import { API_BASE_URL } from '../config';
import { csrfHeaders } from '../utils/adminToken';
import { safeReturnTo } from '../utils/returnTo';

/** What /v1/portal/login and /v1/portal/signup answer. */
export interface PortalAuthResponse {
  tenant_id: string;
  tenant_name: string;
  user_id: string;
  email: string;
  name?: string | null;
  expires_at: string;
  /** The return_to that was sent, normalized; only present when it passed the gateway's checks. */
  return_to?: string;
}

const handleResponse = async <T = unknown>(response: Response): Promise<T> => {
  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON; fall back to the raw text below.
  }

  if (response.ok) {
    return data as T;
  }

  // The gateway answers { error: { code, message } }.
  const body = data as { error?: { message?: unknown }; message?: unknown } | null;
  const message = body?.error?.message ?? body?.message;
  throw new Error(typeof message === 'string' && message ? message : text || 'Request failed');
};

export const authApi = {
  async signup(payload: {
    tenantName: string;
    email: string;
    password: string;
    name?: string;
    returnTo?: string;
    /** A sign-up invitation's secret (from a #signup_invite= link); a gateway with an allow-list needs it. */
    invitation?: string;
  }) {
    const response = await fetch(`${API_BASE_URL}/v1/portal/signup`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_name: payload.tenantName,
        email: payload.email,
        password: payload.password,
        name: payload.name,
        return_to: payload.returnTo,
        invitation: payload.invitation,
      }),
    });

    return handleResponse<PortalAuthResponse>(response);
  },
  async login(payload: { tenantId?: string; email: string; password: string; returnTo?: string }) {
    const response = await fetch(`${API_BASE_URL}/v1/portal/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: payload.tenantId,
        email: payload.email,
        password: payload.password,
        return_to: payload.returnTo,
      }),
    });

    return handleResponse<PortalAuthResponse>(response);
  },
  /**
   * Where "Continue with Google" navigates (not fetched: it is a chain of redirects). An unsafe
   * returnTo is left out, so the gateway lands on the sign-in page instead.
   */
  googleSignInUrl(returnTo?: string): string {
    const safe = safeReturnTo(returnTo);
    const query = safe ? `?${new URLSearchParams({ return_to: safe }).toString()}` : '';
    return `${API_BASE_URL}/v1/portal/google/start${query}`;
  },
  /**
   * Ends the session on the gateway. Resolves only when the gateway says the session is gone: a 204
   * (revoked, cookies cleared) or a 401 (it has no live session for this browser to begin with).
   * Rejects on anything else (a 5xx, a refused CSRF check, a network error), so the caller does not
   * show "signed out" while the session is still live.
   */
  async logout() {
    const response = await fetch(`${API_BASE_URL}/v1/portal/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...csrfHeaders('POST'),
      },
      body: JSON.stringify({}),
    });

    if (response.status === 401) {
      return;
    }

    await handleResponse(response);
  },
};

/**
 * The sign-up invitation in a location hash such as "#signup_invite=gpsi_...", or undefined. The
 * operator's link carries it in the fragment, which the browser never sends to a server.
 */
export function signupInvitationFromHash(hash: string): string | undefined {
  const invite = new URLSearchParams(hash.replace(/^#/, '')).get('signup_invite')?.trim();
  return invite ? invite : undefined;
}
