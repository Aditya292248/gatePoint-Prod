import { Prisma, type PermissionLayer, type Policy } from "@prisma/client";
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

/** Who made a policy change, and why when it is not an ordinary save, for the rule.changed entry. */
export interface RecordAs {
  userId: string | null;
  /** "custom_removed": an admin removed a hand-written policy (DELETE /v1/dashboard/policies/:policyId). */
  reason?: "custom_removed";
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
 * transaction, so open it with CHAIN_TX_OPTIONS (`recordAs.reason` is copied into the entry, e.g.
 * "custom_removed" when an admin removed a hand-written policy). `recordAs: null` is only for defaults the gateway
 * seeds itself, which no user changed.
 */
export async function savePolicyVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  document: unknown,
  options: {
    createIfMissing: boolean;
    recordAs: RecordAs | null;
    /** For a person row or a self setting: the person (Policy.userId) and the layer (Policy.layer). */
    person?: { userId: string; layer: PermissionLayer };
  },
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
      ...(options.person ? { userId: options.person.userId, layer: options.person.layer } : {}),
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
        ...(created.userId ? { userId: created.userId, layer: created.layer } : {}),
        documentHash: hashJson(document),
        changedByUserId: options.recordAs.userId,
        ...(options.recordAs.reason ? { reason: options.recordAs.reason } : {}),
      },
    });
  }

  return { previous, created };
}

/**
 * Disables the latest enabled version of `policyIdentifier`, inside the caller's transaction, and
 * appends rule.changed (change "disabled") like savePolicyVersion does. Returns the disabled row,
 * or null when no version was enabled (nothing changed, nothing logged). Open the transaction with
 * CHAIN_TX_OPTIONS.
 */
export async function disablePolicyVersion(
  tx: Prisma.TransactionClient,
  tenantId: string,
  policyIdentifier: string,
  options: { recordAs: RecordAs },
): Promise<Policy | null> {
  const previous = await tx.policy.findFirst(latestEnabledPolicyQuery(tenantId, policyIdentifier));
  if (!previous) return null;

  // updateMany with isEnabled in the filter: a concurrent disable leaves nothing to update here.
  const { count } = await tx.policy.updateMany({
    where: { id: previous.id, isEnabled: true },
    data: { isEnabled: false },
  });
  if (count === 0) return null;

  await appendDecision(tx, {
    tenantId,
    kind: "rule.changed",
    payload: {
      change: "disabled",
      policyIdentifier: previous.policyIdentifier,
      policyRowId: null,
      previousPolicyRowId: previous.id,
      oldVersion: previous.version,
      newVersion: null,
      enabled: false,
      agentId: previous.agentId,
      toolId: previous.toolId,
      ...(previous.userId ? { userId: previous.userId, layer: previous.layer } : {}),
      documentHash: hashJson(previous.policyJson),
      changedByUserId: options.recordAs.userId,
      ...(options.recordAs.reason ? { reason: options.recordAs.reason } : {}),
    },
  });

  return { ...previous, isEnabled: false };
}

/** A concurrent save already wrote the next version (or the enabled row). */
export function isConcurrentPolicyWrite(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}
