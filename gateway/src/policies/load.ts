// Loads the enabled policies that apply to one tenant/agent/tool from the database.
// Parsing, validation and evaluation live in @gatepoint/policy; this file only queries Prisma.
import { toLoadedPolicies, type LoadedPolicy } from "@gatepoint/policy";

import { prisma } from "../prisma";

// `userId` is the person the agent acts for: their person row and self settings load too. Without
// it only policies for every person load (the engine ignores person-scoped ones then anyway).
const personFilter = (userId: string | undefined) =>
  userId === undefined ? { userId: null } : { OR: [{ userId: null }, { userId }] };

export async function loadActivePolicies(
  tenantId: string,
  agentId: string,
  toolId: string,
  userId?: string,
): Promise<LoadedPolicy[]> {
  const rows = await prisma.policy.findMany({
    where: {
      tenantId,
      isEnabled: true,
      AND: [{ OR: [{ agentId: null }, { agentId }] }, { OR: [{ toolId: null }, { toolId }] }, personFilter(userId)],
    },
    orderBy: [{ createdAt: "desc" }],
  });

  return toLoadedPolicies(rows);
}

/** Every enabled policy for one agent (agent-specific or tenant-wide) and its person, across all tools. */
export async function loadAgentPolicies(tenantId: string, agentId: string, userId?: string): Promise<LoadedPolicy[]> {
  const rows = await prisma.policy.findMany({
    where: { tenantId, isEnabled: true, AND: [{ OR: [{ agentId: null }, { agentId }] }, personFilter(userId)] },
    orderBy: [{ createdAt: "desc" }],
  });
  return toLoadedPolicies(rows);
}
