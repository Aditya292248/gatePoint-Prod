import { Prisma } from "@prisma/client";

// The row a dashboard update replaces is the latest enabled version of the same policy
// identifier. Keying on the agent instead would disable a sibling policy of that agent.
export function latestEnabledPolicyQuery(tenantId: string, policyIdentifier: string) {
  return {
    where: { tenantId, policyIdentifier, isEnabled: true },
    orderBy: { version: "desc" },
  } satisfies Prisma.PolicyFindFirstArgs;
}
