// /v1/connections/<provider>/start and /callback for every provider on the generic OAuth 2.0 helper
// (connections/oauth2.ts, listed in connections/providers.ts), for a signed-in dashboard user; see
// shared.ts for the flow. /start?connector=<id> asks for that connector's scopes only (the provider
// keeps the account's earlier grants); without it, for every connector the provider serves. Without
// the provider's client (or without a vault key) both answer 503.
import express, { type NextFunction, type Request, type Response } from "express";

import { getConfig } from "../../config";
import { OAuth2AuthorizationError, type OAuth2CallbackQuery, type OAuth2Provider } from "../../connections/oauth2";
import { oauth2Providers } from "../../connections/providers";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { tenantOf } from "../../middleware/requireTenantRole";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { connectCallbackPath } from "../../providers/callbackPaths";
import { readCookie } from "../../utils/sessionCookie";
import {
  clearStateCookieOptions,
  returnToParam,
  signedInUser,
  stateCookieOptions,
  stringParam,
  userIdOf,
  vaultNotConfigured,
  webAppRedirect,
} from "./shared";
import { sha256Hex } from "../../lib/hash";

/**
 * The cookie that holds one connect flow's state in the browser that started it: path-scoped per
 * provider and named per flow, so two flows of one provider (Gmail and Calendar in two tabs) do not
 * overwrite each other.
 */
export function connectStateCookie(state: string): string {
  return `gp_connect_oauth_${sha256Hex(state).slice(0, 16)}`;
}

/**
 * 503 before anything else when a connection could not be completed: no client
 * (<provider>_oauth_not_configured), or no vault key to store the token with (vault_not_configured,
 * which would otherwise fail only after the user consented).
 */
function requireOAuth(provider: OAuth2Provider) {
  return function requireOAuthClient(_req: Request, _res: Response, next: NextFunction): void {
    try {
      provider.requireClient();
      if (!getConfig().vault.configured) {
        throw vaultNotConfigured();
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

/** ?connector, once, as a connector id. Which connectors the provider serves is checked by start(). */
function connectorParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[a-z][a-z0-9_]{0,63}$/.test(value)) {
    throw new HttpError(400, "invalid_connector", "connector must be one connector id.");
  }
  return value;
}

function providerRoutes(provider: OAuth2Provider): express.Router {
  const router = express.Router();
  const base = `/v1/connections/${provider.id}`;
  const callbackPath = connectCallbackPath(provider.id);

  router.get(
    `${base}/start`,
    requireOAuth(provider),
    authenticateRootAdmin,
    signedInUser,
    asyncHandler(async (req, res) => {
      const url = await provider.start({
        tenantId: tenantOf(req).id,
        userId: userIdOf(req),
        returnPath: returnToParam(req.query.return_to),
        connectorId: connectorParam(req.query.connector),
      });
      const state = new URL(url).searchParams.get("state");
      if (!state) throw new Error(`${provider.definition.name}'s authorization URL has no state.`);
      res.set("Cache-Control", "no-store");
      res.cookie(connectStateCookie(state), state, stateCookieOptions(req, callbackPath));
      res.redirect(302, url);
    }),
  );

  router.get(
    callbackPath,
    requireOAuth(provider),
    authenticateRootAdmin,
    signedInUser,
    asyncHandler(async (req, res) => {
      const tenant = tenantOf(req);
      const userId = userIdOf(req);
      const query: OAuth2CallbackQuery = {
        code: stringParam(req.query.code),
        state: stringParam(req.query.state),
        error: stringParam(req.query.error),
      };
      const stateCookie = query.state === undefined ? undefined : connectStateCookie(query.state);
      const boundState = stateCookie === undefined ? undefined : readCookie(req, stateCookie);
      res.set("Cache-Control", "no-store");
      // One attempt per cookie, whatever the outcome.
      if (stateCookie !== undefined) res.clearCookie(stateCookie, clearStateCookieOptions(req, callbackPath));

      try {
        const { connection, created, returnPath, connectorId } = await provider.complete({
          tenantId: tenant.id,
          userId,
          query,
          boundState,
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
              connectorId,
              provider: provider.id,
              externalEmail: connection.externalEmail,
              grantedScopes: connection.grantedScopes,
              reconnected: !created,
            },
          },
          extractAuditContext(req),
        );
        res.redirect(302, webAppRedirect({ connected: connectorId }, returnPath));
      } catch (error) {
        if (!(error instanceof OAuth2AuthorizationError)) {
          throw error;
        }
        req.log.warn({ code: error.code, reason: error.message }, `${provider.definition.name} connection refused`);
        // A state that is not this session's names no connector; the Connections page shows a general error.
        const connectorId = error.connectorId ?? provider.id;
        logAuditEventAsync(
          AUDIT_EVENTS.CONNECTION_CONNECTED,
          {
            tenantId: tenant.id,
            userId,
            success: false,
            errorCode: error.code,
            metadata: { connectorId, provider: provider.id },
          },
          extractAuditContext(req),
        );
        res.redirect(302, webAppRedirect({ error: error.code, connector: connectorId }, error.returnPath));
      }
    }),
  );
  return router;
}

const router = express.Router();
for (const provider of oauth2Providers()) router.use(providerRoutes(provider));

export { router as oauth2ConnectionRoutes };
