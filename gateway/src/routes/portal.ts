// /v1/portal/signup, /v1/portal/login, /v1/portal/logout (Google sign-in: portalGoogle.ts)
import express from "express";
import bcrypt from "bcrypt";
import { Prisma, MembershipRole } from "@prisma/client";
import { z } from "zod";

import { getConfig } from "../config";
import { assertCsrf } from "../middleware/csrf";
import { SESSION_COOKIE, clearPortalSessionCookies, readCookie, setPortalSessionCookies } from "../utils/sessionCookie";
import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { createPortalSession, findActivePortalSession, revokePortalSession } from "../utils/session";
import { asyncHandler } from "../lib/asyncHandler";
import { tenantIdValidator, tenantNameValidator } from "../lib/schemas";
import { safeReturnPath } from "../lib/returnPath";
import { ROOT_ADMIN_TOKEN_HEADER } from "../utils/rootScope";
import { BCRYPT_COST } from "../utils/security";
import { createPortalAccount, uniqueViolationOf } from "../portal/accounts";
import { SignupNotAllowedError, auditRefusedSignup, isSignupAllowed } from "../portal/signupGate";
import {
  INVITATION_FIELD_MAX_LENGTH,
  INVITATION_INVALID,
  INVITATION_REQUIRED,
  InvitationInvalidError,
  InvitationRequiredError,
  isUsableSignupInvitation,
  signupNeedsInvitation,
} from "../portal/signupInvitations";
import { extractAuditContext } from "../services/auditLog";
import { normalizeAccountEmail } from "../utils/accountEmail";

// Where the web app goes after signing in (e.g. back to the MCP consent screen): only a
// same-origin relative path. The response echoes it normalized and the web app navigates there.
const returnToValidator = z
  .string()
  .transform((value, ctx) => {
    const path = safeReturnPath(value);
    if (!path) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "return_to must be a relative path in the web app" });
      return z.NEVER;
    }
    return path;
  })
  .optional();

type MembershipWithTenant = Prisma.TenantMembershipGetPayload<{
  include: {
    tenant: {
      select: {
        id: true;
        name: true;
      };
    };
  };
}>;

const portalSignupSchema = z
  .object({
    tenant_name: z
      .string()
      .min(3, "Tenant name must be at least 3 characters")
      .max(128, "Tenant name must be at most 128 characters"),
    email: z.string().email("A valid email address is required"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    name: z
      .string()
      .min(1, "Name must be at least 1 character")
      .max(128, "Name must be at most 128 characters")
      .optional(),
    // A sign-up invitation's secret (portal/signupInvitations.ts): needed when SIGNUP_ALLOWED_EMAILS
    // is set, ignored otherwise.
    invitation: z.string().max(INVITATION_FIELD_MAX_LENGTH).optional(),
    return_to: returnToValidator,
  })
  .strict("Unknown fields are not allowed");

const portalLoginSchema = z
  .object({
    tenant_id: tenantIdValidator.optional(),
    tenant_name: tenantNameValidator.optional(),
    email: z.string().email("A valid email address is required"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    return_to: returnToValidator,
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

router.post(
  "/v1/portal/signup",
  asyncHandler(async (req, res) => {
    const payload = portalSignupSchema.parse(req.body ?? {});
    const email = normalizeAccountEmail(payload.email);

    // Before the existing-user check, so an unlisted address gets the same answer whether or
    // not an account with it exists (and listed people who already have one still learn so).
    if (!isSignupAllowed(email)) {
      await auditRefusedSignup(email, "password", extractAuditContext(req));
      throw new SignupNotAllowedError();
    }

    // On a gateway with an allow-list, typing a listed address is not enough: the invitation the
    // operator sent to that address proves the person owns it (audit #8). Checked before the
    // existing-user lookup too, so without a valid invitation nobody learns whether an account
    // exists. createPortalAccount claims it in the transaction that creates the account.
    const needsInvitation = signupNeedsInvitation();
    const invitation = needsInvitation ? payload.invitation : undefined;
    if (needsInvitation) {
      if (invitation === undefined) {
        await auditRefusedSignup(email, "password", extractAuditContext(req), INVITATION_REQUIRED);
        throw new InvitationRequiredError();
      }
      if (!(await isUsableSignupInvitation(invitation, email))) {
        await auditRefusedSignup(email, "password", extractAuditContext(req), INVITATION_INVALID);
        throw new InvitationInvalidError();
      }
    }

    const existingUser = await prisma.portalUser.findUnique({ where: { email } });
    if (existingUser) {
      throw new HttpError(409, "user_exists", "An account with this email already exists. Please sign in instead.");
    }

    const passwordHash = await bcrypt.hash(payload.password, BCRYPT_COST);

    const { tenant, user } = await createPortalAccount(
      {
        tenantName: payload.tenant_name,
        email,
        passwordHash,
        displayName: payload.name ?? null,
      },
      invitation === undefined ? undefined : { kind: "invitation", secret: invitation },
    ).catch(async (error: unknown) => {
      // The invitation passed the check above but was used, revoked or expired before the claim.
      if (error instanceof InvitationInvalidError) {
        await auditRefusedSignup(email, "password", extractAuditContext(req), INVITATION_INVALID);
        throw error;
      }
      switch (uniqueViolationOf(error)) {
        case "tenant_name":
          throw new HttpError(409, "tenant_exists", "A workspace with this name already exists. Choose another name.");
        case "email":
          throw new HttpError(409, "user_exists", "An account with this email already exists. Please sign in instead.");
        default:
          throw error;
      }
    });

    const session = await createPortalSession({
      tenantId: tenant.id,
      userId: user.id,
      role: MembershipRole.ADMIN,
    });

    setPortalSessionCookies(req, res, session, getConfig().cookieSecure);

    res.status(201).json({
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      user_id: user.id,
      email,
      expires_at: session.expiresAt.toISOString(),
      ...(payload.return_to ? { return_to: payload.return_to } : {}),
    });
  }),
);

router.post(
  "/v1/portal/login",
  asyncHandler(async (req, res) => {
    const payload = portalLoginSchema.parse(req.body ?? {});
    const email = normalizeAccountEmail(payload.email);
    const user = await prisma.portalUser.findUnique({ where: { email } });

    if (!user) {
      throw new HttpError(401, "invalid_credentials", "Invalid email or password.");
    }

    // Accounts created with "Sign in with Google" have no password.
    const passwordValid = user.passwordHash !== null && (await bcrypt.compare(payload.password, user.passwordHash));
    if (!passwordValid) {
      throw new HttpError(401, "invalid_credentials", "Invalid email or password.");
    }

    let membership: MembershipWithTenant | null = null;
    let membershipsForUser: MembershipWithTenant[] | null = null;

    const requestedTenantId = payload.tenant_id?.trim();
    const requestedTenantName = payload.tenant_name?.trim();

    if (requestedTenantId) {
      membership = await prisma.tenantMembership.findUnique({
        where: {
          tenantId_userId: {
            tenantId: requestedTenantId,
            userId: user.id,
          },
        },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      if (!membership) {
        throw new HttpError(403, "no_membership", "You do not have access to this tenant.");
      }

      if (requestedTenantName && membership.tenant?.name !== requestedTenantName) {
        throw new HttpError(400, "bad_request", "tenant_id and tenant_name do not reference the same tenant.");
      }
    } else if (requestedTenantName) {
      membership = await prisma.tenantMembership.findFirst({
        where: {
          userId: user.id,
          tenant: {
            name: requestedTenantName,
          },
        },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      if (!membership) {
        throw new HttpError(403, "no_membership", "You do not have access to this tenant.");
      }
    } else {
      membershipsForUser = await prisma.tenantMembership.findMany({
        where: { userId: user.id },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: { createdAt: "asc" },
      });

      if (!membershipsForUser || membershipsForUser.length === 0) {
        throw new HttpError(403, "no_membership", "You do not have access to any tenants.");
      }

      [membership] = membershipsForUser;
    }

    if (!membership) {
      throw new HttpError(500, "membership_not_found", "Unable to resolve tenant membership for this user.");
    }

    const session = await createPortalSession({
      tenantId: membership.tenantId,
      userId: user.id,
      role: membership.role,
    });

    const availableTenants =
      !payload.tenant_id && membershipsForUser
        ? membershipsForUser.map((record) => ({
            tenant_id: record.tenantId,
            tenant_name: record.tenant?.name ?? record.tenantId,
            role: record.role,
          }))
        : undefined;

    setPortalSessionCookies(req, res, session, getConfig().cookieSecure);

    res.json({
      tenant_id: membership.tenantId,
      tenant_name: membership.tenant?.name ?? membership.tenantId,
      user_id: user.id,
      email,
      expires_at: session.expiresAt.toISOString(),
      role: membership.role,
      available_tenants: availableTenants,
      ...(payload.return_to ? { return_to: payload.return_to } : {}),
    });
  }),
);

router.post(
  "/v1/portal/logout",
  asyncHandler(async (req, res) => {
    const headerToken = req.header(ROOT_ADMIN_TOKEN_HEADER);

    if (headerToken) {
      const session = await findActivePortalSession(headerToken);

      if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
        throw new HttpError(401, "unauthorized", "Invalid or expired admin session token.");
      }

      await revokePortalSession(session.id);
      res.status(204).send();
      return;
    }

    const cookieToken = readCookie(req, SESSION_COOKIE);

    if (!cookieToken) {
      throw new HttpError(401, "unauthorized", "Not signed in.");
    }

    // Logout changes state, so a cookie-authenticated logout needs the CSRF token too.
    assertCsrf(req, "cookie");

    const session = await findActivePortalSession(cookieToken);
    if (session && !session.revokedAt) {
      await revokePortalSession(session.id);
    }

    clearPortalSessionCookies(req, res, getConfig().cookieSecure);
    res.status(204).send();
  }),
);

export { router as portalRoutes };
