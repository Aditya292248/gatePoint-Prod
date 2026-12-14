// /v1/dashboard/policies: read-only listing of the enabled policies, and removing a hand-written one.
//
// Policies are written through the permission grid (PUT /v1/dashboard/rules). Policies written as
// JSON before the grid existed stay enabled and keep being enforced; the grid shows them read-only.
// DELETE is the only way left to change one: it takes the policy out so the grid decides again (see
// removeCustomPolicy for what replaces it).
import express from "express";
import { MembershipRole, Prisma } from "@prisma/client";

import { CHAIN_TX_OPTIONS } from "../../audit/chain";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { isConcurrentPolicyWrite } from "../../utils/policyUpdate";
import { removeCustomPolicy } from "../../policies/gridCells";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

const router = express.Router();

router.get(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const tenantId = tenant.id;
    const agentId = req.query.agent_id as string | undefined;

    const where: Prisma.PolicyWhereInput = {
      tenantId,
      isEnabled: true,
      // A person's row and their own settings are for admins and that person only (the same as
      // GET /v1/dashboard/people/:userId/permissions); everyone else sees the workspace's policies.
      ...(tenant.role === MembershipRole.ADMIN ? {} : { OR: [{ userId: null }, { userId: tenant.actor.userId }] }),
    };

    if (agentId) {
      where.agentId = agentId;
    }

    const policies = await prisma.policy.findMany({
      where,
      orderBy: [{ policyIdentifier: "asc" }, { version: "desc" }],
    });

    res.json({
      policies: policies.map((policy) => ({
        record_id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        is_enabled: policy.isEnabled,
        name: policy.name,
        description: policy.description,
        schema_version: policy.schemaVersion,
        policy_hash: policy.policyHash,
        scope: {
          tenant_id: policy.tenantId,
          agent_id: policy.agentId ?? "*",
          tool_id: policy.toolId ?? "*",
        },
        created_at: policy.createdAt.toISOString(),
        updated_at: policy.updatedAt.toISOString(),
        policy: policy.policyJson,
      })),
    });
  }),
);

/**
 * DELETE /v1/dashboard/policies/:policyId
 * Removes a hand-written (custom) policy so the grid can edit what it decided. A custom grid policy
 * is replaced by a grid Block on its own cell; any other hand-written policy is disabled. Either way
 * the change is appended to the decision log (rule.changed) in the same transaction.
 */
router.delete(
  "/v1/dashboard/policies/:policyId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { policyId } = req.params;
    const userId = tenant.actor.userId;
    if (!userId) {
      throw new HttpError(403, "forbidden", "Removing a policy needs a signed-in user.");
    }

    const removed = await prisma
      .$transaction(async (tx) => {
        const result = await removeCustomPolicy(tx, tenant.id, policyId, userId);
        await tx.auditLog.create({
          data: {
            tenantId: tenant.id,
            agentId: result.disabledPolicy.agentId,
            userId,
            eventType: "POLICY_UPDATED",
            success: true,
            metadata: {
              change: "custom_removed",
              policy_id: result.disabledPolicy.policyIdentifier,
              old_version: result.disabledPolicy.version,
              new_version: result.replacement?.policy.version ?? null,
            },
          },
        });
        return result;
      }, CHAIN_TX_OPTIONS)
      .catch((error: unknown) => {
        if (isConcurrentPolicyWrite(error)) {
          throw new HttpError(409, "conflict", "This policy was changed concurrently. Reload and try again.");
        }
        throw error;
      });

    res.json({
      removed: {
        policy_id: removed.disabledPolicy.policyIdentifier,
        disabled_version: removed.disabledPolicy.version,
      },
      replaced_by: removed.replacement
        ? {
            policy_id: removed.replacement.policy.policyIdentifier,
            version: removed.replacement.policy.version,
            agent_key: removed.replacement.cell.agentKey,
            action_id: removed.replacement.cell.actionId,
            effect: removed.replacement.cell.effect,
          }
        : null,
    });
  }),
);

export { router as dashboardPolicyRoutes };
