// /v1/dashboard/people/:userId/...: one member's permissions, layer by layer.
//
// GET  .../permissions             every action's decision for the person and the layer it came from
//                                  (workspace default, person, agent, self). The person and ADMINs.
// PUT  .../rules/:actionId         an ADMIN's person row: one setting for all of the person's agents.
// DELETE .../rules/:actionId       removes it, so the person follows the workspace default again.
// PUT  .../self-rules/:actionId    the person's own setting: only the person, and only as strict as the
//                                  admin's current level or stricter (400 looser_than_admin otherwise).
// DELETE .../self-rules/:actionId  removes it; the admin's level applies alone.
//
// The engine enforces the self layer as its own policy layer (strictest wins), so this route's
// limit check is a courtesy to the person, not the guarantee: a self setting saved before the admin
// tightened can never loosen anything (@gatepoint/policy evaluatePolicies).
import express from "express";
import { MembershipRole, PermissionLayer } from "@prisma/client";
import { z } from "zod";
import { gridConditionsSchema, gridEffectSchema } from "@gatepoint/policy";
import type { AnyActionDefinition } from "@gatepoint/connectors";

import { CHAIN_TX_OPTIONS } from "../../audit/chain";
import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { connectorRegistry } from "../../pipeline/connectors";
import { assertConditionsFitAction } from "../../policies/gridCells";
import {
  adminLimitFor,
  assertSelfWithinLimit,
  clearPersonCell,
  describePersonPermissions,
  savePersonCell,
  type PersonCellKey,
} from "../../policies/layerCells";
import { prisma } from "../../prisma";
import { isConcurrentPolicyWrite } from "../../utils/policyUpdate";

const saveSchema = z
  .object({ effect: gridEffectSchema, conditions: gridConditionsSchema.default([]) })
  .strict("Unknown fields are not allowed");

type Tenant = ReturnType<typeof tenantOf>;

function actionOr404(actionId: string): AnyActionDefinition {
  const action = connectorRegistry.findAction(actionId);
  if (!action) throw new HttpError(404, "unknown_action", `There is no action called ${actionId}.`);
  return action;
}

async function assertMember(tenantId: string, userId: string) {
  const membership = await prisma.tenantMembership.findUnique({
    where: { tenantId_userId: { tenantId, userId } },
    include: { user: { select: { id: true, email: true, displayName: true } } },
  });
  if (!membership) throw new HttpError(404, "member_not_found", "This person is not a member of this workspace.");
  return membership;
}

const isAdminUser = (tenant: Tenant) => tenant.role === MembershipRole.ADMIN;
const isThePerson = (tenant: Tenant, userId: string) => tenant.actor.kind !== "root" && tenant.actor.userId === userId;

/** The person's own settings are theirs alone: anyone else, admins included, gets 403. */
function assertSelf(tenant: Tenant, userId: string): string {
  if (!isThePerson(tenant, userId)) {
    throw new HttpError(403, "not_your_permissions", "Only this person can change their own permissions.");
  }
  return userId;
}

function signedInUser(tenant: Tenant, doing: string): string {
  if (!tenant.actor.userId) throw new HttpError(403, "forbidden", `${doing} needs a signed-in user.`);
  return tenant.actor.userId;
}

function conflictOnConcurrentWrite(error: unknown): never {
  if (isConcurrentPolicyWrite(error)) {
    throw new HttpError(409, "conflict", "This setting was saved concurrently. Reload and try again.");
  }
  throw error;
}

async function auditChange(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  key: PersonCellKey,
  actorId: string,
  metadata: Record<string, unknown>,
) {
  await tx.auditLog.create({
    data: {
      tenantId: key.tenantId,
      userId: actorId,
      eventType: "POLICY_UPDATED",
      success: true,
      metadata: {
        source: key.layer === PermissionLayer.SELF ? "self" : "person",
        subject_user_id: key.userId,
        action_id: key.actionId,
        ...metadata,
      },
    },
  });
}

const router = express.Router();

router.get(
  "/v1/dashboard/people/:userId/permissions",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { userId } = req.params;
    if (!isAdminUser(tenant) && !isThePerson(tenant, userId)) {
      throw new HttpError(403, "insufficient_role", "Only admins can see another person's permissions.");
    }
    const membership = await assertMember(tenant.id, userId);
    const permissions = await describePersonPermissions(prisma, tenant.id, userId);
    res.json({
      person: {
        user_id: membership.userId,
        email: membership.user.email,
        name: membership.user.displayName,
        role: membership.role,
      },
      // Person rows are an admin's (signed in, not the root token); own settings are the person's.
      can_edit_admin: isAdminUser(tenant) && tenant.actor.kind !== "root",
      can_edit_self: isThePerson(tenant, userId),
      agents: permissions.agents.map((agent) => ({ id: agent.id, name: agent.name })),
      actions: permissions.actions,
    });
  }),
);

router.put(
  "/v1/dashboard/people/:userId/rules/:actionId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Saving a person's permission");
    const { userId, actionId } = req.params;
    const action = actionOr404(actionId);
    await assertMember(tenant.id, userId);
    const payload = saveSchema.parse(req.body ?? {});
    assertConditionsFitAction(action, payload.conditions);

    const key: PersonCellKey = { tenantId: tenant.id, userId, actionId, layer: PermissionLayer.ADMIN };
    const saved = await prisma
      .$transaction(async (tx) => {
        const result = await savePersonCell(tx, key, payload, actorId);
        await auditChange(tx, key, actorId, {
          policy_id: result.policy.policyIdentifier,
          old_version: result.previousVersion,
          new_version: result.policy.version,
          effect: payload.effect,
        });
        return result;
      }, CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);
    res.json({
      setting: { effect: saved.cell.effect, conditions: payload.conditions, policy_id: saved.policy.policyIdentifier },
    });
  }),
);

router.delete(
  "/v1/dashboard/people/:userId/rules/:actionId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const actorId = signedInUser(tenant, "Clearing a person's permission");
    const { userId, actionId } = req.params;
    actionOr404(actionId);
    await assertMember(tenant.id, userId);
    const key: PersonCellKey = { tenantId: tenant.id, userId, actionId, layer: PermissionLayer.ADMIN };
    const cleared = await prisma
      .$transaction(async (tx) => {
        const result = await clearPersonCell(tx, key, actorId);
        await auditChange(tx, key, actorId, { change: "cleared", policy_id: result.cell.compiledPolicyIdentifier });
        return result;
      }, CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);
    res.json({ cleared: { action_id: actionId, policy_id: cleared.cell.compiledPolicyIdentifier } });
  }),
);

router.put(
  "/v1/dashboard/people/:userId/self-rules/:actionId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = assertSelf(tenant, req.params.userId);
    const { actionId } = req.params;
    const action = actionOr404(actionId);
    const payload = saveSchema.parse(req.body ?? {});
    assertConditionsFitAction(action, payload.conditions);

    const key: PersonCellKey = { tenantId: tenant.id, userId, actionId, layer: PermissionLayer.SELF };
    const saved = await prisma
      .$transaction(async (tx) => {
        // The admin's level as of this transaction: a looser own setting is refused (400).
        const limit = await adminLimitFor(tx, tenant.id, userId, actionId);
        assertSelfWithinLimit(payload, limit.effect);
        const result = await savePersonCell(tx, key, payload, userId);
        await auditChange(tx, key, userId, {
          policy_id: result.policy.policyIdentifier,
          old_version: result.previousVersion,
          new_version: result.policy.version,
          effect: payload.effect,
          admin_limit: limit.effect,
        });
        return result;
      }, CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);
    res.json({
      setting: { effect: saved.cell.effect, conditions: payload.conditions, policy_id: saved.policy.policyIdentifier },
    });
  }),
);

router.delete(
  "/v1/dashboard/people/:userId/self-rules/:actionId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const userId = assertSelf(tenant, req.params.userId);
    const { actionId } = req.params;
    actionOr404(actionId);
    const key: PersonCellKey = { tenantId: tenant.id, userId, actionId, layer: PermissionLayer.SELF };
    const cleared = await prisma
      .$transaction(async (tx) => {
        const result = await clearPersonCell(tx, key, userId);
        await auditChange(tx, key, userId, { change: "cleared", policy_id: result.cell.compiledPolicyIdentifier });
        return result;
      }, CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);
    res.json({ cleared: { action_id: actionId, policy_id: cleared.cell.compiledPolicyIdentifier } });
  }),
);

export { router as dashboardPeopleRoutes };
