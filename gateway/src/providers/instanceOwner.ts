// The instance-owner workspace: the first one created on this server. Its ADMINs are the instance
// admins (middleware/requireInstanceAdmin.ts), who set provider credentials in the dashboard.
import type { Prisma } from "@prisma/client";

/** Serializes first-workspace checks across concurrent sign-ups (any constant works; this is "gpinst"). */
const INSTANCE_OWNER_LOCK = 0x6770696e7374;

/**
 * Makes the new tenant the instance owner if no tenant is one yet, in the caller's transaction. The
 * advisory lock makes a concurrent first sign-up wait for this transaction, then see its owner.
 * Hosted-demo workspaces (those with an access end) never call this.
 */
export async function claimInstanceOwnerIfFirst(tx: Prisma.TransactionClient, tenantId: string): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${INSTANCE_OWNER_LOCK}::bigint)`;
  const updated = await tx.$executeRaw`
    UPDATE "Tenant" SET "isInstanceOwner" = true
    WHERE "id" = ${tenantId} AND NOT EXISTS (SELECT 1 FROM "Tenant" WHERE "isInstanceOwner")`;
  return updated > 0;
}
