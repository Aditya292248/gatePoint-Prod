// Permission-grid cells in the database: the default cells (by risk tier), saving a cell (compile + version its
// policy in one transaction) and telling which cells are backed by a hand-edited policy.
import type { Policy, Prisma, PrismaClient, RuleGridCell } from "@prisma/client";
import {
  conditionFields,
  defaultConditionsFor,
  defaultEffectFor,
  type AnyActionDefinition,
} from "@gatepoint/connectors";
import {
  GRID_ANY_AGENT,
  gridConditionFormatProblem,
  gridConditionKindProblem,
  gridConditionsSchema,
  policyDocumentSchema,
  type GridCondition,
  type GridEffect,
} from "@gatepoint/policy";

import { HttpError } from "../lib/errors";
import { connectorRegistry } from "../pipeline/connectors";
import { disablePolicyVersion, latestEnabledPolicyQuery, savePolicyVersion } from "../utils/policyUpdate";
import { compileGridCell, gridPolicyIdentifier, isGridPolicyIdentifier, type GridCell } from "./compileGrid";

type Db = Prisma.TransactionClient;

/** The workspace grid's cells (its "*" row and its agents' rows), not a person's or a self setting. */
export const ORG_CELLS = { layer: "ADMIN", subjectType: "ORG", subjectId: GRID_ANY_AGENT } as const;

/** The unique key of a workspace grid cell (agentKey "*" or an agent id). */
export function orgCellKey(key: { tenantId: string; agentKey: string; actionId: string }) {
  return { cellKey: { ...ORG_CELLS, tenantId: key.tenantId, agentKey: key.agentKey, actionId: key.actionId } };
}

/** updatedByUserId of cells the gateway wrote itself (risk-tier defaults). */
export const GRID_SYSTEM_USER = "system";

/** A policy's default effect as the grid shows it. */
export const POLICY_TO_GRID_EFFECT = {
  allow: "ALLOW",
  require_approval: "ASK",
  deny: "BLOCK",
} as const satisfies Record<"allow" | "require_approval" | "deny", GridEffect>;

/** The effect of the "*" x action cell every tenant starts with (@gatepoint/connectors defaultEffectFor). */
export function gridDefaultEffect(action: AnyActionDefinition): GridEffect {
  return defaultEffectFor(action);
}

/**
 * The condition rows the "*" x action cell starts with: none, unless the action declares a default
 * cell (a SQL query whose reads run and whose writes ask). Ordinary rows, editable like any other.
 */
export function gridDefaultConditions(action: AnyActionDefinition): GridCondition[] {
  return [...defaultConditionsFor(action)];
}

/** Every connector action, in manifest order: the grid's columns. */
export function gridActions(): AnyActionDefinition[] {
  return [...connectorRegistry.actions];
}

/** The cell's condition rows, or null when the stored JSON no longer validates. */
export function storedConditions(cell: { conditions: unknown }): GridCondition[] | null {
  const parsed = gridConditionsSchema.safeParse(cell.conditions);
  return parsed.success ? parsed.data : null;
}

type StoredCell = Pick<RuleGridCell, "custom"> & { conditions: unknown };

/**
 * Whether the grid must leave this cell alone. A cell is custom when its policy was written as JSON
 * or if its condition rows no longer validate. With no cell,
 * an enabled grid:<agentKey>:<actionId> policy can only have been written by hand, so it is custom
 * too. Compiled output is deliberately not compared with the stored policy: a later change to the
 * compiler would otherwise turn every saved cell custom.
 */
export function isCustomCell(cell: StoredCell | null, policy: Pick<Policy, "id"> | null): boolean {
  if (cell) return cell.custom || storedConditions(cell) === null;
  return policy !== null;
}

/**
 * Rejects any condition row the Permissions page's condition builder could not have made: the
 * field must be one of the action's condition fields (its declared derived facts and the arguments
 * it offers, see conditionFields), and the operator and value must fit that field's kind (no
 * presence checks, no domain operator on a subject, no number written as text), and the value must
 * be in the field's canonical form when it has one (see GRID_VALUE_FORMATS). Rows the builder
 * cannot show in words are refused here rather than stored and shown as raw JSON.
 */
export function assertConditionsFitAction(action: AnyActionDefinition, conditions: readonly GridCondition[]): void {
  const fields = conditionFields(action);

  conditions.forEach((condition, index) => {
    const field = fields.find((candidate) => candidate.field === condition.field);
    if (!field) {
      throw new HttpError(
        400,
        "invalid_condition",
        `Condition ${index + 1}: ${action.id} has no condition field "${condition.field}". Fields: ${fields.map((f) => f.field).join(", ") || "none"}.`,
      );
    }
    // A formatted field (a repository's lowercase owner/name) also needs its values in that form:
    // any other spelling would never match, so a Block row written that way would block nothing.
    const problem =
      gridConditionKindProblem(condition, field.kind) ??
      (field.format ? gridConditionFormatProblem(condition, field.format) : null);
    if (problem) {
      throw new HttpError(400, "invalid_condition", `Condition ${index + 1} (${field.label}): ${problem}.`);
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

  const existing = await db.ruleGridCell.findUnique({ where: orgCellKey(key) });
  const current = await db.policy.findFirst(latestEnabledPolicyQuery(cell.tenantId, policyIdentifier));

  if (isCustomCell(existing, current)) {
    throw new HttpError(
      409,
      "custom_policy",
      `${policyIdentifier} was edited as JSON, so the grid cannot change it. Remove that custom rule first.`,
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
    where: orgCellKey(key),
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
  const existing = await db.ruleGridCell.findUnique({ where: orgCellKey(key) });
  const current = await db.policy.findFirst(latestEnabledPolicyQuery(key.tenantId, policyIdentifier));

  if (isCustomCell(existing, current)) {
    throw new HttpError(
      409,
      "custom_policy",
      `${policyIdentifier} was edited as JSON, so the grid cannot change it. Remove that custom rule first.`,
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

export interface RemovedCustomPolicy {
  /** The hand-written version that no longer applies. */
  disabledPolicy: Policy;
  /** For a custom grid policy: the grid Block that took its place, and its cell. */
  replacement: { policy: Policy; cell: RuleGridCell } | null;
}

/** The agent key and action id of a grid:<agentKey>:<actionId> policy id; null when it is not one. */
function parseGridPolicyIdentifier(policyIdentifier: string): { agentKey: string; actionId: string } | null {
  if (!isGridPolicyIdentifier(policyIdentifier)) return null;
  const rest = policyIdentifier.slice("grid:".length);
  const split = rest.lastIndexOf(":");
  if (split <= 0 || split === rest.length - 1) return null;
  return { agentKey: rest.slice(0, split), actionId: rest.slice(split + 1) };
}

/**
 * Takes a hand-written (custom) policy out, in the caller's transaction (open it with
 * CHAIN_TX_OPTIONS), so the grid decides again. It appends one rule.changed with reason
 * "custom_removed".
 *
 * - A custom grid policy (grid:<agentKey>:<actionId>) is replaced by a grid Block for that cell, in
 *   one savePolicyVersion, and the cell stops being custom. Block, not the cell's old effect or the
 *   risk-tier default: removing a rule must never quietly allow more than the hand-written policy
 *   did. The admin then sets the cell like any other.
 * - Any other enabled policy is hand-written by definition (the grid only writes grid: ids) and is
 *   disabled; the grid's own policies decide the actions it covered.
 * - A grid policy that is not custom is the grid's own: 409 not_custom (clear or save the cell instead).
 * - No enabled version: 404 policy_not_found. A concurrent change: 409 conflict.
 */
export async function removeCustomPolicy(
  db: Db,
  tenantId: string,
  policyIdentifier: string,
  userId: string,
): Promise<RemovedCustomPolicy> {
  const current = await db.policy.findFirst(latestEnabledPolicyQuery(tenantId, policyIdentifier));
  if (!current) {
    throw new HttpError(404, "policy_not_found", "No enabled policy with this id in this workspace.");
  }
  // A person's row or own setting is the grid's (it carries the person on the row), never hand-written.
  if (current.userId !== null || current.layer !== "ADMIN") {
    throw new HttpError(
      409,
      "not_custom",
      `${policyIdentifier} is a person's permission, not a custom rule. Change it in their permissions instead.`,
    );
  }
  const conflict = () => new HttpError(409, "conflict", "This policy was changed concurrently. Reload and try again.");
  // The decision log marks the entry, so a removal never reads like an ordinary grid save.
  const removedBy = { userId, reason: "custom_removed" as const };

  const parsed = parseGridPolicyIdentifier(policyIdentifier);
  const cell = parsed
    ? await db.ruleGridCell.findFirst({ where: { tenantId, ...ORG_CELLS, compiledPolicyIdentifier: policyIdentifier } })
    : null;
  if (parsed && !isCustomCell(cell, current)) {
    throw new HttpError(
      409,
      "not_custom",
      `${policyIdentifier} is a grid rule, not a custom one. Change or clear it in the grid instead.`,
    );
  }

  const key = cell ? { agentKey: cell.agentKey, actionId: cell.actionId } : parsed;
  const agentExists =
    key !== null &&
    (key.agentKey === GRID_ANY_AGENT || (await db.agent.count({ where: { id: key.agentKey, tenantId } })) > 0);

  if (!key || !agentExists || !connectorRegistry.findAction(key.actionId)) {
    // Not a cell the grid can show (a hand-written policy, or a grid id for an unknown action or
    // agent): disable it.
    const disabled = await disablePolicyVersion(db, tenantId, policyIdentifier, { recordAs: removedBy });
    if (disabled?.id !== current.id) throw conflict();
    return { disabledPolicy: disabled, replacement: null };
  }

  const blocked: GridCell = { tenantId, ...key, effect: "BLOCK", conditions: [] };
  const saved = await savePolicyVersion(db, tenantId, compileGridCell(blocked), {
    createIfMissing: true,
    recordAs: removedBy,
  });
  if (saved.previous?.id !== current.id) throw conflict();

  const data = {
    effect: blocked.effect,
    conditions: [] as Prisma.InputJsonValue,
    custom: false,
    compiledPolicyIdentifier: policyIdentifier,
    updatedByUserId: userId,
  };
  const row = await db.ruleGridCell.upsert({
    where: orgCellKey({ tenantId, ...key }),
    create: { tenantId, ...key, ...data },
    update: data,
  });

  return { disabledPolicy: { ...current, isEnabled: false }, replacement: { policy: saved.created, cell: row } };
}

/**
 * Creates the "*" x action cell (and its policy) for every connector action the tenant has no
 * "*" cell for, with the action's default (gridDefaultEffect and gridDefaultConditions). Idempotent: existing cells, whatever their
 * effect, are left alone, so running it again (or for a new action) only fills gaps. An enabled
 * grid policy that already exists without a cell was written by hand: it is kept, and the new
 * cell is flagged custom.
 *
 * A fixed number of queries whatever the number of actions (read the cells, read the policies, write
 * the missing policies, write the cells), so seeding every connector's actions fits in the sign-up
 * transaction. Each policy is written as savePolicyVersion would write version 1 (or the next number
 * after a disabled one), without a decision-log entry.
 * Returns the number of cells created.
 */
export async function seedGridDefaults(db: Db, tenantId: string): Promise<number> {
  const existing = await db.ruleGridCell.findMany({
    where: { tenantId, ...ORG_CELLS, agentKey: GRID_ANY_AGENT },
    select: { actionId: true },
  });
  const seeded = new Set(existing.map((cell) => cell.actionId));
  const missing = gridActions().filter((action) => !seeded.has(action.id));
  if (missing.length === 0) return 0;

  const cells: GridCell[] = missing.map((action) => ({
    tenantId,
    agentKey: GRID_ANY_AGENT,
    actionId: action.id,
    effect: gridDefaultEffect(action),
    conditions: gridDefaultConditions(action),
  }));
  const identifiers = cells.map((cell) => gridPolicyIdentifier(cell.agentKey, cell.actionId));
  const versions = await db.policy.findMany({
    where: { tenantId, policyIdentifier: { in: identifiers } },
    select: { policyIdentifier: true, version: true, isEnabled: true },
  });
  const enabled = new Set(versions.filter((row) => row.isEnabled).map((row) => row.policyIdentifier));
  const highest = new Map<string, number>();
  for (const row of versions) {
    highest.set(row.policyIdentifier, Math.max(highest.get(row.policyIdentifier) ?? 0, row.version));
  }

  // A default the gateway seeds is not a rule change anyone made, so it is not in the decision log.
  const policies = cells
    .filter((cell) => !enabled.has(gridPolicyIdentifier(cell.agentKey, cell.actionId)))
    .map((cell) => {
      const document = compileGridCell(cell);
      const policy = policyDocumentSchema.parse(document);
      return {
        policyIdentifier: policy.policy_id,
        // Disabled versions keep their numbers, so continue after the highest one.
        version: (highest.get(policy.policy_id) ?? 0) + 1,
        tenantId,
        agentId: policy.scope.agent_id === "*" ? null : policy.scope.agent_id,
        toolId: policy.scope.tool_id === "*" ? null : policy.scope.tool_id,
        name: policy.name,
        description: policy.description,
        schemaVersion: policy.schema_version,
        policyJson: document as unknown as Prisma.InputJsonValue,
        isEnabled: true,
      };
    });
  if (policies.length) await db.policy.createMany({ data: policies });

  await db.ruleGridCell.createMany({
    data: cells.map((cell) => {
      const policyIdentifier = gridPolicyIdentifier(cell.agentKey, cell.actionId);
      return {
        tenantId,
        agentKey: cell.agentKey,
        actionId: cell.actionId,
        effect: cell.effect,
        conditions: cell.conditions as Prisma.InputJsonValue,
        // An enabled policy that was already there was written by hand.
        custom: enabled.has(policyIdentifier),
        compiledPolicyIdentifier: policyIdentifier,
        updatedByUserId: GRID_SYSTEM_USER,
      };
    }),
  });

  return cells.length;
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
  const cells = await db.ruleGridCell.deleteMany({ where: { tenantId, ...ORG_CELLS, agentKey: agentId } });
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
