// Tenant.accessEndsAt: after it, nobody can use the workspace (a hosted demo that expired or was
// retired). Checked wherever a credential is resolved to a tenant: portal sessions and personal
// access tokens (middleware/portalAuth.ts), MCP grant tokens (mcp/auth.ts) and OAuth codes and
// tokens (oauth/provider.ts authorizationIsActive).
import type { Prisma } from "@prisma/client";

/** True when the workspace's access has ended. A null or missing end means it has not. */
export function workspaceAccessEnded(
  tenant: { accessEndsAt: Date | null } | null | undefined,
  now: number = Date.now(),
): boolean {
  return Boolean(tenant?.accessEndsAt && tenant.accessEndsAt.getTime() <= now);
}

/**
 * True when the tenant exists and its access has not ended. `db` has no default on purpose:
 * inside a transaction it must be the transaction's client (see authorizationIsActive).
 */
export async function workspaceIsOpen(tenantId: string, db: Prisma.TransactionClient): Promise<boolean> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { accessEndsAt: true } });
  return tenant !== null && !workspaceAccessEnded(tenant);
}
