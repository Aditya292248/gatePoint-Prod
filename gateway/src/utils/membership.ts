// The membership a new credential is issued under. Sessions, personal access tokens and agent
// grants keep its id: removing the member ends them, and adding the user back creates a new
// membership the old credentials do not belong to (prisma/schema.prisma, middleware/portalAuth.ts).
import type { Prisma } from "@prisma/client";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";

export const NOT_A_MEMBER_CODE = "not_a_member";
export const NOT_A_MEMBER_MESSAGE = "You are no longer a member of this workspace.";

/** The id of the user's membership in the tenant. 401 not_a_member when there is none. */
export async function membershipIdFor(
  tenantId: string,
  userId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<string> {
  const membership = await db.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    select: { id: true },
  });
  if (!membership) {
    throw new HttpError(401, NOT_A_MEMBER_CODE, NOT_A_MEMBER_MESSAGE);
  }
  return membership.id;
}
