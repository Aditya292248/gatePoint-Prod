// /v1/connections/<provider>/start and /callback for every provider on the generic OAuth 2.0 helper
// (connections/oauth2.ts, listed in connections/providers.ts): "Connect Gmail", "Connect Google
// Calendar", and the like, for a signed-in dashboard user.
//
// Both are browser navigations, not XHR: the web UI links (or assigns window.location) to /start,
// which answers 302 to the provider's consent screen; the provider sends the browser back to
// /callback, which answers 302 to WEB_APP_URL/connections?connected=<connector id>, or
// ?error=<code>&connector=<connector id> when nothing was stored.
//
// /start?connector=<id> asks for that connector's scopes only (the provider keeps the account's
// earlier grants); without it, for every connector the provider serves. ?return_to=<path> (e.g. the
// MCP consent screen's /connect/consent?request=<id>) sends the browser back there instead, with the
// same connected/error parameters added. The path must be a same-origin relative path (400
// invalid_return_to otherwise); it is stored with the state, and the callback only ever uses the
// stored value, never its own query.
//
// The gp_session cookie is SameSite=Lax, so it arrives on both top-level GETs. Without the
// provider's client (or without a vault key) both answer 503.
import express, { type NextFunction, type Request, type Response } from "express";

import { getConfig } from "../../config";
import { OAuth2AuthorizationError, type OAuth2CallbackQuery, type OAuth2Provider } from "../../connections/oauth2";
import { oauth2Providers } from "../../connections/providers";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";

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
  };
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

/** WEB_APP_URL plus the stored return path (or /connections), with `params` added to its query. */
function webAppRedirect(params: Record<string, string>, returnPath: string | null = null): string {
  const url = new URL(`${getConfig().webAppUrl}${returnPath ?? "/connections"}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.href;
}

/** ?return_to, once: a repeated or non-string value is refused like an unsafe path. */
function returnToParam(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new HttpError(400, "invalid_return_to", "return_to must be a relative path in the web app.");
  }
  return value;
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
      res.set("Cache-Control", "no-store");
      res.redirect(302, url);
    }),
  );

  router.get(
    `${base}/callback`,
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
      res.set("Cache-Control", "no-store");

      try {
        const { connection, created, returnPath, connectorId } = await provider.complete({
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
