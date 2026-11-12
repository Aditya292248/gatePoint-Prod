// /v1/connections/google/start and /callback: "Connect Gmail" for a signed-in dashboard user.
//
// Both are browser navigations, not XHR: the web UI links (or assigns window.location) to
// /start, which answers 302 to Google's consent screen; Google sends the browser back to
// /callback, which answers 302 to WEB_APP_URL/connections?connected=gmail, or
// ?error=<code>&connector=gmail when nothing was stored. The gp_session cookie is SameSite=Lax,
// so it arrives on both top-level GETs. Without GOOGLE_CLIENT_ID/SECRET (or without a vault
// key) both answer 503.
import express, { type NextFunction, type Request, type Response } from "express";

import { getConfig } from "../../config";
import {
  GMAIL_CONNECTOR_ID,
  GoogleAuthorizationError,
  completeGoogleAuthorization,
  requireGoogleConfig,
  startGoogleAuthorization,
  type GoogleCallbackQuery,
} from "../../connections/google";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";

const router = express.Router();

/**
 * 503 before anything else when a connection could not be completed: no Google client
 * (google_oauth_not_configured), or no vault key to store the refresh token with
 * (vault_not_configured, which would otherwise fail only after the user consented).
 */
function requireGoogleOAuth(_req: Request, _res: Response, next: NextFunction): void {
  try {
    requireGoogleConfig();
    if (!getConfig().vault.configured) {
      throw new HttpError(
        503,
        "vault_not_configured",
        "The credential vault has no key, so connections cannot be stored: set VAULT_KEK_V1.",
      );
    }
    next();
  } catch (error) {
    next(error);
  }
}

// Any member can connect their own account; the connection belongs to the signed-in user,
// so the root token and PATs (no browser, or no consent screen) are refused.
const signedInUser = requireTenantRole("VIEWER", { actors: ["session"] });

function userIdOf(req: Request): string {
  const { actor } = tenantOf(req);
  if (actor.kind === "root") {
    throw new Error("signedInUser must run before this handler.");
  }
  return actor.userId;
}

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function webAppRedirect(params: Record<string, string>): string {
  return `${getConfig().webAppUrl}/connections?${new URLSearchParams(params).toString()}`;
}

router.get(
  "/v1/connections/google/start",
  requireGoogleOAuth,
  authenticateRootAdmin,
  signedInUser,
  asyncHandler(async (req, res) => {
    const url = await startGoogleAuthorization({ tenantId: tenantOf(req).id, userId: userIdOf(req) });
    res.set("Cache-Control", "no-store");
    res.redirect(302, url);
  }),
);

router.get(
  "/v1/connections/google/callback",
  requireGoogleOAuth,
  authenticateRootAdmin,
  signedInUser,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = userIdOf(req);
    const query: GoogleCallbackQuery = {
      code: stringParam(req.query.code),
      state: stringParam(req.query.state),
      error: stringParam(req.query.error),
    };
    res.set("Cache-Control", "no-store");

    try {
      const { connection, created } = await completeGoogleAuthorization({
        tenantId: tenant.id,
        userId,
        query,
        log: req.log,
      });
      logAuditEventAsync(
        AUDIT_EVENTS.CONNECTION_CONNECTED,
        {
          tenantId: tenant.id,
          userId,
          success: true,
          metadata: {
            connectionId: connection.id,
            connectorId: connection.connectorId,
            externalEmail: connection.externalEmail,
            grantedScopes: connection.grantedScopes,
            reconnected: !created,
          },
        },
        extractAuditContext(req),
      );
      res.redirect(302, webAppRedirect({ connected: GMAIL_CONNECTOR_ID }));
    } catch (error) {
      if (!(error instanceof GoogleAuthorizationError)) {
        throw error;
      }
      req.log.warn({ code: error.code, reason: error.message }, "Google connection refused");
      logAuditEventAsync(
        AUDIT_EVENTS.CONNECTION_CONNECTED,
        {
          tenantId: tenant.id,
          userId,
          success: false,
          errorCode: error.code,
          metadata: { connectorId: GMAIL_CONNECTOR_ID },
        },
        extractAuditContext(req),
      );
      res.redirect(302, webAppRedirect({ error: error.code, connector: GMAIL_CONNECTOR_ID }));
    }
  }),
);

export { router as googleConnectionRoutes };
