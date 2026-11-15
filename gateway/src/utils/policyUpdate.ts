import { Prisma, type Policy } from "@prisma/client";
import { policyDocumentSchema } from "@gatepoint/policy";

import { appendDecision, hashJson } from "../audit/chain";
import { HttpError } from "../lib/errors";

// The row a dashboard update replaces is the latest enabled version of the same policy
// identifier. Keying on the agent instead would disable a sibling policy of that agent.
export function latestEnabledPolicyQuery(tenantId: string, policyIdentifier: string) {
  return {
    where: { tenantId, policyIdentifier, isEnabled: true },
    orderBy: { version: "desc" },
  } satisfies Prisma.PolicyFindFirstArgs;
}

export interface SavedPolicyVersion {
  /** The version that was enabled before, now disabled; null when this is the first one. */
  previous: Policy | null;
  created: Policy;
}

/**
 * Writes `document` as the new enabled version of its policy_id, inside the caller's transaction:
 * disables the latest enabled version and creates the next one. `document` is stored as given
 * (after validation). Without `createIfMissing`, a policy_id with no enabled version is a 404.
 * Two concurrent saves collide on the unique indexes (P2002); see isConcurrentPolicyWrite.
 *
 * With `recordAs`, the change is also appended to the decision log (rule.changed) in the same
 * transaction, so open it with CHAIN_TX_OPTIONS. `recordAs: null` is only for defaults the gateway
 * seeds itself, which no user changed.
 */
export async function savePolicyVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  document: unknown,
  options: { createIfMissing: boolean; recordAs: { userId: string | null } | null },
): Promise<SavedPolicyVersion> {
  const policy = policyDocumentSchema.parse(document);
  const previous = await tx.policy.findFirst(latestEnabledPolicyQuery(tenantId, policy.policy_id));

  if (!previous && !options.createIfMissing) {
    throw new HttpError(404, "not_found", "Policy not found for this tenant. Use create endpoint for new policies.");
  }

  let version: number;
  if (previous) {
    await tx.policy.update({ where: { id: previous.id }, data: { isEnabled: false } });
    version = previous.version + 1;
  } else {
    // Disabled versions keep their numbers, so continue after the highest one.
    const latest = await tx.policy.findFirst({
      where: { tenantId, policyIdentifier: policy.policy_id },
      orderBy: { version: "desc" },
      select: { version: true },
    });
    version = (latest?.version ?? 0) + 1;
  }

  const created = await tx.policy.create({
    data: {
      policyIdentifier: policy.policy_id,
      version,
      tenantId,
      agentId: policy.scope.agent_id === "*" ? null : policy.scope.agent_id,
      toolId: policy.scope.tool_id === "*" ? null : policy.scope.tool_id,
      name: policy.name,
      description: policy.description,
      schemaVersion: policy.schema_version,
      policyJson: document as Prisma.InputJsonValue,
      isEnabled: true,
    },
  });

  if (options.recordAs) {
    await appendDecision(tx, {
      tenantId,
      kind: "rule.changed",
      payload: {
        change: previous ? "updated" : "created",
        policyIdentifier: created.policyIdentifier,
        policyRowId: created.id,
        previousPolicyRowId: previous?.id ?? null,
        oldVersion: previous?.version ?? null,
        newVersion: created.version,
        enabled: created.isEnabled,
        agentId: created.agentId,
        toolId: created.toolId,
        documentHash: hashJson(document),
        changedByUserId: options.recordAs.userId,
      },
    });
  }

  return { previous, created };
}

/** A concurrent save already wrote the next version (or the enabled row). */
export function isConcurrentPolicyWrite(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
