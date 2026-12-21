// /v1/portal/signup, /v1/portal/login, /v1/portal/logout (Google sign-in: portalGoogle.ts; the links
// emailed to confirm an address or reset a password: portalEmail.ts)
//
// On a gateway that sends email (RESEND_API_KEY), a password sign-up signs no one in: it answers 202
// and emails a link that confirms the address and signs in (portal/emailTokens.ts), and signing in
// with a password is refused until then. An address that already has an account gets the same 202
// and an email saying so, so the answer does not tell whether it has one. Without email, sign-up
// signs in at once, as before.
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
import { createInvitedPortalAccount, createPortalAccount, uniqueViolationOf } from "../portal/accounts";
import {
  WORKSPACE_INVITE_FIELD_MAX_LENGTH,
  WorkspaceInviteInvalidError,
  findUsableWorkspaceInvite,
} from "../portal/workspaceInvites";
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
import { emailConfigured } from "../services/email";
import { sendAccountExistsEmail, sendVerificationEmail } from "../portal/emailTokens";
import { normalizeAccountEmail } from "../utils/accountEmail";

// Where the web app goes after signing in (e.g. back to the MCP consent screen): only a
// same-origin relative path. The response echoes it normalized and the web app navigates there.
export const returnToValidator = z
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

export const passwordValidator = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password must be at most 128 characters");

const WITH_TENANT = { tenant: { select: { id: true, name: true } } } satisfies Prisma.TenantMembershipInclude;
type MembershipWithTenant = Prisma.TenantMembershipGetPayload<{ include: typeof WITH_TENANT }>;

const portalSignupSchema = z
  .object({
    // Required, unless the account joins a workspace through `workspace_invite`.
    tenant_name: tenantNameValidator.optional(),
    email: z.string().email("A valid email address is required"),
    password: passwordValidator,
    name: z
      .string()
      .min(1, "Name must be at least 1 character")
      .max(128, "Name must be at most 128 characters")
      .optional(),
    // A sign-up invitation's secret (portal/signupInvitations.ts): needed when SIGNUP_ALLOWED_EMAILS
    // is set, ignored otherwise.
    invitation: z.string().max(INVITATION_FIELD_MAX_LENGTH).optional(),
    // A workspace invitation's secret (portal/workspaceInvites.ts): the account joins that workspace
    // with the invited role instead of creating its own.
    workspace_invite: z.string().max(WORKSPACE_INVITE_FIELD_MAX_LENGTH).optional(),
    return_to: returnToValidator,
  })
  .strict("Unknown fields are not allowed")
  .superRefine((body, ctx) => {
    if (body.workspace_invite === undefined && body.tenant_name === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["tenant_name"], message: "Tenant name is required" });
    }
  });

const portalLoginSchema = z
  .object({
    tenant_id: tenantIdValidator.optional(),
    tenant_name: tenantNameValidator.optional(),
    email: z.string().email("A valid email address is required"),
    password: passwordValidator,
    return_to: returnToValidator,
  })
  .strict("Unknown fields are not allowed");

const userExists = () =>
  new HttpError(409, "user_exists", "An account with this email already exists. Please sign in instead.");
const tenantExists = () =>
  new HttpError(409, "tenant_exists", "A workspace with this name already exists. Choose another name.");

/** The answer to a sign-up on a gateway that sends email, whether or not the address had an account. */
const verificationSent = (email: string) => ({ status: "verification_sent", email });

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
    // operator sent to that address proves the person owns it. Checked before the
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

    // A workspace invitation only works for its own address; checked before the existing-user
    // lookup for the same reason as the sign-up invitation above.
    if (payload.workspace_invite !== undefined) {
      const invite = await findUsableWorkspaceInvite(prisma, payload.workspace_invite);
      if (!invite || invite.email !== email) throw new WorkspaceInviteInvalidError();
    }

    // Also before the existing-user lookup: whether a name is taken must not depend on the address.
    if (
      payload.tenant_name !== undefined &&
      payload.workspace_invite === undefined &&
      (await prisma.tenant.findUnique({ where: { name: payload.tenant_name }, select: { id: true } }))
    ) {
      throw tenantExists();
    }

    // Hashed before the lookup, so an existing address is not answered faster than a new one.
    const passwordHash = await bcrypt.hash(payload.password, BCRYPT_COST);
    const verifyByEmail = emailConfigured();
    const existingUser = await prisma.portalUser.findUnique({ where: { email } });
    if (existingUser) {
      if (!verifyByEmail) throw userExists();
      sendAccountExistsEmail(existingUser);
      res.status(202).json(verificationSent(email));
      return;
    }

    const ownership = invitation === undefined ? undefined : ({ kind: "invitation", secret: invitation } as const);
    const refusedClaim = async (error: unknown): Promise<never> => {
      // The invitation passed the check above but was used, revoked or expired before the claim.
      if (error instanceof InvitationInvalidError) {
        await auditRefusedSignup(email, "password", extractAuditContext(req), INVITATION_INVALID);
        throw error;
      }
      switch (uniqueViolationOf(error)) {
        case "tenant_name":
          throw tenantExists();
        case "email":
          throw userExists();
        default:
          throw error;
      }
    };

    if (payload.workspace_invite !== undefined) {
      const joined = await createInvitedPortalAccount(
        { email, passwordHash, displayName: payload.name ?? null },
        payload.workspace_invite,
        ownership,
      ).catch(refusedClaim);
      if (verifyByEmail) {
        sendVerificationEmail(joined.user, payload.return_to);
        res.status(202).json(verificationSent(email));
        return;
      }
      const session = await createPortalSession({
        tenantId: joined.tenant.id,
        userId: joined.user.id,
        role: joined.role,
      });
      setPortalSessionCookies(req, res, session, getConfig().cookieSecure);
      res.status(201).json({
        tenant_id: joined.tenant.id,
        tenant_name: joined.tenant.name,
        user_id: joined.user.id,
        email,
        role: joined.role,
        expires_at: session.expiresAt.toISOString(),
        ...(payload.return_to ? { return_to: payload.return_to } : {}),
      });
      return;
    }

    const { tenant, user } = await createPortalAccount(
      {
        // Set: the schema requires it without a workspace invitation.
        tenantName: payload.tenant_name!,
        email,
        passwordHash,
        displayName: payload.name ?? null,
      },
      ownership,
    ).catch(refusedClaim);
    if (verifyByEmail) {
      sendVerificationEmail(user, payload.return_to);
      res.status(202).json(verificationSent(email));
      return;
    }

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
    // Checked after the password, so it tells nothing to someone who does not know it. Without
    // email nobody could confirm, so it is not asked for.
    if (user.emailVerifiedAt === null && emailConfigured()) {
      throw new HttpError(
        403,
        "email_not_verified",
        "Confirm your email address first: open the link we emailed you, or send a new one.",
      );
    }

    const requestedTenantId = payload.tenant_id?.trim();
    const requestedTenantName = payload.tenant_name?.trim();
    let membership: MembershipWithTenant | null;
    // Signing in without naming a workspace picks the oldest membership and lists every one.
    let membershipsForUser: MembershipWithTenant[] | undefined;

    if (requestedTenantId) {
      membership = await prisma.tenantMembership.findUnique({
        where: { tenantId_userId: { tenantId: requestedTenantId, userId: user.id } },
        include: WITH_TENANT,
      });
    } else if (requestedTenantName) {
      membership = await prisma.tenantMembership.findFirst({
        where: { userId: user.id, tenant: { name: requestedTenantName } },
        include: WITH_TENANT,
      });
    } else {
      membershipsForUser = await prisma.tenantMembership.findMany({
        where: { userId: user.id },
        include: WITH_TENANT,
        orderBy: { createdAt: "asc" },
      });
      if (membershipsForUser.length === 0) {
        throw new HttpError(403, "no_membership", "You do not have access to any tenants.");
      }
      membership = membershipsForUser[0];
    }

    if (!membership) {
      throw new HttpError(403, "no_membership", "You do not have access to this tenant.");
    }
    if (requestedTenantId && requestedTenantName && membership.tenant.name !== requestedTenantName) {
      throw new HttpError(400, "bad_request", "tenant_id and tenant_name do not reference the same tenant.");
    }

    const session = await createPortalSession({
      tenantId: membership.tenantId,
      userId: user.id,
      role: membership.role,
    });

    setPortalSessionCookies(req, res, session, getConfig().cookieSecure);

    res.json({
      tenant_id: membership.tenantId,
      tenant_name: membership.tenant.name,
      user_id: user.id,
      email,
      expires_at: session.expiresAt.toISOString(),
      role: membership.role,
      available_tenants: membershipsForUser?.map((record) => ({
        tenant_id: record.tenantId,
        tenant_name: record.tenant.name,
        role: record.role,
      })),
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
