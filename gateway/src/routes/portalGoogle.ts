// /v1/portal/google/start and /callback: "Sign in with Google" for the portal (no session needed).
//
// Both are browser navigations: the web UI's "Continue with Google" button goes to
// /start?return_to=<path>, which answers 302 to Google (or, in fake mode, straight to /callback)
// and sets a short-lived HttpOnly cookie binding the attempt to this browser. Google sends the
// browser back to /callback, which on success sets the same gp_session + gp_csrf cookies as
// password login and answers 302 to WEB_APP_URL + the stored return path (default /dashboard).
// On failure it answers 302 to WEB_APP_URL/dashboard?google_error=<code> (plus returnTo when the
// attempt was this browser's), and no session is created.
//
// return_to must be a same-origin relative path (400 invalid_return_to otherwise). It is stored
// with the state; the callback only ever uses the stored value, never its own query.
// Without GOOGLE_CLIENT_ID/SECRET (and without GOOGLE_SIGNIN_FAKE=true) both answer 503.
import express, { type NextFunction, type Request, type Response } from "express";

import { getConfig, GOOGLE_SIGNIN_CALLBACK_PATH } from "../config";
import { asyncHandler } from "../lib/asyncHandler";
import { HttpError } from "../lib/errors";
import {
  GoogleSignInError,
  SIGNIN_STATE_TTL_MS,
  completeGoogleSignIn,
  googleSignInMode,
  startGoogleSignIn,
} from "../portal/googleSignIn";
import { extractAuditContext } from "../services/auditLog";
import { createPortalSession } from "../utils/session";
import { isSecureCookieRequest, readCookie, setPortalSessionCookies } from "../utils/sessionCookie";

/** Holds the state of the attempt this browser started; sent back only to /v1/portal/google/*. */
export const GOOGLE_SIGNIN_COOKIE = "gp_google_signin";
const COOKIE_PATH = "/v1/portal/google";

const SIGN_IN_PATH = "/dashboard";

const router = express.Router();

function requireSignInConfigured(_req: Request, _res: Response, next: NextFunction): void {
  try {
    googleSignInMode();
    next();
  } catch (error) {
    next(error);
  }
}

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** ?return_to, once: a repeated or non-string value is refused like an unsafe path. */
function returnToParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }
  return value;
}

function bindingCookieOptions(req: Request) {
  return {
    httpOnly: true,
    secure: isSecureCookieRequest(req, getConfig().cookieSecure),
    // Lax: sent on the top-level GET from Google back to the callback.
    sameSite: "lax" as const,
    path: COOKIE_PATH,
  };
}

/** The sign-in page with ?google_error=<code>, keeping where the user was headed when known. */
function errorRedirect(code: string, returnPath: string | null): string {
  const url = new URL(`${getConfig().webAppUrl}${SIGN_IN_PATH}`);
  url.searchParams.set("google_error", code);
  if (returnPath) url.searchParams.set("returnTo", returnPath);
  return url.href;
}

router.get(
  "/v1/portal/google/start",
  requireSignInConfigured,
  asyncHandler(async (req, res) => {
    const { url, state } = await startGoogleSignIn({ returnPath: returnToParam(req.query.return_to) });
    res.cookie(GOOGLE_SIGNIN_COOKIE, state, { ...bindingCookieOptions(req), maxAge: SIGNIN_STATE_TTL_MS });
    res.set("Cache-Control", "no-store");
    res.redirect(302, url);
  }),
);

router.get(
  GOOGLE_SIGNIN_CALLBACK_PATH,
  requireSignInConfigured,
  asyncHandler(async (req, res) => {
    const boundState = readCookie(req, GOOGLE_SIGNIN_COOKIE);
    const state = stringParam(req.query.state);
    // Only the attempt this callback is for ends here: a stray or forged callback must not
    // clear the binding of a sign-in this browser still has in progress.
    if (boundState !== undefined && boundState === state) {
      res.clearCookie(GOOGLE_SIGNIN_COOKIE, bindingCookieOptions(req));
    }
    res.set("Cache-Control", "no-store");

    try {
      const result = await completeGoogleSignIn({
        query: {
          code: stringParam(req.query.code),
          state,
          error: stringParam(req.query.error),
        },
        boundState,
        log: req.log,
        auditContext: extractAuditContext(req),
      });
      const session = await createPortalSession({
        tenantId: result.tenantId,
        userId: result.user.id,
        role: result.role,
      });
      setPortalSessionCookies(req, res, session, getConfig().cookieSecure);
      req.log.info(
        { userId: result.user.id, tenantId: result.tenantId, outcome: result.outcome },
        "Signed in with Google",
      );
      res.redirect(302, `${getConfig().webAppUrl}${result.returnPath ?? SIGN_IN_PATH}`);
    } catch (error) {
      if (!(error instanceof GoogleSignInError)) {
        // A browser navigation should not end on a JSON error page. Nothing was signed in.
        req.log.error({ err: error }, "Google sign-in failed unexpectedly");
        res.redirect(302, errorRedirect("server_error", null));
        return;
      }
      req.log.warn({ code: error.code, reason: error.message }, "Google sign-in refused");
      res.redirect(302, errorRedirect(error.code, error.returnPath));
    }
  }),
);

export { router as portalGoogleRoutes };
