// Helpers shared by the "Connect <provider>" routes (oauth2.ts, github.ts); the query and redirect
// helpers also serve the other browser-redirect flows (dashboard/slack.ts, portalGoogle.ts).
//
// /start and /callback are browser navigations, not XHR: /start answers 302 to the provider's
// consent screen and /callback answers 302 to WEB_APP_URL/connections?connected=<connector id>, or
// ?error=<code>&connector=<connector id> when nothing was stored. ?return_to=<path> on /start sends
// the browser back there instead; it is stored with the state, and the callback only ever uses the
// stored value, never its own query. The gp_session cookie is SameSite=Lax, so it arrives on both
// top-level GETs.
import type { Request } from "express";

import { getConfig } from "../../config";
import { HttpError } from "../../lib/errors";
import { EXPIRED_STATE_GRACE_MS, OAUTH_STATE_TTL_MS } from "../../lib/stateSweep";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { buildPortalCookieOptions, isSecureCookieRequest } from "../../utils/sessionCookie";

// Any member can connect their own account; the connection belongs to the signed-in user,
// so the root token and PATs (no browser, or no consent screen) are refused.
export const signedInUser = requireTenantRole("VIEWER", { actors: ["session"] });

export function userIdOf(req: Request): string {
  const { actor } = tenantOf(req);
  if (actor.kind === "root") {
    throw new Error("signedInUser must run before this handler.");
  }
  return actor.userId;
}

export function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** WEB_APP_URL plus the stored return path (or /connections), with `params` added to its query. */
export function webAppRedirect(params: Record<string, string>, returnPath: string | null = null): string {
  const url = new URL(`${getConfig().webAppUrl}${returnPath ?? "/connections"}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.href;
}

/** ?return_to, once: a repeated or non-string value is refused like an unsafe path. */
export function returnToParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }
  return value;
}

/** 503 before the user consents: without a vault key the tokens could not be stored afterwards. */
export function vaultNotConfigured(): HttpError {
  return new HttpError(
    503,
    "vault_not_configured",
    "The credential vault has no key, so connections cannot be stored: set VAULT_KEK_V1.",
  );
}

/**
 * The cookie /start sets to the flow's state, HttpOnly and scoped to the callback path, so the
 * callback can refuse a state that did not come from this browser. It outlives the state by the
 * sweep grace, so a slow consent still reaches the callback as state_expired (with its return
 * path), not as a state from another browser.
 */
export function stateCookieOptions(req: Request, callbackPath: string) {
  return {
    ...buildPortalCookieOptions({
      httpOnly: true,
      secure: isSecureCookieRequest(req, getConfig().cookieSecure),
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS + EXPIRED_STATE_GRACE_MS),
    }),
    path: callbackPath,
  };
}

/** The same cookie's options for clearing it (no expiry). */
export function clearStateCookieOptions(req: Request, callbackPath: string) {
  const { maxAge: _maxAge, expires: _expires, ...options } = stateCookieOptions(req, callbackPath);
  return options;
}
