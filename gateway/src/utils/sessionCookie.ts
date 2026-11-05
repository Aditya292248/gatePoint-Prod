import { randomBytes } from "crypto";
import type { CookieOptions, Request, Response } from "express";

export const SESSION_COOKIE = "gp_session";
export const CSRF_COOKIE = "gp_csrf";
export const CSRF_HEADER = "X-CSRF-Token";

export const generateCsrfToken = () => randomBytes(32).toString("base64url");

/**
 * Cookie options for the portal session (HttpOnly) and the CSRF cookie (readable by
 * the web UI so it can echo it back in X-CSRF-Token). Secure is set when the request
 * arrived over HTTPS (req.secure honours TRUST_PROXY) or COOKIE_SECURE=true.
 * Express turns maxAge (ms) into Max-Age (seconds) plus Expires.
 */
export function buildPortalCookieOptions(options: {
  httpOnly: boolean;
  secure: boolean;
  expiresAt?: Date;
  now?: number;
}): CookieOptions {
  const cookieOptions: CookieOptions = {
    httpOnly: options.httpOnly,
    secure: options.secure,
    sameSite: "lax",
    path: "/",
  };

  if (options.expiresAt) {
    const now = options.now ?? Date.now();
    cookieOptions.maxAge = Math.max(0, options.expiresAt.getTime() - now);
  }

  return cookieOptions;
}

export function isSecureCookieRequest(req: Request, cookieSecure: boolean): boolean {
  return cookieSecure || req.secure;
}

export function setPortalSessionCookies(
  req: Request,
  res: Response,
  session: { token: string; expiresAt: Date },
  cookieSecure: boolean,
): void {
  const secure = isSecureCookieRequest(req, cookieSecure);
  res.cookie(
    SESSION_COOKIE,
    session.token,
    buildPortalCookieOptions({ httpOnly: true, secure, expiresAt: session.expiresAt }),
  );
  res.cookie(
    CSRF_COOKIE,
    generateCsrfToken(),
    buildPortalCookieOptions({ httpOnly: false, secure, expiresAt: session.expiresAt }),
  );
}

export function clearPortalSessionCookies(req: Request, res: Response, cookieSecure: boolean): void {
  const secure = isSecureCookieRequest(req, cookieSecure);
  res.clearCookie(SESSION_COOKIE, buildPortalCookieOptions({ httpOnly: true, secure }));
  res.clearCookie(CSRF_COOKIE, buildPortalCookieOptions({ httpOnly: false, secure }));
}

export function readCookie(req: Request, name: string): string | undefined {
  const value = (req.cookies as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
