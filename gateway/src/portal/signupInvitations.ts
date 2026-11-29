// Sign-up invitations: how a password sign-up proves it owns its address when SIGNUP_ALLOWED_EMAILS
// is set (audit #8). Without one, anyone could type a listed address they do not own and get an
// account for it. The gateway sends no email, so the operator issues an invitation for one address
// with src/cli/signupInvite.ts and sends the link to that address themselves; whoever opens it has
// read that mailbox (or was handed the link by its owner). Sign in with Google needs none: Google's
// verified email is the proof (portal/googleSignIn.ts).
//
// - The link is <WEB_APP_URL>/dashboard#signup_invite=<secret>. The secret is in the fragment,
//   which browsers never send to a server, so it stays out of access logs and link previews. Only
//   sha256(secret) is stored.
// - An invitation signs up only the address it was issued for, once, before it expires, unless
//   the operator revoked it. Claiming it happens in the transaction that creates the account
//   (portal/accounts.ts), so two concurrent sign-ups get one account and a failed sign-up (a taken
//   workspace name) leaves it usable.
// - Only an address the allow-list accepts can be invited: the invitation proves ownership, the
//   list still decides who may sign up.
import { createHash, randomBytes } from "crypto";
import { Prisma, type SignupInvitation } from "@prisma/client";

import { getConfig } from "../config";
import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { SIGNUP_ALLOWED_EMAILS_VARIABLE, isEmailAllowedBy } from "../utils/signupAllowList";

export const DAY_MS = 24 * 60 * 60_000;
export const DEFAULT_SIGNUP_INVITATION_TTL_MS = 7 * DAY_MS;
export const MAX_SIGNUP_INVITATION_TTL_MS = 90 * DAY_MS;

export const INVITATION_REQUIRED = "invitation_required";
export const INVITATION_REQUIRED_MESSAGE =
  "This Gatepoint only accepts invited emails. Open the invitation link you were sent, or continue with Google using this address.";
export const INVITATION_INVALID = "invitation_invalid";
export const INVITATION_INVALID_MESSAGE =
  "This invitation link has expired, has already been used, or is for a different email address.";

const SECRET_PREFIX = "gpsi_";
const SECRET_PATTERN = /^gpsi_[A-Za-z0-9_-]{43}$/;
/** Longest value POST /v1/portal/signup accepts as `invitation` (a secret is 48 characters). */
export const INVITATION_FIELD_MAX_LENGTH = 128;

export const hashInvitationSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Password sign-up needs an invitation exactly when sign-up is limited to a list. */
export function signupNeedsInvitation(): boolean {
  return getConfig().signupAllowList !== null;
}

/** A password sign-up without an invitation, on a gateway that needs one. */
export class InvitationRequiredError extends HttpError {
  constructor() {
    super(403, INVITATION_REQUIRED, INVITATION_REQUIRED_MESSAGE);
    this.name = "InvitationRequiredError";
  }
}

/** One answer for unknown, malformed, used, expired, revoked and someone else's invitations. */
export class InvitationInvalidError extends HttpError {
  constructor() {
    super(403, INVITATION_INVALID, INVITATION_INVALID_MESSAGE);
    this.name = "InvitationInvalidError";
  }
}

/** Why the operator command cannot issue an invitation. */
export class SignupInvitationError extends Error {}

/** The link the operator sends: the secret is in the fragment, never in a request. */
export function signupInvitationLink(webAppUrl: string, secret: string): string {
  return `${webAppUrl.replace(/\/+$/, "")}/dashboard#signup_invite=${secret}`;
}

export interface CreatedSignupInvitation {
  invitation: SignupInvitation;
  /** Shown once, by the operator command. Not stored. */
  secret: string;
}

export async function createSignupInvitation(options: {
  email: string;
  label?: string | null;
  validForMs?: number;
}): Promise<CreatedSignupInvitation> {
  const config = getConfig();
  const email = normalizeEmail(options.email);
  if (config.demo.enabled) {
    throw new SignupInvitationError("Sign-up is closed in the hosted demo (DEMO_MODE=true); use `demo invite`.");
  }
  if (config.signupAllowList === null) {
    throw new SignupInvitationError(
      `${SIGNUP_ALLOWED_EMAILS_VARIABLE} is not set, so anyone can sign up and no invitation is needed.`,
    );
  }
  if (!isEmailAllowedBy(config.signupAllowList, email)) {
    throw new SignupInvitationError(
      `${email} is not on ${SIGNUP_ALLOWED_EMAILS_VARIABLE}. Add it (or its @domain) first: the invitation proves the person owns the address, the list decides who may sign up.`,
    );
  }
  const validForMs = options.validForMs ?? DEFAULT_SIGNUP_INVITATION_TTL_MS;
  if (!(validForMs > 0 && validForMs <= MAX_SIGNUP_INVITATION_TTL_MS)) {
    throw new SignupInvitationError("An invitation must be valid for more than 0 and at most 90 days.");
  }
  const secret = `${SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;
  const invitation = await prisma.signupInvitation.create({
    data: {
      secretHash: hashInvitationSecret(secret),
      email,
      label: options.label?.trim() || null,
      expiresAt: new Date(Date.now() + validForMs),
    },
  });
  return { invitation, secret };
}

function usableWhere(secret: string, email: string, now: Date): Prisma.SignupInvitationWhereInput {
  return {
    secretHash: hashInvitationSecret(secret),
    email: normalizeEmail(email),
    usedAt: null,
    revokedAt: null,
    expiresAt: { gt: now },
  };
}

/**
 * Whether `secret` is a usable invitation for `email` right now. Read-only: sign-up checks this
 * before anything else about the address, then claims it with claimSignupInvitation.
 */
export async function isUsableSignupInvitation(secret: string, email: string): Promise<boolean> {
  if (!SECRET_PATTERN.test(secret)) return false;
  return (await prisma.signupInvitation.count({ where: usableWhere(secret, email, new Date()) })) === 1;
}

/**
 * Marks the invitation used by `userId`, in the transaction that creates that user. Throws
 * InvitationInvalidError (rolling the transaction back) unless exactly this call used it.
 */
export async function claimSignupInvitation(
  tx: Prisma.TransactionClient,
  secret: string,
  email: string,
  userId: string,
): Promise<void> {
  if (!SECRET_PATTERN.test(secret)) throw new InvitationInvalidError();
  const now = new Date();
  const { count } = await tx.signupInvitation.updateMany({
    where: usableWhere(secret, email, now),
    data: { usedAt: now, userId },
  });
  if (count !== 1) throw new InvitationInvalidError();
}

export async function listSignupInvitations(): Promise<SignupInvitation[]> {
  return prisma.signupInvitation.findMany({ orderBy: { createdAt: "desc" } });
}

export type SignupInvitationState = "ready" | "used" | "expired" | "revoked";

export function signupInvitationState(invitation: SignupInvitation, now = new Date()): SignupInvitationState {
  if (invitation.usedAt) return "used";
  if (invitation.revokedAt) return "revoked";
  if (invitation.expiresAt <= now) return "expired";
  return "ready";
}

/** Voids an unused invitation. `changed` is false when it was already used or revoked. */
export async function revokeSignupInvitation(id: string): Promise<{ invitation: SignupInvitation; changed: boolean }> {
  const { count } = await prisma.signupInvitation.updateMany({
    where: { id, usedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  const invitation = await prisma.signupInvitation.findUnique({ where: { id } });
  if (!invitation) throw new SignupInvitationError(`No invitation ${id}.`);
  return { invitation, changed: count === 1 };
}
