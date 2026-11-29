// Portal (dashboard) authentication: root admin token, portal session (header or
// gp_session cookie) or personal access token. requireTenantRole.ts turns the resulting
// req.portalAuth into the tenant and role a route acts with.
//
// A session or PAT acts with its user's current membership, read on every request: removing a
// member refuses their existing credentials, and changing their role changes what those
// credentials can do. The role stored on the session or PAT row is only the role at issue time.
// A credential issued before the current membership began (the user was removed, then added
// again) stays refused.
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
import { workspaceAccessEnded } from "../utils/workspaceAccess";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../services/auditLog";
import { resolveRootScope, ROOT_TENANT_HEADER } from "../utils/rootScope";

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
 * The role a session or PAT acts with: its user's current role in its tenant. Null when the user is
 * no longer a member, or the credential was issued before their current membership began.
 */
async function currentMembershipRole(credential: {
  tenantId: string;
  userId: string;
  createdAt: Date;
}): Promise<MembershipRole | null> {
  const membership = await prisma.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId: credential.tenantId, userId: credential.userId } },
    select: { role: true, createdAt: true },
  });
  if (!membership || credential.createdAt.getTime() < membership.createdAt.getTime()) {
    return null;
  }
  return membership.role;
}

const NOT_A_MEMBER = "You are no longer a member of this workspace.";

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

      if (
        !session ||
        session.revokedAt ||
        session.expiresAt.getTime() <= Date.now() ||
        workspaceAccessEnded(session.tenant)
      ) {
        throw new HttpError(401, "unauthorized", "Invalid or expired admin session.");
      }

      const role = await currentMembershipRole(session);

      if (!role) {
        throw new HttpError(401, "unauthorized", NOT_A_MEMBER);
      }

      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "cookie",
        tenantId: session.tenantId,
        userId: session.userId,
        role,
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

    if (
      session &&
      !session.revokedAt &&
      session.expiresAt.getTime() > Date.now() &&
      !workspaceAccessEnded(session.tenant)
    ) {
      const role = await currentMembershipRole(session);

      if (!role) {
        throw new HttpError(401, "unauthorized", NOT_A_MEMBER);
      }

      (req as PortalRequest).portalAuth = {
        kind: "session",
        via: "header",
        tenantId: session.tenantId,
        userId: session.userId,
        role,
      };

      void touchPortalSession(session.id).catch((error) => {
        console.error("Failed to record portal session activity", error);
      });

      next();
      return;
    }

    const pat = await findActivePersonalAccessToken(adminToken);

    if (pat) {
      const role = await currentMembershipRole(pat);

      if (!role) {
        throw new HttpError(401, "unauthorized", NOT_A_MEMBER);
      }

      (req as PortalRequest).portalAuth = {
        kind: "pat",
        via: "header",
        tenantId: pat.tenantId,
        userId: pat.userId,
        role,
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

export { type PortalRequest, authenticateRootAdmin };
