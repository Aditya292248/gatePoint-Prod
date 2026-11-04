import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../lib/errors";
import { constantTimeCompare } from "../utils/security";
import { CSRF_COOKIE, CSRF_HEADER, readCookie } from "../utils/sessionCookie";

/** How a portal request presented its credential. */
export type AuthTransport = "cookie" | "header";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Double-submit CSRF check. Only cookie-authenticated, state-changing requests need
 * the X-CSRF-Token header to match the gp_csrf cookie: a cross-site page can make the
 * browser send cookies but cannot read gp_csrf or set custom headers. Requests that
 * carry their credential in a header (root token, PAT) are exempt.
 */
export function isCsrfValid(input: {
  method: string;
  transport: AuthTransport | undefined;
  cookieToken: string | undefined;
  headerToken: string | undefined;
}): boolean {
  if (input.transport !== "cookie" || SAFE_METHODS.has(input.method.toUpperCase())) {
    return true;
  }

  if (!input.cookieToken || !input.headerToken) {
    return false;
  }

  return constantTimeCompare(input.cookieToken, input.headerToken);
}

/** Throws 403 csrf_failed when the request fails the double-submit check. */
export function assertCsrf(req: Request, transport: AuthTransport | undefined): void {
  const valid = isCsrfValid({
    method: req.method,
    transport,
    cookieToken: readCookie(req, CSRF_COOKIE),
    headerToken: req.header(CSRF_HEADER) || undefined,
  });

  if (!valid) {
    throw new HttpError(403, "csrf_failed", "Missing or invalid CSRF token.");
  }
}

/**
 * Express middleware that runs after authentication and reads the transport from
 * req.portalAuth.via.
 */
export function csrfProtection(req: Request, _res: Response, next: NextFunction): void {
  const transport = (req as Request & { portalAuth?: { via?: AuthTransport } }).portalAuth?.via;

  try {
    assertCsrf(req, transport);
  } catch (error) {
    next(error);
    return;
  }

  next();
}
