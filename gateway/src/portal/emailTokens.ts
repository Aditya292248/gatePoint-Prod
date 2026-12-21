// Links emailed to a user: confirming the address of a new password account (with the password it
// was created with, then it signs in), and choosing a new password. Each is a random secret of which
// only sha256 is stored; it works once and expires. Using one ends the account's other open links,
// but asking for a new one does not, so someone asking on another person's behalf cannot cancel the
// link that person already has. An account gets at most MAX_LINKS_PER_HOUR of each kind, whichever
// IPs ask (app.ts also limits each IP).
//
// The routes that send them (portal.ts signup, portalEmail.ts) answer the same whether or not the
// address has an account, so the send functions below do their work after the response: neither
// the answer nor how long it takes says whether an email went out.
import { randomBytes } from "crypto";
import type { EmailTokenPurpose, PortalUser, Prisma } from "@prisma/client";

import { getConfig } from "../config";
import { sha256Hex } from "../lib/hash";
import { logger } from "../lib/logger";
import { prisma } from "../prisma";
import { sendEmail } from "../services/email";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const TTL_MS: Record<EmailTokenPurpose, number> = {
  VERIFY_EMAIL: 24 * HOUR_MS,
  RESET_PASSWORD: 30 * MINUTE_MS,
};
export const MAX_LINKS_PER_HOUR = 5;

const SECRET_PATTERN = /^gpet_[A-Za-z0-9_-]{43}$/;
/** Longest value the routes accept as a token (a token is 48 characters). */
export const EMAIL_TOKEN_FIELD_MAX_LENGTH = 128;

/** The web app's sign-in page. */
const SIGN_IN_PATH = "/dashboard";

type Recipient = Pick<PortalUser, "id" | "email">;

/** A new secret, or null when the account had MAX_LINKS_PER_HOUR of this kind in the last hour. */
async function issueEmailToken(
  userId: string,
  purpose: EmailTokenPurpose,
  returnTo: string | null,
  now = new Date(),
): Promise<string | null> {
  return prisma.$transaction(async (tx) => {
    // Concurrent requests for one account wait here, so they cannot all pass the count below.
    const lockKey = `email-token:${userId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
    const recent = await tx.emailToken.count({
      where: { userId, purpose, createdAt: { gt: new Date(now.getTime() - HOUR_MS) } },
    });
    if (recent >= MAX_LINKS_PER_HOUR) return null;
    // Dead and past the rate-limit window: nothing reads these rows any more.
    await tx.emailToken.deleteMany({ where: { userId, expiresAt: { lt: new Date(now.getTime() - HOUR_MS) } } });

    const secret = `gpet_${randomBytes(32).toString("base64url")}`;
    await tx.emailToken.create({
      data: {
        userId,
        purpose,
        tokenHash: sha256Hex(secret),
        returnTo,
        expiresAt: new Date(now.getTime() + TTL_MS[purpose]),
      },
    });
    return secret;
  });
}

/**
 * Uses up the token behind `secret` and ends the account's other open links, in the caller's
 * transaction, so nothing is spent unless the caller's change commits. Its row, or null when it is
 * unknown, of another kind, used or expired.
 */
export async function consumeEmailToken(
  tx: Prisma.TransactionClient,
  secret: string,
  purpose: EmailTokenPurpose,
  now = new Date(),
) {
  if (!SECRET_PATTERN.test(secret)) return null;
  const tokenHash = sha256Hex(secret);
  const { count } = await tx.emailToken.updateMany({
    where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (count === 0) return null;
  const row = await tx.emailToken.findUniqueOrThrow({ where: { tokenHash } });
  await tx.emailToken.updateMany({
    where: { userId: row.userId, usedAt: null, expiresAt: { gt: now } },
    data: { expiresAt: now },
  });
  return row;
}

const webAppLink = (path: string, secret?: string) =>
  `${getConfig().webAppUrl}${path}${secret === undefined ? "" : `#${new URLSearchParams({ token: secret }).toString()}`}`;

/** Issues a token and emails what `compose` writes around it, after the caller has answered. */
function sendLater(
  user: Recipient,
  purpose: EmailTokenPurpose,
  compose: (secret: string) => { subject: string; text: string },
  returnTo: string | null = null,
): void {
  void (async () => {
    const secret = await issueEmailToken(user.id, purpose, returnTo);
    if (secret === null) {
      logger.warn({ userId: user.id, purpose }, "Email not sent: this account asked for too many links");
      return;
    }
    await sendEmail({ to: user.email, ...compose(secret) });
  })().catch((err: unknown) => logger.error({ err, userId: user.id, purpose }, "Sending an email failed"));
}

/** Emails a link that, with the account's password, confirms the address and signs in, then goes to `returnTo`. */
export function sendVerificationEmail(user: Recipient, returnTo?: string): void {
  sendLater(
    user,
    "VERIFY_EMAIL",
    (secret) => ({
      subject: "Confirm your email address",
      text: [
        "Confirm your email address to finish creating your Gatepoint account. Open this link and enter the password you chose:",
        "",
        webAppLink("/verify-email", secret),
        "",
        "The link works once and expires in 24 hours. If you did not sign up for Gatepoint, ignore this email.",
      ].join("\n"),
    }),
    returnTo ?? null,
  );
}

const resetLinkLines = (secret: string) => [
  webAppLink("/reset-password", secret),
  "",
  "The link works once and expires in 30 minutes.",
];

/** Emails a link to choose a new password. */
export function sendPasswordResetEmail(user: Recipient): void {
  sendLater(user, "RESET_PASSWORD", (secret) => ({
    subject: "Reset your Gatepoint password",
    text: [
      `Someone asked to reset the password of the Gatepoint account for ${user.email}. To choose a new one, open:`,
      "",
      ...resetLinkLines(secret),
      "If you did not ask for this, ignore this email: your password stays the same.",
    ].join("\n"),
  }));
}

/**
 * For a sign-up with an address that has an account. The reset link also covers an account someone
 * else created with this address and never confirmed: choosing a password replaces theirs.
 */
export function sendAccountExistsEmail(user: Recipient): void {
  sendLater(user, "RESET_PASSWORD", (secret) => ({
    subject: "You already have a Gatepoint account",
    text: [
      `Someone tried to create a Gatepoint account with ${user.email}, which already has one.`,
      "",
      `Sign in: ${webAppLink(SIGN_IN_PATH)}`,
      "",
      "Forgot your password? Choose a new one:",
      ...resetLinkLines(secret),
      "If this was not you, ignore this email.",
    ].join("\n"),
  }));
}
