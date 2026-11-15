// Permission-grid cells in the database: risk-tier defaults, saving a cell (compile + version its
// policy in one transaction) and telling which cells are backed by a hand-edited policy.
import type { Policy, Prisma, PrismaClient, RuleGridCell } from "@prisma/client";
import { actionInputSchema, type AnyActionDefinition, type RiskTier } from "@gatepoint/connectors";
import { GRID_ANY_AGENT, gridConditionsSchema, type GridCondition, type GridEffect } from "@gatepoint/policy";

import { HttpError } from "../lib/errors";
import { CONNECTOR_MANIFESTS } from "../pipeline/executeAction";
import { disablePolicyVersion, latestEnabledPolicyQuery, savePolicyVersion } from "../utils/policyUpdate";
import { compileGridCell, gridPolicyIdentifier, isGridPolicyIdentifier, type GridCell } from "./compileGrid";

type Db = Prisma.TransactionClient;

/** updatedByUserId of cells the gateway wrote itself (risk-tier defaults). */
export const GRID_SYSTEM_USER = "system";

/** The "*" x action cell every tenant starts with. */
export const RISK_TIER_DEFAULT_EFFECT: Record<RiskTier, GridEffect> = {
  READ: "ALLOW",
  WRITE: "ASK",
  DESTRUCTIVE: "BLOCK",
};

/** Every connector action, in manifest order: the grid's columns. */
export function gridActions(): AnyActionDefinition[] {
  return CONNECTOR_MANIFESTS.flatMap((manifest) => [...manifest.actions]);
}

/** The cell's condition rows, or null when the stored JSON no longer validates. */
export function storedConditions(cell: { conditions: unknown }): GridCondition[] | null {
  const parsed = gridConditionsSchema.safeParse(cell.conditions);
  return parsed.success ? parsed.data : null;
}

type StoredCell = Pick<RuleGridCell, "custom"> & { conditions: unknown };

/**
 * Whether the grid must leave this cell alone. A cell is custom once its policy was written through
 * the JSON policy routes (they flag it), or if its condition rows no longer validate. With no cell,
 * an enabled grid:<agentKey>:<actionId> policy can only have been written by hand, so it is custom
 * too. Compiled output is deliberately not compared with the stored policy: a later change to the
 * compiler would otherwise turn every saved cell custom.
 */
export function isCustomCell(cell: StoredCell | null, policy: Pick<Policy, "id"> | null): boolean {
  if (cell) return cell.custom || storedConditions(cell) === null;
  return policy !== null;
}

/** Flags the cell behind a grid policy as custom; called when that policy is written as JSON. */
export async function markGridCellCustom(db: Db, tenantId: string, policyIdentifier: string): Promise<void> {
  if (!isGridPolicyIdentifier(policyIdentifier)) return;
  await db.ruleGridCell.updateMany({
    where: { tenantId, compiledPolicyIdentifier: policyIdentifier },
    data: { custom: true },
  });
}

/**
 * Rejects condition fields the action does not have: `args.<name>` must be a top-level property of
 * the action's args JSON Schema. `derived.<name>` facts are not declared by the manifests, so any
 * name passes (an unknown fact never matches).
 */
export function assertConditionsFitAction(action: AnyActionDefinition, conditions: readonly GridCondition[]): void {
  const properties = Object.keys((actionInputSchema(action).properties as Record<string, unknown> | undefined) ?? {});

  conditions.forEach((condition, index) => {
    const [source, name] = condition.field.split(".");
    if (source === "args" && !properties.includes(name)) {
      throw new HttpError(
        400,
        "invalid_condition",
        `Condition ${index + 1}: ${action.id} has no argument "${name}". Arguments: ${properties.join(", ")}.`,
      );
    }
  });
}

export interface SavedGridCell {
  cell: RuleGridCell;
  policy: Policy;
  previousVersion: number | null;
}

/**
 * Saves one cell, compiles it and writes the compiled policy as the next enabled version, all in
 * the caller's transaction. A custom cell is a 409: its policy was edited as JSON, and saving the
 * grid over it would silently discard that edit.
 */
export async function saveGridCell(db: Db, cell: GridCell, userId: string): Promise<SavedGridCell> {
  const policyIdentifier = gridPolicyIdentifier(cell.agentKey, cell.actionId);
  const key = { tenantId: cell.tenantId, agentKey: cell.agentKey, actionId: cell.actionId };

  const existing = await db.ruleGridCell.findUnique({ where: { tenantId_agentKey_actionId: key } });
  const current = await db.policy.findFirst(latestEnabledPolicyQuery(cell.tenantId, policyIdentifier));

  if (isCustomCell(existing, current)) {
    throw new HttpError(
      409,
      "custom_policy",
      `${policyIdentifier} was edited as JSON, so the grid cannot change it. Edit that policy instead.`,
    );
  }

  const saved = await savePolicyVersion(db, cell.tenantId, compileGridCell(cell), {
    createIfMissing: true,
    recordAs: { userId },
  });
  const data = {
    effect: cell.effect,
    conditions: cell.conditions as Prisma.InputJsonValue,
    compiledPolicyIdentifier: policyIdentifier,
    updatedByUserId: userId,
  };
  const row = await db.ruleGridCell.upsert({
    where: { tenantId_agentKey_actionId: key },
    create: { ...key, ...data },
    update: data,
  });

  return { cell: row, policy: saved.created, previousVersion: saved.previous?.version ?? null };
}

export interface ClearedGridCell {
  cell: RuleGridCell;
  /** The compiled policy version that was disabled; null when it was not enabled any more. */
  disabledPolicy: Policy | null;
}

/**
 * Removes an agent's own cell so the agent follows the "*" row again: deletes the cell and
 * disables its compiled policy (rule.changed), in the caller's transaction. The "*" row cannot be
 * cleared (it is what every agent falls back to), a missing cell is a 404, a custom cell is a 409
 * for the same reason saveGridCell refuses one, and so is a cell saved concurrently.
 */
export async function clearGridCell(
  db: Db,
  key: { tenantId: string; agentKey: string; actionId: string },
  userId: string,
): Promise<ClearedGridCell> {
  if (key.agentKey === GRID_ANY_AGENT) {
    throw new HttpError(
      400,
      "cannot_clear_default",
      "The All agents row is the fallback for every agent, so it cannot be cleared. Save a different effect instead.",
    );
  }

  const policyIdentifier = gridPolicyIdentifier(key.agentKey, key.actionId);
  const existing = await db.ruleGridCell.findUnique({ where: { tenantId_agentKey_actionId: key } });
  const current = await db.policy.findFirst(latestEnabledPolicyQuery(key.tenantId, policyIdentifier));

  if (isCustomCell(existing, current)) {
    throw new HttpError(
      409,
      "custom_policy",
      `${policyIdentifier} was edited as JSON, so the grid cannot change it. Edit that policy instead.`,
    );
  }
  if (!existing) {
    throw new HttpError(404, "cell_not_found", "This agent has no rule of its own for this action.");
  }

  // Nothing above holds a lock, so a save can commit in between. If the policy or the cell changed
  // since they were read, refuse (the transaction rolls back) rather than delete a cell whose new
  // policy stays enabled: a policy without a cell reads as custom and the grid could never edit it.
  const conflict = () => new HttpError(409, "conflict", "This cell was saved concurrently. Reload and try again.");

  const disabledPolicy = await disablePolicyVersion(db, key.tenantId, policyIdentifier, { recordAs: { userId } });
  if ((current?.id ?? null) !== (disabledPolicy?.id ?? null)) throw conflict();

  const { count } = await db.ruleGridCell.deleteMany({ where: { id: existing.id, updatedAt: existing.updatedAt } });
  if (count === 0) throw conflict();

  return { cell: existing, disabledPolicy };
}

/**
 * Creates the "*" x action cell (and its policy) for every connector action the tenant has no
 * "*" cell for, with the action's risk-tier default. Idempotent: existing cells, whatever their
 * effect, are left alone, so running it again (or for a new action) only fills gaps. An enabled
 * grid policy that already exists without a cell was written by hand: it is kept, and the new
 * cell is flagged custom.
 * Returns the number of cells created.
 */
export async function seedGridDefaults(db: Db, tenantId: string): Promise<number> {
  const existing = await db.ruleGridCell.findMany({
    where: { tenantId, agentKey: GRID_ANY_AGENT },
    select: { actionId: true },
  });
  const seeded = new Set(existing.map((cell) => cell.actionId));
  let created = 0;

  for (const action of gridActions()) {
    if (seeded.has(action.id)) continue;

    const cell: GridCell = {
      tenantId,
      agentKey: GRID_ANY_AGENT,
      actionId: action.id,
      effect: RISK_TIER_DEFAULT_EFFECT[action.riskTier],
      conditions: [],
    };
    const policyIdentifier = gridPolicyIdentifier(cell.agentKey, cell.actionId);
    const current = await db.policy.findFirst(latestEnabledPolicyQuery(tenantId, policyIdentifier));
    const custom = isCustomCell(null, current);

    if (!current) {
      // A default the gateway seeds is not a rule change anyone made, so it is not in the decision log.
      await savePolicyVersion(db, tenantId, compileGridCell(cell), { createIfMissing: true, recordAs: null });
    }
    await db.ruleGridCell.create({
      data: {
        tenantId,
        agentKey: cell.agentKey,
        actionId: cell.actionId,
        effect: cell.effect,
        conditions: [],
        custom,
        compiledPolicyIdentifier: policyIdentifier,
        updatedByUserId: GRID_SYSTEM_USER,
      },
    });
    created += 1;
  }

  return created;
}

/**
 * Before an agent is deleted: removes its grid cells and disables every enabled policy scoped to it.
 * Policy.agentId is ON DELETE SET NULL and the engine scopes a policy by that column, so without this
 * an agent's own policies (its grid cells and any hand-written ones) would apply to every agent.
 * Disabled rows keep their history. Call it in the same transaction as the agent delete.
 */
export async function retireAgentPolicies(
  db: Db,
  tenantId: string,
  agentId: string,
): Promise<{ cellsDeleted: number; policiesDisabled: number }> {
  const cells = await db.ruleGridCell.deleteMany({ where: { tenantId, agentKey: agentId } });
  const policies = await db.policy.updateMany({
    where: { tenantId, agentId, isEnabled: true },
    data: { isEnabled: false },
  });
  return { cellsDeleted: cells.count, policiesDisabled: policies.count };
}

export interface GridBackfillResult {
  tenants: number;
  cellsCreated: number;
  /** Tenants whose seeding failed (logged by the caller); the next run retries them. */
  failedTenantIds: string[];
}

/**
 * Runs seedGridDefaults for every tenant, one transaction each. Idempotent; the gateway runs it at
 * startup, so tenants created before the grid existed (and new connector actions) get their
 * defaults. Two gateways starting at once collide on the policy version index for a tenant; the
 * loser's transaction rolls back and the winner's cells stand.
 */
export async function backfillGridDefaults(
  prisma: PrismaClient,
  options: { tenantIds?: string[]; onError?: (tenantId: string, error: unknown) => void } = {},
): Promise<GridBackfillResult> {
  const tenants = await prisma.tenant.findMany({
    where: options.tenantIds ? { id: { in: options.tenantIds } } : {},
    select: { id: true },
    orderBy: { id: "asc" },
  });
  const result: GridBackfillResult = { tenants: tenants.length, cellsCreated: 0, failedTenantIds: [] };

  for (const { id } of tenants) {
    try {
      result.cellsCreated += await prisma.$transaction((tx) => seedGridDefaults(tx, id));
    } catch (error) {
      result.failedTenantIds.push(id);
      options.onError?.(id, error);
    }
  }

  return result;
}
