// Workspace invitations: an ADMIN invites one address to join their workspace with a role.
//
// - Creating (or resending) an invitation emails its link to the address (routes/dashboard/members.ts)
//   and also returns it once, for the admin to send themselves when the email cannot go out. The link
//   is <WEB_APP_URL>/join#workspace_invite=<secret>&email=<address>: both are in the fragment, which
//   browsers never send to a server. Only sha256(secret) is stored.
// - An invitation is single use, expires, and can be revoked. Resending issues a new secret and a new
//   expiry, so the old link stops working.
// - Accepting joins the inviting workspace (a membership with the invited role) instead of creating a
//   new one: either as a new account, through /v1/portal/signup (which still checks the sign-up
//   allow-list, and on a gateway with one still needs proof the person owns the address), or as an
//   existing account signed in with the invited address (/v1/portal/invites/accept).
// - Claiming happens in the transaction that adds the membership, guarded on "still open", so two
//   concurrent accepts add one member and a failed one leaves the invitation usable.
import { randomBytes } from "crypto";
import { MembershipRole, Prisma, type WorkspaceInvite } from "@prisma/client";

import { HttpError } from "../lib/errors";
import { sha256Hex } from "../lib/hash";
import type { Email } from "../services/email";
import { normalizeAccountEmail } from "../utils/accountEmail";
import { DAY_MS } from "./signupInvitations";

type Db = Prisma.TransactionClient;

export const DEFAULT_WORKSPACE_INVITE_TTL_DAYS = 7;
export const MAX_WORKSPACE_INVITE_TTL_DAYS = 30;

const SECRET_PREFIX = "gpwi_";
const SECRET_PATTERN = /^gpwi_[A-Za-z0-9_-]{43}$/;
/** Longest value the routes accept as an invitation secret (a secret is 48 characters). */
export const WORKSPACE_INVITE_FIELD_MAX_LENGTH = 128;

export const WORKSPACE_INVITE_INVALID = "workspace_invite_invalid";
const WORKSPACE_INVITE_INVALID_MESSAGE =
  "This invitation link has expired, has already been used or revoked, or is for a different email address.";

/** One answer for unknown, malformed, used, expired, revoked and someone else's invitations. */
export class WorkspaceInviteInvalidError extends HttpError {
  constructor() {
    super(403, WORKSPACE_INVITE_INVALID, WORKSPACE_INVITE_INVALID_MESSAGE);
    this.name = "WorkspaceInviteInvalidError";
  }
}

const newSecret = () => `${SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;

/** The link the admin sends: the secret and address are in the fragment, never in a request. */
export function workspaceInviteLink(webAppUrl: string, secret: string, email: string): string {
  const fragment = new URLSearchParams({ workspace_invite: secret, email });
  return `${webAppUrl.replace(/\/+$/, "")}/join#${fragment.toString()}`;
}

const ROLE_NAMES: Record<MembershipRole, string> = { VIEWER: "a viewer", REVIEWER: "a reviewer", ADMIN: "an admin" };

/** The invitation email. The names are the workspace's and the inviter's own, kept to one short line. */
export function workspaceInviteEmail(input: {
  invite: Pick<WorkspaceInvite, "email" | "role" | "expiresAt">;
  link: string;
  tenantName: string;
  inviterName: string;
}): Email {
  const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 60);
  const tenant = oneLine(input.tenantName);
  const inviter = oneLine(input.inviterName);
  return {
    to: input.invite.email,
    subject: `${inviter} invited you to ${tenant} on Gatepoint`,
    text: [
      `${inviter} invited you to join the ${tenant} workspace on Gatepoint as ${ROLE_NAMES[input.invite.role]}.`,
      "",
      "Accept the invitation:",
      input.link,
      "",
      `The link works once, only for ${input.invite.email}, and expires on ${input.invite.expiresAt.toISOString().slice(0, 10)} (UTC).`,
      "If you were not expecting this, ignore this email.",
    ].join("\n"),
  };
}

export function inviteStatus(invite: Pick<WorkspaceInvite, "acceptedAt" | "revokedAt" | "expiresAt">, now: Date) {
  if (invite.acceptedAt) return "accepted" as const;
  if (invite.revokedAt) return "revoked" as const;
  return invite.expiresAt > now ? ("pending" as const) : ("expired" as const);
}

/** Open: neither accepted nor revoked (it may have expired). One per workspace and address. */
const openWhere = (tenantId: string, email: string): Prisma.WorkspaceInviteWhereInput => ({
  tenantId,
  email,
  acceptedAt: null,
  revokedAt: null,
});

export interface IssuedWorkspaceInvite {
  invite: WorkspaceInvite;
  /** Returned once, to the admin. Not stored. */
  secret: string;
}

/**
 * Creates an invitation for `email`, in the caller's transaction. 409 already_member when that
 * address is already in the workspace, 409 invite_exists when an unexpired one is open (resend it
 * instead). An expired open one is revoked first, so the address can be invited again.
 */
export async function createWorkspaceInvite(
  db: Db,
  input: { tenantId: string; email: string; role: MembershipRole; invitedByUserId: string; ttlDays: number },
  now = new Date(),
): Promise<IssuedWorkspaceInvite> {
  const email = normalizeAccountEmail(input.email);
  const member = await db.tenantMembership.findFirst({
    where: { tenantId: input.tenantId, user: { email } },
    select: { id: true },
  });
  if (member) {
    throw new HttpError(409, "already_member", "Someone with this email is already a member of this workspace.");
  }
  await db.workspaceInvite.updateMany({
    where: { ...openWhere(input.tenantId, email), expiresAt: { lte: now } },
    data: { revokedAt: now },
  });
  const open = await db.workspaceInvite.findFirst({ where: openWhere(input.tenantId, email), select: { id: true } });
  if (open) {
    throw new HttpError(409, "invite_exists", "This address already has an open invitation. Resend it instead.", {
      invite_id: open.id,
    });
  }

  const secret = newSecret();
  const invite = await db.workspaceInvite
    .create({
      data: {
        tenantId: input.tenantId,
        email,
        role: input.role,
        tokenHash: sha256Hex(secret),
        invitedByUserId: input.invitedByUserId,
        sentAt: now,
        expiresAt: new Date(now.getTime() + input.ttlDays * DAY_MS),
      },
    })
    .catch((error: unknown) => {
      // The partial unique index: a concurrent invite for the same address won.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "invite_exists", "This address already has an open invitation. Resend it instead.");
      }
      throw error;
    });
  return { invite, secret };
}

/** Issues a new secret and expiry for an open invitation (the old link stops working). */
export async function resendWorkspaceInvite(
  db: Db,
  tenantId: string,
  inviteId: string,
  ttlDays: number,
  now = new Date(),
): Promise<IssuedWorkspaceInvite> {
  const secret = newSecret();
  const { count } = await db.workspaceInvite.updateMany({
    where: { id: inviteId, tenantId, acceptedAt: null, revokedAt: null },
    data: {
      tokenHash: sha256Hex(secret),
      sentAt: now,
      expiresAt: new Date(now.getTime() + ttlDays * DAY_MS),
    },
  });
  if (count === 0) throw await notOpen(db, tenantId, inviteId);
  return { invite: await db.workspaceInvite.findUniqueOrThrow({ where: { id: inviteId } }), secret };
}

/** Revokes an open invitation; its link stops working. */
export async function revokeWorkspaceInvite(
  db: Db,
  tenantId: string,
  inviteId: string,
  now = new Date(),
): Promise<WorkspaceInvite> {
  const { count } = await db.workspaceInvite.updateMany({
    where: { id: inviteId, tenantId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: now },
  });
  if (count === 0) throw await notOpen(db, tenantId, inviteId);
  return db.workspaceInvite.findUniqueOrThrow({ where: { id: inviteId } });
}

async function notOpen(db: Db, tenantId: string, inviteId: string): Promise<HttpError> {
  const invite = await db.workspaceInvite.findFirst({ where: { id: inviteId, tenantId }, select: { id: true } });
  return invite
    ? new HttpError(409, "invite_not_open", "This invitation was already accepted or revoked.")
    : new HttpError(404, "invite_not_found", "Invitation not found for this workspace.");
}

/** The open, unexpired invitation behind a secret, with its workspace's name; null for anything else. */
export async function findUsableWorkspaceInvite(db: Pick<Db, "workspaceInvite">, secret: string, now = new Date()) {
  if (!SECRET_PATTERN.test(secret)) return null;
  return db.workspaceInvite.findFirst({
    where: { tokenHash: sha256Hex(secret), acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
    include: { tenant: { select: { id: true, name: true } } },
  });
}

/**
 * Claims the invitation for `userId` and adds their membership with its role, in the caller's
 * transaction. 403 workspace_invite_invalid unless it is open, unexpired and for `email`; 409
 * already_member when the user is in the workspace already (the invitation stays open).
 */
export async function claimWorkspaceInvite(
  db: Db,
  secret: string,
  email: string,
  userId: string,
  now = new Date(),
): Promise<{ invite: WorkspaceInvite; membershipId: string; tenant: { id: string; name: string } }> {
  if (!SECRET_PATTERN.test(secret)) throw new WorkspaceInviteInvalidError();
  const where = {
    tokenHash: sha256Hex(secret),
    email: normalizeAccountEmail(email),
    acceptedAt: null,
    revokedAt: null,
    expiresAt: { gt: now },
  };
  const invite = await db.workspaceInvite.findFirst({
    where,
    include: { tenant: { select: { id: true, name: true } } },
  });
  if (!invite) throw new WorkspaceInviteInvalidError();

  const existing = await db.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId: invite.tenantId, userId } },
    select: { id: true },
  });
  if (existing) {
    throw new HttpError(409, "already_member", "You are already a member of this workspace.");
  }
  // Guarded on "still open": of two concurrent claims, one updates the row and the other gets 0.
  const { count } = await db.workspaceInvite.updateMany({
    where: { id: invite.id, ...where },
    data: { acceptedAt: now, acceptedByUserId: userId },
  });
  if (count === 0) throw new WorkspaceInviteInvalidError();

  const membership = await db.tenantMembership.create({
    data: { tenantId: invite.tenantId, userId, role: invite.role },
    select: { id: true },
  });
  const { tenant, ...row } = invite;
  return { invite: { ...row, acceptedAt: now, acceptedByUserId: userId }, membershipId: membership.id, tenant };
}
