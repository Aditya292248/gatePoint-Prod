// Portal (dashboard) authentication: root admin token, portal session (header or
// gp_session cookie) or personal access token, plus the helpers handlers use to read
// the resulting req.portalAuth.
import { NextFunction, Request, Response as ExpressResponse } from "express";
import { MembershipRole } from "@prisma/client";

import { rootAdminAllowedIps } from "../env";
import { csrfProtection, type AuthTransport } from "./csrf";
import { SESSION_COOKIE, readCookie } from "../utils/sessionCookie";
import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { validateRootAdminToken } from "../utils/security";
import { findActivePortalSession, touchPortalSession } from "../utils/session";
import { findActivePersonalAccessToken, touchPersonalAccessToken } from "../utils/personalAccessToken";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../services/auditLog";
import { resolveRootScope, ROOT_TENANT_HEADER } from "../utils/rootScope";

type PortalAuthContext =
  // tenantId is null only on cross-tenant routes (see utils/rootScope.ts).
  | { kind: "root"; tenantId: string | null }
  | { kind: "session"; tenantId: string; userId: string; role: MembershipRole }
  | { kind: "pat"; tenantId: string; userId: string; role: MembershipRole; scopes: string[]; tokenId: string };

// `via` records whether the credential came from the gp_session cookie or the
// X-Root-Admin-Token header; only cookie-authenticated requests need a CSRF token.
type PortalAuth = PortalAuthContext & { via: AuthTransport };

type PortalRequest = Request & { portalAuth?: PortalAuth };

// Every portal caller, including the root token, acts on exactly one tenant.
const getTenantScope = (req: Request): string => {
  const auth = (req as PortalRequest).portalAuth;

  if (!auth) {
    throw new HttpError(401, "unauthorized", "Admin authentication is required.");
  }

  if (!auth.tenantId) {
    throw new HttpError(
      400,
      "tenant_required",
      "Root admin requests must name a tenant with the X-Gatepoint-Tenant header.",
    );
  }

  return auth.tenantId;
};

function ensurePortalScope(req: Request, scopes: readonly string[]): void {
  const auth = (req as PortalRequest).portalAuth;

  if (!auth) {
    throw new HttpError(401, "unauthorized", "Admin authentication is required.");
  }

  if (auth.kind === "root") {
    return;
  }

  if (auth.kind === "session") {
    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can perform this action.");
    }

    return;
  }

  if (auth.kind === "pat") {
    const missingScope = scopes.find((scope) => !auth.scopes.includes(scope));

    if (missingScope) {
      throw new HttpError(
        403,
        "insufficient_scope",
        `Personal access token is missing required scope: ${missingScope}.`,
      );
    }

    return;
  }

  throw new HttpError(403, "insufficient_role", "Insufficient permissions for this action.");
}

/**
 * Authenticates a portal request, then applies the CSRF check (cookie sessions only).
 * The X-Root-Admin-Token header (root token, portal session or PAT) takes precedence;
 * without it, the gp_session cookie set at login is used.
 */
function authenticateRootAdmin(req: Request, res: ExpressResponse, next: NextFunction): void {
  authenticatePortalCredential(req, res, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    csrfProtection(req, res, next);
  });
}

function authenticatePortalCredential(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const headerToken = req.header("x-root-admin-token");

  if (!headerToken) {
    const cookieToken = readCookie(req, SESSION_COOKIE);

    if (!cookieToken) {
      next(new HttpError(401, "unauthorized", "Missing X-Root-Admin-Token header or session cookie."));
      return;
    }

    void (async () => {
      const session = await findActivePortalSession(cookieToken);

      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw new HttpError(401, "unauthorized", "Invalid or expired admin session.");
      }

      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "cookie",
        tenantId: session.tenantId,
        userId: session.userId,
        role: session.role,
      };

      void touchPortalSession(session.id).catch((error) => {
        console.error("Failed to record portal session activity", error);
      });

      next();
    })().catch(next);
    return;
  }

  const adminToken = headerToken;

  if (validateRootAdminToken(adminToken)) {
    void (async () => {
      let tenantId: string | null;

      try {
        ({ tenantId } = await resolveRootScope({
          headerTenant: req.header(ROOT_TENANT_HEADER),
          ip: req.ip,
          allowedIps: rootAdminAllowedIps,
          method: req.method,
          path: req.path,
          tenantExists: async (id) => (await prisma.tenant.count({ where: { id } })) > 0,
        }));
      } catch (error) {
        // A valid root token that is refused (wrong IP, missing or unknown tenant) is the
        // strongest sign the token is being misused, so record it too.
        logAuditEventAsync(
          AUDIT_EVENTS.ROOT_TOKEN_DENIED,
          {
            tenantId: "system",
            userId: "root",
            success: false,
            errorCode: error instanceof HttpError ? error.code : "unexpected_error",
            metadata: { method: req.method, route: req.path },
          },
          extractAuditContext(req),
        );
        throw error;
      }

      (req as PortalRequest).portalAuth = { kind: "root", via: "header", tenantId };

      logAuditEventAsync(
        AUDIT_EVENTS.ROOT_TOKEN_USED,
        {
          tenantId: tenantId ?? "system",
          userId: "root",
          success: true,
          metadata: { method: req.method, route: req.path },
        },
        extractAuditContext(req),
      );

      next();
    })().catch(next);
    return;
  }

  void (async () => {
    const session = await findActivePortalSession(adminToken);

    if (session && !session.revokedAt && session.expiresAt.getTime() > Date.now()) {
      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "header",
        tenantId: session.tenantId,
        userId: session.userId,
        role: session.role,
      };

      void touchPortalSession(session.id).catch((error) => {
        console.error("Failed to record portal session activity", error);
      });

      next();
      return;
    }

    const pat = await findActivePersonalAccessToken(adminToken);

    if (pat) {
      (req as PortalRequest).portalAuth = {
        kind: "pat",
        via: "header",
        tenantId: pat.tenantId,
        userId: pat.userId,
        role: pat.role,
        scopes: pat.scopes,
        tokenId: pat.id,
      };

      void touchPersonalAccessToken(pat.id).catch((error) => {
        console.error("Failed to record personal access token activity", error);
      });

      next();
      return;
    }

    next(new HttpError(401, "unauthorized", "Invalid or expired admin session token."));
  })().catch(next);
}

export { type PortalRequest, getTenantScope, ensurePortalScope, authenticateRootAdmin };
