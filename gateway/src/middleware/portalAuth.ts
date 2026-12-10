// Portal (dashboard) authentication: root admin token, portal session (header or
// gp_session cookie) or personal access token. requireTenantRole.ts turns the resulting
// req.portalAuth into the tenant and role a route acts with.
//
// A session or PAT acts with the membership it was issued under, read with it on every request:
// removing the member refuses their existing credentials (401 not_a_member), and changing their
// role changes what those credentials can do. A user removed and added back has a new membership,
// so their old credentials stay refused. The role stored on the session or PAT row is only the
// role at issue time.
import { NextFunction, Request, Response as ExpressResponse } from "express";
import { MembershipRole } from "@prisma/client";

import { getConfig } from "../config";
import { csrfProtection, type AuthTransport } from "./csrf";
import { SESSION_COOKIE, readCookie } from "../utils/sessionCookie";
import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { validateRootAdminToken } from "../utils/security";
import { findActivePortalSession, touchPortalSession } from "../utils/session";
import { findActivePersonalAccessToken, touchPersonalAccessToken } from "../utils/personalAccessToken";
import { workspaceAccessEnded } from "../utils/workspaceAccess";
import { NOT_A_MEMBER_CODE, NOT_A_MEMBER_MESSAGE } from "../utils/membership";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS, SYSTEM_AUDIT_TENANT } from "../services/auditLog";
import { resolveRootScope, ROOT_ADMIN_TOKEN_HEADER, ROOT_TENANT_HEADER } from "../utils/rootScope";
import { logger } from "../lib/logger";

type PortalAuthContext =
  // tenantId is null only on cross-tenant routes (see utils/rootScope.ts).
  | { kind: "root"; tenantId: string | null }
  | { kind: "session"; tenantId: string; userId: string; role: MembershipRole }
  | { kind: "pat"; tenantId: string; userId: string; role: MembershipRole; tokenId: string };

// `via` records whether the credential came from the gp_session cookie or the
// X-Root-Admin-Token header; only cookie-authenticated requests need a CSRF token.
type PortalAuth = PortalAuthContext & { via: AuthTransport };

type PortalRequest = Request & { portalAuth?: PortalAuth };

/**
 * The role a session or PAT acts with: the current role of the membership it was issued under.
 * 401 not_a_member when that membership is gone (the member was removed; adding them back makes a
 * new membership, which the credential does not belong to).
 */
function currentRole(credential: { membership: { role: MembershipRole } | null }): MembershipRole {
  if (!credential.membership) {
    throw new HttpError(401, NOT_A_MEMBER_CODE, NOT_A_MEMBER_MESSAGE);
  }
  return credential.membership.role;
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
  const headerToken = req.header(ROOT_ADMIN_TOKEN_HEADER);

  if (!headerToken) {
    const cookieToken = readCookie(req, SESSION_COOKIE);

    if (!cookieToken) {
      next(new HttpError(401, "unauthorized", "Missing X-Root-Admin-Token header or session cookie."));
      return;
    }

    void (async () => {
      const session = await findActivePortalSession(cookieToken);

      if (
        !session ||
        session.revokedAt ||
        session.expiresAt.getTime() <= Date.now() ||
        workspaceAccessEnded(session.tenant)
      ) {
        throw new HttpError(401, "unauthorized", "Invalid or expired admin session.");
      }

      const role = currentRole(session);

      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "cookie",
        tenantId: session.tenantId,
        userId: session.userId,
        role,
      };

      void touchPortalSession(session.id).catch((error) => {
        logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          "Failed to record portal session activity",
        );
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
          allowedIps: getConfig().rootAdminAllowedIps,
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
            tenantId: SYSTEM_AUDIT_TENANT,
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
          tenantId: tenantId ?? SYSTEM_AUDIT_TENANT,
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

    if (
      session &&
      !session.revokedAt &&
      session.expiresAt.getTime() > Date.now() &&
      !workspaceAccessEnded(session.tenant)
    ) {
      const role = currentRole(session);

      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "header",
        tenantId: session.tenantId,
        userId: session.userId,
        role,
      };

      void touchPortalSession(session.id).catch((error) => {
        logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          "Failed to record portal session activity",
        );
      });

      next();
      return;
    }

    const pat = await findActivePersonalAccessToken(adminToken);

    if (pat) {
      const role = currentRole(pat);

      (req as PortalRequest).portalAuth = {
        kind: "pat",
        via: "header",
        tenantId: pat.tenantId,
        userId: pat.userId,
        role,
        tokenId: pat.id,
      };

      void touchPersonalAccessToken(pat.id).catch((error) => {
        logger.error(
          { err: error instanceof Error ? error.message : String(error) },
          "Failed to record personal access token activity",
        );
      });

      next();
      return;
    }

    next(new HttpError(401, "unauthorized", "Invalid or expired admin session token."));
  })().catch(next);
}

export { type PortalRequest, authenticateRootAdmin };
