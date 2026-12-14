// Creating a portal account: a new tenant, its first user, that user's ADMIN membership and the
// tenant's risk-tier permission grid defaults, in one transaction. Used by /v1/portal/signup (email and password) and by "Sign in with
// Google" for a Google account seen for the first time. Both check SIGNUP_ALLOWED_EMAILS first
// (portal/signupGate.ts); this checks it again so no caller can create an unlisted account. With
// the list set it also needs proof the person owns the address: a sign-up invitation,
// claimed in the same transaction (portal/signupInvitations.ts), or Google's word that the address
// is a Gmail address or managed by its domain's Google Workspace (googleVouchesForAddress).
//
// A unique violation (tenant name, email, Google account) aborts the whole transaction in
// Postgres, so it is not retried in here: it leaves as Prisma's P2002 and the caller decides
// (409 for signup, start over with a fresh name for Google sign-in).
import { randomUUID } from "crypto";
import { MembershipRole, Prisma, type PortalUser } from "@prisma/client";

import { seedGridDefaults } from "../policies/gridCells";
import { claimInstanceOwnerIfFirst } from "../providers/instanceOwner";
import { prisma } from "../prisma";
import { normalizeDomain, splitAccountEmail } from "../utils/accountEmail";
import { SignupNotAllowedError, isSignupAllowed } from "./signupGate";
import { InvitationRequiredError, claimSignupInvitation, signupNeedsInvitation } from "./signupInvitations";
import { claimWorkspaceInvite } from "./workspaceInvites";

export interface NewPortalAccount {
  tenantName: string;
  email: string;
  /** bcrypt hash, or null for an account that signs in with Google only. */
  passwordHash: string | null;
  displayName: string | null;
  googleSub?: string;
}

export interface CreatedPortalAccount {
  tenant: { id: string; name: string };
  user: PortalUser;
}

/**
 * How the person signing up showed they own the address. Needed when SIGNUP_ALLOWED_EMAILS is set;
 * with open sign-up it is not checked.
 */
export type EmailOwnership =
  /** A sign-up invitation's secret; used up when the account is created. */
  | { kind: "invitation"; secret: string }
  /**
   * A Google id_token for this address. Trusted callers only: portal/googleSignIn.ts passes it
   * after checking the token's signature, audience and nonce and that email_verified is true,
   * which nothing here can re-check. `hostedDomain` is the token's `hd` claim (null without one);
   * createPortalAccount still checks it covers the address (googleVouchesForAddress), and that
   * the account is Google-only.
   */
  | { kind: "google"; hostedDomain: string | null };

/** Domains whose mailboxes Google runs itself: there, a verified address is the account's own mailbox. */
const GOOGLE_MAIL_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

/**
 * Whether Google's email_verified=true still proves the person owns `email` today. Google checks
 * a non-Gmail address once, when someone makes a personal Google account with it, and keeps saying
 * "verified" after that mailbox is gone (an employee who left still has her personal Google account
 * on acme.com). So it counts only for a Gmail address, or for an account the address's own domain
 * manages in Google Workspace: the id_token's `hd` (hosted domain) claim equals the address's
 * domain. Anything else needs an invitation, exact allow-list entries included.
 */
export function googleVouchesForAddress(email: string, hostedDomain: string | null): boolean {
  const address = splitAccountEmail(email);
  if (address === null) return false;
  if (GOOGLE_MAIL_DOMAINS.has(address.domain)) return true;
  const hosted = hostedDomain === null ? null : normalizeDomain(hostedDomain.trim().toLowerCase());
  return hosted !== null && hosted === address.domain;
}

/**
 * The sign-up checks every new account passes, wherever it is created: the allow-list, and with a
 * list set proof of ownership. Returns the sign-up invitation to claim, if one was the proof.
 */
function signupInvitationToClaim(
  input: Pick<NewPortalAccount, "email" | "passwordHash" | "googleSub">,
  ownership?: EmailOwnership,
): string | null {
  if (!isSignupAllowed(input.email)) throw new SignupNotAllowedError();
  let invitation: string | null = null;
  if (signupNeedsInvitation()) {
    if (ownership?.kind === "invitation") {
      invitation = ownership.secret;
    } else if (!(
      ownership?.kind === "google" &&
      // Google's word covers a Google-only account, never one that also gets a password.
      input.googleSub &&
      input.passwordHash === null &&
      googleVouchesForAddress(input.email, ownership.hostedDomain)
    )) {
      throw new InvitationRequiredError();
    }
  }
  return invitation;
}

export async function createPortalAccount(
  input: NewPortalAccount,
  ownership?: EmailOwnership,
): Promise<CreatedPortalAccount> {
  const invitation = signupInvitationToClaim(input, ownership);
  return prisma.$transaction(async (tx) => {
    const created = await insertPortalAccount(tx, input);
    if (invitation !== null) await claimSignupInvitation(tx, invitation, input.email, created.user.id);
    return created;
  });
}

export interface JoinedPortalAccount {
  tenant: { id: string; name: string };
  user: PortalUser;
  role: MembershipRole;
}

/**
 * A new account made from a workspace invitation: the user and a membership in the inviting
 * workspace with the invited role, and no workspace of its own. The same sign-up checks as
 * createPortalAccount (allow-list, and with a list set proof of ownership: a workspace invitation
 * is the admin's say-so, not proof the person reads that mailbox). The invitation is claimed in
 * the transaction (portal/workspaceInvites.ts), so a failed sign-up leaves it usable.
 */
export async function createInvitedPortalAccount(
  input: Omit<NewPortalAccount, "tenantName">,
  workspaceInvite: string,
  ownership?: EmailOwnership,
): Promise<JoinedPortalAccount> {
  const invitation = signupInvitationToClaim(input, ownership);
  return prisma.$transaction(async (tx) => {
    const user = await tx.portalUser.create({
      data: {
        email: input.email,
        passwordHash: input.passwordHash,
        displayName: input.displayName,
        googleSub: input.googleSub ?? null,
      },
    });
    const joined = await claimWorkspaceInvite(tx, workspaceInvite, input.email, user.id);
    if (invitation !== null) await claimSignupInvitation(tx, invitation, input.email, user.id);
    return { tenant: joined.tenant, user, role: joined.invite.role };
  });
}

/** Workspace settings an account can be created with besides its name (the hosted demo's). */
export interface NewWorkspaceOptions {
  verifiedDomains?: string[];
  accessEndsAt?: Date | null;
}

/**
 * The rows of a new account, in the caller's transaction: the tenant, its first user, that user's
 * ADMIN membership and the risk-tier rule defaults. No sign-up check: callers decide who may get an
 * account (createPortalAccount checks SIGNUP_ALLOWED_EMAILS; a hosted-demo invitation is its own
 * permission, src/demo/invitations.ts).
 */
export async function insertPortalAccount(
  tx: Prisma.TransactionClient,
  input: NewPortalAccount,
  workspace: NewWorkspaceOptions = {},
): Promise<CreatedPortalAccount> {
  const tenant = await tx.tenant.create({
    data: {
      id: randomUUID(),
      name: input.tenantName,
      ...(workspace.verifiedDomains ? { verifiedDomains: workspace.verifiedDomains } : {}),
      ...(workspace.accessEndsAt !== undefined ? { accessEndsAt: workspace.accessEndsAt } : {}),
    },
    select: { id: true, name: true },
  });

  // The first workspace created with an ADMIN owns the instance; a hosted-demo one (with an access
  // end) never does, nor a root-created tenant (no users, routes/tenants.ts).
  if (!workspace.accessEndsAt) await claimInstanceOwnerIfFirst(tx, tenant.id);

  const user = await tx.portalUser.create({
    data: {
      email: input.email,
      passwordHash: input.passwordHash,
      displayName: input.displayName,
      googleSub: input.googleSub ?? null,
    },
  });

  await tx.tenantMembership.create({
    data: { tenantId: tenant.id, userId: user.id, role: MembershipRole.ADMIN },
  });
  await seedGridDefaults(tx, tenant.id);

  return { tenant, user };
}

/** Which unique field a P2002 from createPortalAccount was about, if it was one. */
export function uniqueViolationOf(error: unknown): "tenant_name" | "email" | "google_sub" | "other" | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return null;
  const target = error.meta?.target;
  const fields = Array.isArray(target) ? target.map(String) : typeof target === "string" ? [target] : [];
  if (fields.includes("name")) return "tenant_name";
  if (fields.includes("email")) return "email";
  if (fields.includes("googleSub")) return "google_sub";
  return "other";
}
