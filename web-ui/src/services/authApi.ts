import { API_BASE_URL } from '../config';
import { csrfHeaders } from '../utils/adminToken';
import { safeReturnTo } from '../utils/returnTo';

/** What /v1/portal/login, /v1/portal/verify-email and (on a gateway without email) /v1/portal/signup answer. */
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

/**
 * What /v1/portal/signup answers on a gateway that sends email, whether or not the address had an
 * account: nobody is signed in until the emailed link is opened.
 */
export interface VerificationSent {
  status: 'verification_sent';
  email: string;
}

export const isVerificationSent = (body: object): body is VerificationSent =>
  (body as { status?: unknown }).status === 'verification_sent';

/** A refusal from the gateway, with its code (e.g. email_not_verified). */
export class AuthApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AuthApiError';
  }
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
  const body = data as { error?: { code?: unknown; message?: unknown }; message?: unknown } | null;
  const message = body?.error?.message ?? body?.message;
  const code = body?.error?.code;
  throw new AuthApiError(
    typeof code === 'string' ? code : 'request_failed',
    typeof message === 'string' && message ? message : text || 'Request failed',
  );
};

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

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
    const response = await post('/v1/portal/signup', {
      tenant_name: payload.tenantName,
      email: payload.email,
      password: payload.password,
      name: payload.name,
      return_to: payload.returnTo,
      invitation: payload.invitation,
    });
    return handleResponse<PortalAuthResponse | VerificationSent>(response);
  },
  async login(payload: { tenantId?: string; email: string; password: string; returnTo?: string }) {
    const response = await post('/v1/portal/login', {
      tenant_id: payload.tenantId,
      email: payload.email,
      password: payload.password,
      return_to: payload.returnTo,
    });
    return handleResponse<PortalAuthResponse>(response);
  },
  /** Opens the link emailed at sign-up, with the password the account was created with: confirms the address and signs in. */
  async verifyEmail(token: string, password: string) {
    return handleResponse<PortalAuthResponse>(await post('/v1/portal/verify-email', { token, password }));
  },
  /** Emails a new confirmation link. The gateway answers the same whether or not one was sent. */
  async resendVerification(email: string, returnTo?: string) {
    await handleResponse(await post('/v1/portal/verify-email/resend', { email, return_to: safeReturnTo(returnTo) }));
  },
  /** Emails a link to choose a new password. The gateway answers the same whether or not one was sent. */
  async requestPasswordReset(email: string) {
    await handleResponse(await post('/v1/portal/password-reset', { email }));
  },
  async resetPassword(token: string, password: string) {
    await handleResponse(await post('/v1/portal/password-reset/confirm', { token, password }));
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
    const response = await post('/v1/portal/logout', {}, csrfHeaders('POST'));
    if (response.status === 401) return;
    await handleResponse(response);
  },
};

/** The token in an emailed link's fragment, such as "#token=gpet_...", which the browser never sends to a server. */
export function emailTokenFromHash(hash: string): string | undefined {
  return new URLSearchParams(hash.replace(/^#/, '')).get('token')?.trim() || undefined;
}

/** An operator's sign-up invitation: its secret, and the address it was issued for when the link says. */
export type SignupInvitation = { secret: string; email?: string };

/**
 * The sign-up invitation in a location hash such as "#signup_invite=gpsi_...&email=priya%40acme.com",
 * or undefined. The operator's link carries it in the fragment, which the browser never sends to a
 * server. The address only fills in the form; the gateway checks the invitation is for it.
 */
export function signupInvitationFromHash(hash: string): SignupInvitation | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const secret = params.get('signup_invite')?.trim();
  if (!secret) return undefined;
  const email = params.get('email')?.trim();
  return email ? { secret, email } : { secret };
}

// The invitation, once read from the link and dropped from the address bar, lives here for this
// tab so a reload still has it. Cleared once someone signs in.
const SIGNUP_INVITATION_KEY = 'gatepoint.signupInvitation';

export function rememberSignupInvitation(invitation: SignupInvitation): void {
  try {
    window.sessionStorage.setItem(SIGNUP_INVITATION_KEY, JSON.stringify(invitation));
  } catch {
    // Storage blocked: the invitation still works until the page is reloaded.
  }
}

export function rememberedSignupInvitation(): SignupInvitation | undefined {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(SIGNUP_INVITATION_KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { secret, email } = parsed as Record<string, unknown>;
    if (typeof secret !== 'string' || secret === '') return undefined;
    return typeof email === 'string' && email !== '' ? { secret, email } : { secret };
  } catch {
    return undefined;
  }
}

export function forgetSignupInvitation(): void {
  try {
    window.sessionStorage.removeItem(SIGNUP_INVITATION_KEY);
  } catch {
    // Nothing stored, or storage blocked.
  }
}
