// Creating a portal account: a new tenant, its first user, that user's ADMIN membership and the
// tenant's risk-tier permission grid defaults, in one transaction. Used by /v1/portal/signup (email and password) and by "Sign in with
// Google" for a Google account seen for the first time. Both check SIGNUP_ALLOWED_EMAILS first
// (portal/signupGate.ts); this checks it again so no caller can create an unlisted account.
//
// A unique violation (tenant name, email, Google account) aborts the whole transaction in
// Postgres, so it is not retried in here: it leaves as Prisma's P2002 and the caller decides
// (409 for signup, start over with a fresh name for Google sign-in).
import { randomUUID } from "crypto";
import { MembershipRole, Prisma, type PortalUser } from "@prisma/client";

import { seedGridDefaults } from "../policies/gridCells";
import { prisma } from "../prisma";
import { SignupNotAllowedError, isSignupAllowed } from "./signupGate";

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

export async function createPortalAccount(input: NewPortalAccount): Promise<CreatedPortalAccount> {
  if (!isSignupAllowed(input.email)) throw new SignupNotAllowedError();
  return prisma.$transaction((tx) => insertPortalAccount(tx, input));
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
