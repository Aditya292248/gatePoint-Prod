// A person's permissions: an admin's person row (one setting for all of a person's agents) and the
// person's own restrict-only self layer, stored as RuleGridCell rows about that person and compiled
// to person:<userId>:<actionId> (ADMIN layer) and self:<userId>:<actionId> (SELF layer) policies.
//
// The layers, most general first: the workspace default (the "*" row), the person row, the agent's
// own row. The most specific admin setting decides the default effect, as it always has (agent >
// person > everyone, @gatepoint/policy). The self layer is evaluated apart from all of them and the
// stricter of the two wins, so the engine never lets a self setting loosen anything, even one saved
// before the admin tightened. Saving one looser than the admin's current level is also refused here.
import { PermissionLayer, type Policy, type Prisma, type RuleGridCell } from "@prisma/client";
import {
  decisionLayerOf,
  GRID_ANY_AGENT,
  summarizeRequestPolicies,
  toLoadedPolicies,
  type DecisionLayer,
  type GridCondition,
  type GridEffect,
  type LoadedPolicy,
} from "@gatepoint/policy";

import { HttpError } from "../lib/errors";
import { disablePolicyVersion, savePolicyVersion } from "../utils/policyUpdate";
import { cellPolicyIdentifier, compileGridCell, type GridCell } from "./compileGrid";
import { gridActions, ORG_CELLS, POLICY_TO_GRID_EFFECT, storedConditions } from "./gridCells";

type Db = Prisma.TransactionClient;

/** Grid effects from loosest to strictest. */
const EFFECT_RANK: Record<GridEffect, number> = { ALLOW: 0, ASK: 1, BLOCK: 2 };

export const EFFECT_WORDS: Record<GridEffect, string> = { ALLOW: "Allow", ASK: "Ask", BLOCK: "Block" };

/** Whether `effect` is `limit` or stricter. */
export function isWithin(effect: GridEffect, limit: GridEffect): boolean {
  return EFFECT_RANK[effect] >= EFFECT_RANK[limit];
}

/** The effects a member may pick under `limit`: that level or stricter. */
export function effectsWithin(limit: GridEffect): GridEffect[] {
  return (["ALLOW", "ASK", "BLOCK"] as const).filter((effect) => isWithin(effect, limit));
}

export interface PersonCellKey {
  tenantId: string;
  userId: string;
  actionId: string;
  layer: PermissionLayer;
}

function personCellWhere(key: PersonCellKey) {
  return {
    cellKey: {
      tenantId: key.tenantId,
      layer: key.layer,
      subjectType: "USER" as const,
      subjectId: key.userId,
      agentKey: GRID_ANY_AGENT,
      actionId: key.actionId,
    },
  };
}

function gridCellOf(key: PersonCellKey, effect: GridEffect, conditions: readonly GridCondition[]): GridCell {
  return {
    tenantId: key.tenantId,
    agentKey: GRID_ANY_AGENT,
    actionId: key.actionId,
    effect,
    conditions,
    person: { userId: key.userId, layer: key.layer },
  };
}

export interface SavedPersonCell {
  cell: RuleGridCell;
  policy: Policy;
  previousVersion: number | null;
}

/**
 * Saves a person row or a self setting and writes its compiled policy as the next enabled version
 * (rule.changed), in the caller's transaction (open it with CHAIN_TX_OPTIONS). Who may save which
 * layer, and the self layer's limit, are the route's checks (routes/dashboard/people.ts).
 */
export async function savePersonCell(
  db: Db,
  key: PersonCellKey,
  input: { effect: GridEffect; conditions: readonly GridCondition[] },
  changedByUserId: string,
): Promise<SavedPersonCell> {
  const cell = gridCellOf(key, input.effect, input.conditions);
  const saved = await savePolicyVersion(db, key.tenantId, compileGridCell(cell), {
    createIfMissing: true,
    recordAs: { userId: changedByUserId },
    person: { userId: key.userId, layer: key.layer },
  });
  const data = {
    effect: input.effect,
    conditions: input.conditions as Prisma.InputJsonValue,
    compiledPolicyIdentifier: cellPolicyIdentifier(cell),
    updatedByUserId: changedByUserId,
  };
  const row = await db.ruleGridCell.upsert({
    where: personCellWhere(key),
    create: {
      tenantId: key.tenantId,
      layer: key.layer,
      subjectType: "USER",
      subjectId: key.userId,
      agentKey: GRID_ANY_AGENT,
      actionId: key.actionId,
      ...data,
    },
    update: data,
  });
  return { cell: row, policy: saved.created, previousVersion: saved.previous?.version ?? null };
}

/**
 * Removes a person row (the person follows the workspace default again) or a self setting (the
 * admin's level applies alone), disabling its policy (rule.changed), in the caller's transaction.
 * 404 when there is nothing to remove; 409 when it was saved concurrently.
 */
export async function clearPersonCell(
  db: Db,
  key: PersonCellKey,
  changedByUserId: string,
): Promise<{ cell: RuleGridCell; disabledPolicy: Policy | null }> {
  const existing = await db.ruleGridCell.findUnique({ where: personCellWhere(key) });
  if (!existing) {
    throw new HttpError(404, "cell_not_found", "There is no setting of this person's for this action.");
  }
  const conflict = () => new HttpError(409, "conflict", "This setting was saved concurrently. Reload and try again.");
  const disabledPolicy = await disablePolicyVersion(db, key.tenantId, existing.compiledPolicyIdentifier, {
    recordAs: { userId: changedByUserId },
  });
  const { count } = await db.ruleGridCell.deleteMany({ where: { id: existing.id, updatedAt: existing.updatedAt } });
  if (count === 0) throw conflict();
  return { cell: existing, disabledPolicy };
}

/**
 * When a member is removed: deletes their person rows and self settings and disables those
 * policies, in the caller's transaction. Someone added back later starts from the workspace default.
 */
export async function retireMemberPermissions(
  db: Db,
  tenantId: string,
  userId: string,
): Promise<{ cellsDeleted: number; policiesDisabled: number }> {
  const cells = await db.ruleGridCell.deleteMany({ where: { tenantId, subjectType: "USER", subjectId: userId } });
  const policies = await db.policy.updateMany({
    where: { tenantId, userId, isEnabled: true },
    data: { isEnabled: false },
  });
  return { cellsDeleted: cells.count, policiesDisabled: policies.count };
}

// ---- What applies to a person -----------------------------------------------------------------

// Evaluated as an agent no policy names, so only the workspace default and person levels apply.
const NO_SPECIFIC_AGENT = "\u0000any-agent";

export interface LayerEffect {
  effect: GridEffect;
  /** The layer whose policy gives that effect; null when no policy applies (which denies). */
  layer: DecisionLayer | null;
  /** The deciding policy's id. */
  policy_id: string | null;
}

export interface ActionPermission {
  action_id: string;
  /** The workspace default alone ("*" row). */
  workspace: LayerEffect;
  /** What the admin layer gives this person on any agent with no row of its own: the self layer's limit. */
  admin: LayerEffect;
  /** The admin's person row, if any. */
  person: { effect: GridEffect; conditions: GridCondition[] } | null;
  /** The person's own setting, if any. */
  self: { effect: GridEffect; conditions: GridCondition[] } | null;
  /** The effects the person may pick for themselves: the admin's level or stricter. */
  self_options: GridEffect[];
  /** The decision for this person (admin and self layers combined, strictest wins). */
  effective: LayerEffect;
  /** Condition rows that also apply: the workspace default's and the person row's. */
  admin_conditions: GridCondition[];
  /** Per agent of the person's: the decision there, when an agent row makes it differ. */
  agents: Array<{ agent_id: string } & LayerEffect>;
}

function layerEffect(
  policies: LoadedPolicy[],
  scope: { tenantId: string; agentId: string; userId?: string; toolId: string },
): LayerEffect {
  const summary = summarizeRequestPolicies(policies, scope);
  return {
    effect: POLICY_TO_GRID_EFFECT[summary.defaultEffect],
    layer: summary.policy ? decisionLayerOf(summary.policy) : null,
    policy_id: summary.policy?.identifier ?? null,
  };
}

export interface PersonPermissions {
  agents: Array<{ id: string; name: string | null }>;
  actions: ActionPermission[];
}

/** Every action's decision for one member, layer by layer. */
export async function describePersonPermissions(
  db: Pick<Db, "policy" | "ruleGridCell" | "agent">,
  tenantId: string,
  userId: string,
): Promise<PersonPermissions> {
  const [rows, cells, agents] = await Promise.all([
    db.policy.findMany({ where: { tenantId, isEnabled: true, OR: [{ userId: null }, { userId }] } }),
    db.ruleGridCell.findMany({
      where: {
        tenantId,
        custom: false,
        OR: [
          { ...ORG_CELLS, agentKey: GRID_ANY_AGENT },
          { subjectType: "USER", subjectId: userId },
        ],
      },
    }),
    // The person's agents: the ones they granted access (any grant, live or revoked, still names them).
    db.agent.findMany({
      where: { tenantId, userGrants: { some: { userId, revokedAt: null } } },
      select: { id: true, name: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const loaded = toLoadedPolicies(rows);
  const admin = loaded.filter((policy) => policy.layer === "admin");
  const cellOf = (layer: PermissionLayer, subjectType: "ORG" | "USER", actionId: string) =>
    cells.find((cell) => cell.layer === layer && cell.subjectType === subjectType && cell.actionId === actionId);

  const actions = gridActions().map((action): ActionPermission => {
    const scope = { tenantId, agentId: NO_SPECIFIC_AGENT, toolId: action.id };
    const adminLevel = layerEffect(admin, { ...scope, userId });
    const effective = layerEffect(loaded, { ...scope, userId });
    const personCell = cellOf(PermissionLayer.ADMIN, "USER", action.id);
    const selfCell = cellOf(PermissionLayer.SELF, "USER", action.id);
    const defaultCell = cellOf(PermissionLayer.ADMIN, "ORG", action.id);
    return {
      action_id: action.id,
      workspace: layerEffect(admin, scope),
      admin: adminLevel,
      person: personCell ? { effect: personCell.effect, conditions: storedConditions(personCell) ?? [] } : null,
      self: selfCell ? { effect: selfCell.effect, conditions: storedConditions(selfCell) ?? [] } : null,
      self_options: effectsWithin(adminLevel.effect),
      effective,
      admin_conditions: [
        ...(defaultCell ? (storedConditions(defaultCell) ?? []) : []),
        ...(personCell ? (storedConditions(personCell) ?? []) : []),
      ],
      agents: agents
        .map((agent) => ({ agent_id: agent.id, ...layerEffect(loaded, { ...scope, agentId: agent.id, userId }) }))
        .filter((agent) => agent.effect !== effective.effect || agent.layer === "agent"),
    };
  });

  return { agents, actions };
}

/**
 * The admin layer's level for a person on an action: the most a self setting may allow. Loaded
 * inside the caller's transaction, so the check and the save see the same policies.
 */
export async function adminLimitFor(db: Pick<Db, "policy">, tenantId: string, userId: string, actionId: string) {
  const rows = await db.policy.findMany({
    where: {
      tenantId,
      isEnabled: true,
      layer: PermissionLayer.ADMIN,
      AND: [{ OR: [{ userId: null }, { userId }] }, { OR: [{ toolId: null }, { toolId: actionId }] }],
    },
  });
  return layerEffect(toLoadedPolicies(rows), { tenantId, agentId: NO_SPECIFIC_AGENT, userId, toolId: actionId });
}

/**
 * 400 unless the self setting is the admin's level or stricter, and every condition row is stricter
 * than the setting itself (a row that allows would only restate it, never loosen the admin's).
 */
export function assertSelfWithinLimit(
  input: { effect: GridEffect; conditions: readonly GridCondition[] },
  limit: GridEffect,
): void {
  if (!isWithin(input.effect, limit)) {
    const options = effectsWithin(limit).map((effect) => EFFECT_WORDS[effect]);
    throw new HttpError(
      400,
      "looser_than_admin",
      `Your admin allows up to ${EFFECT_WORDS[limit]} for this action, so you can choose ${options.join(" or ")}.`,
      { limit, allowed: effectsWithin(limit) },
    );
  }
  input.conditions.forEach((condition, index) => {
    if (EFFECT_RANK[condition.effect] <= EFFECT_RANK[input.effect]) {
      throw new HttpError(
        400,
        "condition_not_stricter",
        `Condition ${index + 1}: your own conditions can only make this action stricter than ${EFFECT_WORDS[input.effect]} (Ask or Block).`,
      );
    }
  });
}
