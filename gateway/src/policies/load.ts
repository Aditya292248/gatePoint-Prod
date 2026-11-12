// Loads the enabled policies that apply to one tenant/agent/tool from the database.
// Parsing, validation and evaluation live in @gatepoint/policy; this file only queries Prisma.
import { toLoadedPolicies, type LoadedPolicy } from "@gatepoint/policy";

import { prisma } from "../prisma";

export async function loadActivePolicies(tenantId: string, agentId: string, toolId: string): Promise<LoadedPolicy[]> {
  // Load tenant-specific policies from database
  // Note: Internal Gateway routes are handled by isInternalGatewayRoute()
  // in utils/security.ts before policy evaluation, so no system policies needed
  const rows = await prisma.policy.findMany({
    where: {
      tenantId,
      isEnabled: true,
      AND: [{ OR: [{ agentId: null }, { agentId }] }, { OR: [{ toolId: null }, { toolId }] }],
    },
    orderBy: [{ createdAt: "desc" }],
  });

  return toLoadedPolicies(rows);
}

/** Every enabled policy for one agent (agent-specific or tenant-wide), across all tools. */
export async function loadAgentPolicies(tenantId: string, agentId: string): Promise<LoadedPolicy[]> {
  const rows = await prisma.policy.findMany({
    where: { tenantId, isEnabled: true, OR: [{ agentId: null }, { agentId }] },
    orderBy: [{ createdAt: "desc" }],
  });
  return toLoadedPolicies(rows);
}
