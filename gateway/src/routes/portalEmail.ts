// The links portal/emailTokens.ts emails, and asking for them again:
// - POST /v1/portal/verify-email {token, password}: confirms the address and signs in (like
//   /v1/portal/login). The password the account was created with is asked for too: whoever opens the
//   link reads the mailbox, but only whoever signed up knows it. Without it, someone could sign up
//   with another person's address and a password of their own, and that person's click would hand
//   them a confirmed account; or send their own link to someone, whose click would sign them in to
//   the sender's workspace.
// - POST /v1/portal/verify-email/resend {email}: a new confirmation link, for an unconfirmed
//   password account.
// - POST /v1/portal/password-reset {email}: a link to choose a new password.
// - POST /v1/portal/password-reset/confirm {token, password}: sets it, confirms the address and ends
//   the account's sessions.
// The two that take an address answer 202 whatever it is; the email goes out after the answer.
import express from "express";
import bcrypt from "bcrypt";
import { z } from "zod";

import { getConfig } from "../config";
import { asyncHandler } from "../lib/asyncHandler";
import { HttpError } from "../lib/errors";
import {
  EMAIL_TOKEN_FIELD_MAX_LENGTH,
  consumeEmailToken,
  sendPasswordResetEmail,
  sendVerificationEmail,
} from "../portal/emailTokens";
import { prisma } from "../prisma";
import { normalizeAccountEmail } from "../utils/accountEmail";
import { BCRYPT_COST } from "../utils/security";
import { createPortalSession } from "../utils/session";
import { setPortalSessionCookies } from "../utils/sessionCookie";
import { passwordValidator, returnToValidator } from "./portal";

const tokenValidator = z.string().min(1).max(EMAIL_TOKEN_FIELD_MAX_LENGTH);
const emailValidator = z.string().email("A valid email address is required");

const verifySchema = z
  .object({ token: tokenValidator, password: passwordValidator })
  .strict("Unknown fields are not allowed");
const resendSchema = z
  .object({ email: emailValidator, return_to: returnToValidator })
  .strict("Unknown fields are not allowed");
const resetRequestSchema = z.object({ email: emailValidator }).strict("Unknown fields are not allowed");
const resetConfirmSchema = z
  .object({ token: tokenValidator, password: passwordValidator })
  .strict("Unknown fields are not allowed");

/** One answer for unknown, malformed, used and expired links. */
const linkInvalid = () =>
  new HttpError(400, "email_link_invalid", "This link has expired or was already used. Ask for a new one.");

const router = express.Router();

router.post(
  "/v1/portal/verify-email",
  asyncHandler(async (req, res) => {
    const { token, password } = verifySchema.parse(req.body ?? {});
    const now = new Date();
    // A wrong password throws inside the transaction, so the link stays usable.
    const { used, user } = await prisma.$transaction(async (tx) => {
      const row = await consumeEmailToken(tx, token, "VERIFY_EMAIL", now);
      if (!row) throw linkInvalid();
      const account = await tx.portalUser.findUniqueOrThrow({ where: { id: row.userId } });
      if (account.passwordHash === null || !(await bcrypt.compare(password, account.passwordHash))) {
        throw new HttpError(401, "invalid_credentials", "This is not the password this account was created with.");
      }
      if (account.emailVerifiedAt === null) {
        await tx.portalUser.update({ where: { id: account.id }, data: { emailVerifiedAt: now } });
      }
      return { used: row, user: account };
    });

    const membership = await prisma.tenantMembership.findFirst({
      where: { userId: user.id },
      include: { tenant: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    });
    if (!membership) {
      throw new HttpError(403, "no_membership", "You do not have access to any tenants.");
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
      email: user.email,
      role: membership.role,
      expires_at: session.expiresAt.toISOString(),
      ...(used.returnTo ? { return_to: used.returnTo } : {}),
    });
  }),
);

router.post(
  "/v1/portal/verify-email/resend",
  asyncHandler(async (req, res) => {
    const payload = resendSchema.parse(req.body ?? {});
    const email = normalizeAccountEmail(payload.email);
    const user = await prisma.portalUser.findUnique({ where: { email } });
    if (user && user.emailVerifiedAt === null && user.passwordHash !== null) {
      sendVerificationEmail(user, payload.return_to);
    }
    res.status(202).json({ status: "verification_sent", email });
  }),
);

router.post(
  "/v1/portal/password-reset",
  asyncHandler(async (req, res) => {
    const email = normalizeAccountEmail(resetRequestSchema.parse(req.body ?? {}).email);
    const user = await prisma.portalUser.findUnique({ where: { email } });
    if (user) sendPasswordResetEmail(user);
    res.status(202).json({ status: "reset_sent", email });
  }),
);

router.post(
  "/v1/portal/password-reset/confirm",
  asyncHandler(async (req, res) => {
    const payload = resetConfirmSchema.parse(req.body ?? {});
    const passwordHash = await bcrypt.hash(payload.password, BCRYPT_COST);
    const now = new Date();
    const reset = await prisma.$transaction(async (tx) => {
      const row = await consumeEmailToken(tx, payload.token, "RESET_PASSWORD", now);
      if (!row) return false;
      const user = await tx.portalUser.findUniqueOrThrow({ where: { id: row.userId } });
      await tx.portalUser.update({
        where: { id: user.id },
        data: { passwordHash, emailVerifiedAt: user.emailVerifiedAt ?? now },
      });
      // Signs out everyone, including whoever knew the old password.
      await tx.portalSession.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } });
      return true;
    });
    if (!reset) throw linkInvalid();
    res.status(204).send();
  }),
);

export { router as portalEmailRoutes };
