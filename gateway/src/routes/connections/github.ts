// /v1/connections/github/start and /callback: "Connect GitHub" through the GitHub App
// (connections/github.ts); see shared.ts for the flow. /start answers 302 to GitHub's authorize page
// (in CONNECTOR_MODE=fake, straight back to /callback). When the app is not installed yet, the
// callback answers 302 to the app's install page, and GitHub returns to /callback with
// setup_action=install once the user has picked the repositories.
//
// /start also sets gp_github_oauth, an HttpOnly cookie holding the state, scoped to the callback
// path: the callback refuses a state that did not come with it, so a connect link cannot be
// completed from another browser. Without GITHUB_APP_* (or, in real mode, without a vault key)
// both answer 503.
import express, { type NextFunction, type Request, type Response } from "express";

import { GITHUB_CALLBACK_PATH, getConfig } from "../../config";
import {
  GITHUB_CONNECTOR_ID,
  GITHUB_STATE_TTL_MS,
  GitHubAuthorizationError,
  completeGitHubAuthorization,
  requireGitHubConfig,
  startGitHubAuthorization,
  type GitHubCallbackQuery,
} from "../../connections/github";
import { asyncHandler } from "../../lib/asyncHandler";
import { tenantOf } from "../../middleware/requireTenantRole";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { buildPortalCookieOptions, isSecureCookieRequest, readCookie } from "../../utils/sessionCookie";
import { returnToParam, signedInUser, stringParam, userIdOf, vaultNotConfigured, webAppRedirect } from "./shared";

export const GITHUB_STATE_COOKIE = "gp_github_oauth";

const router = express.Router();

/**
 * 503 before anything else when a connection could not be completed: no GitHub App
 * (github_app_not_configured), or in real mode no vault key to store the tokens with.
 */
function requireGitHubApp(_req: Request, _res: Response, next: NextFunction): void {
  try {
    const github = requireGitHubConfig();
    if (github.mode === "real" && !getConfig().vault.configured) {
      throw vaultNotConfigured();
    }
    next();
  } catch (error) {
    next(error);
  }
}

function stateCookieOptions(req: Request) {
  return {
    ...buildPortalCookieOptions({
      httpOnly: true,
      secure: isSecureCookieRequest(req, getConfig().cookieSecure),
      expiresAt: new Date(Date.now() + GITHUB_STATE_TTL_MS),
    }),
    path: GITHUB_CALLBACK_PATH,
  };
}

router.get(
  "/v1/connections/github/start",
  requireGitHubApp,
  authenticateRootAdmin,
  signedInUser,
  asyncHandler(async (req, res) => {
    const { url, state } = await startGitHubAuthorization({
      tenantId: tenantOf(req).id,
      userId: userIdOf(req),
      returnPath: returnToParam(req.query.return_to),
    });
    res.set("Cache-Control", "no-store");
    res.cookie(GITHUB_STATE_COOKIE, state, stateCookieOptions(req));
    res.redirect(302, url);
  }),
);

router.get(
  GITHUB_CALLBACK_PATH,
  requireGitHubApp,
  authenticateRootAdmin,
  signedInUser,
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = userIdOf(req);
    const query: GitHubCallbackQuery = {
      code: stringParam(req.query.code),
      state: stringParam(req.query.state),
      error: stringParam(req.query.error),
      setupAction: stringParam(req.query.setup_action),
    };
    const boundState = readCookie(req, GITHUB_STATE_COOKIE);
    res.set("Cache-Control", "no-store");
    // One attempt per cookie, whatever the outcome (the install step sets a new one).
    const { maxAge: _maxAge, expires: _expires, ...clearOptions } = stateCookieOptions(req);
    res.clearCookie(GITHUB_STATE_COOKIE, clearOptions);

    if (!query.state && query.setupAction === "update") {
      // The user changed the app's repositories on GitHub, which sends them here without a state.
      // Nothing to store: the connection already reaches whatever the installation now covers.
      res.redirect(302, webAppRedirect({}));
      return;
    }

    try {
      const result = await completeGitHubAuthorization({
        tenantId: tenant.id,
        userId,
        query,
        boundState,
        log: req.log,
      });
      if (result.kind === "install") {
        res.cookie(GITHUB_STATE_COOKIE, result.state, stateCookieOptions(req));
        res.redirect(302, result.url);
        return;
      }
      const { connection, created, returnPath } = result;
      logAuditEventAsync(
        AUDIT_EVENTS.CONNECTION_CONNECTED,
        {
          tenantId: tenant.id,
          userId,
          success: true,
          metadata: {
            connectionId: connection.id,
            connectorId: connection.connectorId,
            externalAccount: connection.externalEmail,
            grantedScopes: connection.grantedScopes,
            reconnected: !created,
          },
        },
        extractAuditContext(req),
      );
      res.redirect(302, webAppRedirect({ connected: GITHUB_CONNECTOR_ID }, returnPath));
    } catch (error) {
      if (!(error instanceof GitHubAuthorizationError)) {
        throw error;
      }
      req.log.warn({ code: error.code, reason: error.message }, "GitHub connection refused");
      logAuditEventAsync(
        AUDIT_EVENTS.CONNECTION_CONNECTED,
        {
          tenantId: tenant.id,
          userId,
          success: false,
          errorCode: error.code,
          metadata: { connectorId: GITHUB_CONNECTOR_ID },
        },
        extractAuditContext(req),
      );
      res.redirect(302, webAppRedirect({ error: error.code, connector: GITHUB_CONNECTOR_ID }, error.returnPath));
    }
  }),
);

export { router as githubConnectionRoutes };
