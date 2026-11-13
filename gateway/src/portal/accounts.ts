// Creating a portal account: a new tenant, its first user and that user's ADMIN membership,
// in one transaction. Used by /v1/portal/signup (email and password) and by "Sign in with
// Google" for a Google account seen for the first time.
import { randomUUID } from "crypto";
import { MembershipRole, Prisma, type PortalUser } from "@prisma/client";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";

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
  return prisma.$transaction(async (tx) => {
    let tenantRecord: { id: string; name: string } | null = null;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        tenantRecord = await tx.tenant.create({
          data: {
            id: randomUUID(),
            name: input.tenantName,
          },
        });
        break;
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          if (attempt === 4) {
            throw new HttpError(
              500,
              "tenant_id_collision",
              "We couldn't allocate a unique tenant ID. Please try signing up again.",
            );
          }
          continue;
        }

        throw error;
      }
    }

    if (!tenantRecord) {
      throw new HttpError(500, "tenant_creation_failed", "Unable to create tenant at this time. Please try again.");
    }

    const userRecord = await tx.portalUser.create({
      data: {
        email: input.email,
        passwordHash: input.passwordHash,
        displayName: input.displayName,
        googleSub: input.googleSub ?? null,
      },
    });

    await tx.tenantMembership.create({
      data: {
        tenantId: tenantRecord.id,
        userId: userRecord.id,
        role: MembershipRole.ADMIN,
      },
    });

    return { tenant: tenantRecord, user: userRecord };
  });
}
