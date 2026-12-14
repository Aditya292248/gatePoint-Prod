// /v1/dashboard/rules: the permission grid (agents x connector actions). GET returns every cell with
// the effect the engine would actually apply (from all enabled policies, so a hand-written policy that
// overrides a cell shows as overridden_by); PUT saves one cell and compiles it into its policy (see
// policies/compileGrid.ts); DELETE removes an agent's own cell so the agent follows the "*" row again;
// PATCH saves or resets several cells of one row in a single transaction (all or nothing).
// Each action carries its connector's verb (read, create, update, send, delete): the web UI shows
// one column per connector and verb, and a verb cell applies one effect to all of its actions.
import express from "express";
import { MembershipRole, type Policy, type Prisma, type RuleGridCell } from "@prisma/client";
import { z } from "zod";
import {
  GRID_ANY_AGENT,
  GRID_KIND_OPERATORS,
  gridConditionsSchema,
  gridEffectSchema,
  summarizeRequestPolicies,
  toLoadedPolicies,
  type GridCondition,
  type GridEffect,
  type LoadedPolicy,
} from "@gatepoint/policy";
import { actionInputSchema, conditionFields, type AnyActionDefinition } from "@gatepoint/connectors";

import { CHAIN_TX_OPTIONS } from "../../audit/chain";
import { connectAvailable } from "../../connections/providers";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { connectorRegistry } from "../../pipeline/connectors";
import { gridPolicyIdentifier, isGridPolicyIdentifier } from "../../policies/compileGrid";
import {
  ORG_CELLS,
  POLICY_TO_GRID_EFFECT,
  gridDefaultConditions,
  gridDefaultEffect,
  assertConditionsFitAction,
  clearGridCell,
  gridActions,
  isCustomCell,
  saveGridCell,
  storedConditions,
  type ClearedGridCell,
  type SavedGridCell,
} from "../../policies/gridCells";
import { previewGridCell } from "../../policies/preview";
import { isConcurrentPolicyWrite } from "../../utils/policyUpdate";

const saveCellSchema = z
  .object({
    effect: gridEffectSchema,
    conditions: gridConditionsSchema.default([]),
  })
  .strict("Unknown fields are not allowed");

// The "*" row is evaluated as an agent with no policies of its own: no agent id equals this.
const NO_SPECIFIC_AGENT = "\u0000any-agent";

type CellSource = "cell" | "inherited" | "none";

interface CellView {
  agent_key: string;
  action_id: string;
  /**
   * What a request gets when no condition matches, as the engine decides it from every enabled
   * policy of the tenant (grid or not).
   */
  effect: GridEffect;
  /** "cell": this cell is saved; "inherited": no cell of its own, a broader policy decides; "none": no policy applies, so deny. */
  source: CellSource;
  /** The policy the effect comes from; null when none applies (or one is invalid, which denies). */
  decided_by: string | null;
  /** The id of a policy outside the grid that decides the effect; saving the grid cell does not change it. */
  overridden_by: string | null;
  /** This cell's own condition rows. */
  conditions: GridCondition[];
  /** The "*" row's condition rows, which also apply to this agent (always empty on the "*" row). */
  inherited_conditions: GridCondition[];
  /** Backed by a policy edited as JSON: read-only in the grid. */
  custom: boolean;
  /** The cell is saved but its compiled policy is not enabled; saving the cell again restores it. */
  policy_missing: boolean;
  policy_id: string;
  policy_version: number | null;
  updated_by_user_id: string | null;
  updated_at: string | null;
}

interface CellInput {
  tenantId: string;
  agentKey: string;
  actionId: string;
  cell: RuleGridCell | undefined;
  /** The enabled grid:<agentKey>:<actionId> policy, if any. */
  gridPolicy: Policy | undefined;
  loaded: LoadedPolicy[];
  inheritedConditions: GridCondition[];
}

function cellView(input: CellInput): CellView {
  const { agentKey, actionId, cell, gridPolicy } = input;
  const summary = summarizeRequestPolicies(input.loaded, {
    tenantId: input.tenantId,
    agentId: agentKey === GRID_ANY_AGENT ? NO_SPECIFIC_AGENT : agentKey,
    toolId: actionId,
  });
  const decidedBy = summary.policy?.identifier ?? null;
  const custom = isCustomCell(cell ?? null, gridPolicy ?? null);

  return {
    agent_key: agentKey,
    action_id: actionId,
    effect: POLICY_TO_GRID_EFFECT[summary.defaultEffect],
    source: cell ? "cell" : summary.policy ? "inherited" : "none",
    decided_by: decidedBy,
    overridden_by: decidedBy && !isGridPolicyIdentifier(decidedBy) ? decidedBy : null,
    conditions: cell && !custom ? (storedConditions(cell) ?? []) : [],
    inherited_conditions: input.inheritedConditions,
    custom,
    policy_missing: Boolean(cell) && !gridPolicy,
    policy_id: gridPolicyIdentifier(agentKey, actionId),
    policy_version: gridPolicy?.version ?? null,
    updated_by_user_id: cell?.updatedByUserId ?? null,
    updated_at: cell?.updatedAt.toISOString() ?? null,
  };
}

const router = express.Router();

router.get(
  "/v1/dashboard/rules",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const tenantId = tenant.id;

    const [agents, cells, policies, settings] = await Promise.all([
      prisma.agent.findMany({
        where: { tenantId },
        select: { id: true, name: true, kind: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
      prisma.ruleGridCell.findMany({ where: { tenantId, ...ORG_CELLS } }),
      // Every enabled policy, not only grid ones: a hand-written policy can decide a cell too.
      prisma.policy.findMany({ where: { tenantId, isEnabled: true } }),
      prisma.tenant.findUnique({ where: { id: tenantId }, select: { verifiedDomains: true } }),
    ]);

    const loaded = toLoadedPolicies(policies);
    const cellByKey = new Map(cells.map((cell) => [`${cell.agentKey}\u0000${cell.actionId}`, cell]));
    const gridPolicyById = new Map(
      policies
        .filter((policy) => isGridPolicyIdentifier(policy.policyIdentifier))
        .map((policy) => [policy.policyIdentifier, policy]),
    );
    const actions = gridActions();

    const views: CellView[] = [];
    for (const action of actions) {
      const view = (agentKey: string, inheritedConditions: GridCondition[]) =>
        cellView({
          tenantId,
          agentKey,
          actionId: action.id,
          cell: cellByKey.get(`${agentKey}\u0000${action.id}`),
          gridPolicy: gridPolicyById.get(gridPolicyIdentifier(agentKey, action.id)),
          loaded,
          inheritedConditions,
        });

      const anyAgent = view(GRID_ANY_AGENT, []);
      views.push(anyAgent);
      for (const agent of agents) {
        views.push(view(agent.id, anyAgent.conditions));
      }
    }

    res.json({
      // Whether this caller may save and clear cells (PUT and DELETE need an ADMIN user, not the
      // root token); the web UI shows the grid read-only otherwise.
      can_edit: tenant.role === MembershipRole.ADMIN && tenant.actor.kind !== "root",
      // The tenant's verified domains: what derived.external_recipients counts as "my organization".
      // Empty means every recipient counts as outside.
      organization_domains: settings?.verifiedDomains ?? [],
      // Each connector as the dashboard shows it: its grid column names, a line on what connecting
      // it does, and how to connect an account (null until it has a connect flow).
      connectors: connectorRegistry.manifests.map((manifest) => ({
        id: manifest.id,
        name: manifest.name,
        description: manifest.description ?? null,
        verb_labels: manifest.verbLabels ?? {},
        icon: manifest.icon ?? "plug",
        // "beta": listed and runnable, not yet tested against the real service. Null otherwise.
        status: manifest.status ?? null,
        connect: manifest.connect
          ? {
              provider: manifest.connect.provider,
              path: manifest.connect.path,
              available: connectAvailable(manifest.connect.provider),
            }
          : null,
      })),
      agents: [
        { key: GRID_ANY_AGENT, name: "All agents", kind: null },
        ...agents.map((agent) => ({ key: agent.id, name: agent.name, kind: agent.kind })),
      ],
      actions: actions.map((action) => ({
        id: action.id,
        connector_id: action.connectorId,
        verb: action.verb,
        title: action.title,
        // What it does, from the manifest: the tool list on a tool's page shows it.
        description: action.description,
        risk_tier: action.riskTier,
        // The upstream OAuth scopes it needs: an account whose granted scopes cover them can run it.
        scopes: [...action.scopes],
        // What the "*" cell is seeded with (gridDefaultEffect).
        default_effect: gridDefaultEffect(action),
        // The condition rows the "*" cell is seeded with (gridDefaultConditions); usually none.
        default_conditions: gridDefaultConditions(action),
        args: Object.keys((actionInputSchema(action).properties as Record<string, unknown> | undefined) ?? {}),
        // What a condition row may test on this action, with the operators PUT accepts for each.
        condition_fields: conditionFields(action).map((field) => ({
          field: field.field,
          kind: field.kind,
          label: field.label,
          false_label: field.falseLabel ?? null,
          // Values must be in this canonical form ("repository": lowercase owner/name), or null.
          format: field.format ?? null,
          operators: GRID_KIND_OPERATORS[field.kind],
        })),
        // Named rows the builder offers for this action ("Only these repos"). Each is an ordinary
        // row once added; `sentences` is how a saved row that matches it reads, per effect.
        condition_presets: (action.presets ?? []).map((preset) => ({
          id: preset.id,
          label: preset.label,
          description: preset.description,
          field: preset.field,
          operator: preset.operator,
          value: preset.value ?? null,
          effect: preset.effect,
          entry_label: preset.entryLabel ?? null,
          sentences: preset.sentences,
        })),
      })),
      cells: views,
    });
  }),
);

// ---------- Writing cells ----------
// PUT, DELETE and PATCH share these, so a cell saved alone or in a batch is compiled, versioned and
// logged the same way.

type Tx = Prisma.TransactionClient;

type CellPayload = z.infer<typeof saveCellSchema>;

function actionOr404(actionId: string): AnyActionDefinition {
  const action = connectorRegistry.findAction(actionId);
  if (!action) {
    throw new HttpError(404, "unknown_action", `There is no action called ${actionId}.`);
  }
  return action;
}

/** 404 unless the agent key is the "*" row or one of this tenant's agents. */
async function assertAgentKey(tenantId: string, agentKey: string): Promise<void> {
  if (agentKey === GRID_ANY_AGENT) return;
  const agent = await prisma.agent.findFirst({ where: { id: agentKey, tenantId }, select: { id: true } });
  if (!agent) {
    throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
  }
}

function signedInUser(tenant: ReturnType<typeof tenantOf>, doing: string): string {
  const userId = tenant.actor.userId;
  if (!userId) {
    throw new HttpError(403, "forbidden", `${doing} needs a signed-in user.`);
  }
  return userId;
}

/** A concurrent save of the same cell is a 409 the caller can retry; anything else is rethrown. */
function conflictOnConcurrentWrite(error: unknown): never {
  if (isConcurrentPolicyWrite(error)) {
    throw new HttpError(409, "conflict", "This cell was saved concurrently. Reload and try again.");
  }
  throw error;
}

/** Saves one cell, compiles it and writes the audit log row, all in the caller's transaction. */
async function saveCellInTx(
  tx: Tx,
  key: { tenantId: string; agentKey: string; actionId: string },
  payload: CellPayload,
  userId: string,
  batchSize?: number,
): Promise<SavedGridCell> {
  const result = await saveGridCell(tx, { ...key, effect: payload.effect, conditions: payload.conditions }, userId);
  await tx.auditLog.create({
    data: {
      tenantId: key.tenantId,
      agentId: key.agentKey === GRID_ANY_AGENT ? null : key.agentKey,
      userId,
      eventType: "POLICY_UPDATED",
      success: true,
      metadata: {
        source: "grid",
        policy_id: result.policy.policyIdentifier,
        old_version: result.previousVersion,
        new_version: result.policy.version,
        effect: payload.effect,
        condition_count: payload.conditions.length,
        ...(batchSize === undefined ? {} : { batch_size: batchSize }),
      },
    },
  });
  return result;
}

/** Clears an agent's own cell and writes the audit log row, in the caller's transaction. */
async function clearCellInTx(
  tx: Tx,
  key: { tenantId: string; agentKey: string; actionId: string },
  userId: string,
  batchSize?: number,
): Promise<ClearedGridCell> {
  const result = await clearGridCell(tx, key, userId);
  await tx.auditLog.create({
    data: {
      tenantId: key.tenantId,
      agentId: key.agentKey,
      userId,
      eventType: "POLICY_UPDATED",
      success: true,
      metadata: {
        source: "grid",
        change: "cleared",
        policy_id: result.cell.compiledPolicyIdentifier,
        old_version: result.disabledPolicy?.version ?? null,
        new_version: null,
        ...(batchSize === undefined ? {} : { batch_size: batchSize }),
      },
    },
  });
  return result;
}

const savedCellJson = (saved: SavedGridCell) => ({
  agent_key: saved.cell.agentKey,
  action_id: saved.cell.actionId,
  effect: saved.cell.effect,
  conditions: storedConditions(saved.cell) ?? [],
  custom: saved.cell.custom,
  policy_id: saved.policy.policyIdentifier,
  policy_version: saved.policy.version,
  updated_by_user_id: saved.cell.updatedByUserId,
  updated_at: saved.cell.updatedAt.toISOString(),
});

const clearedCellJson = (cleared: ClearedGridCell) => ({
  agent_key: cleared.cell.agentKey,
  action_id: cleared.cell.actionId,
  policy_id: cleared.cell.compiledPolicyIdentifier,
  disabled_version: cleared.disabledPolicy?.version ?? null,
});

router.put(
  "/v1/dashboard/rules/:agentKey/:actionId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { agentKey, actionId } = req.params;
    const userId = signedInUser(tenant, "Saving a grid cell");
    const action = actionOr404(actionId);
    await assertAgentKey(tenant.id, agentKey);

    const payload = saveCellSchema.parse(req.body ?? {});
    assertConditionsFitAction(action, payload.conditions);

    const saved = await prisma
      .$transaction(
        (tx) => saveCellInTx(tx, { tenantId: tenant.id, agentKey, actionId }, payload, userId),
        CHAIN_TX_OPTIONS,
      )
      .catch(conflictOnConcurrentWrite);

    res.json({ cell: savedCellJson(saved), previous_version: saved.previousVersion });
  }),
);

// ---------- PATCH: several cells of one row, in one transaction ----------

/** More than any row has today (every action of every connector), so a whole-row preset fits. */
const MAX_BATCH_CHANGES = 200;

const batchChangeSchema = z.union([
  z
    .object({
      action_id: z.string().min(1),
      effect: gridEffectSchema,
      conditions: gridConditionsSchema.default([]),
    })
    .strict("Unknown fields are not allowed"),
  z.object({ action_id: z.string().min(1), reset: z.literal(true) }).strict("Unknown fields are not allowed"),
]);

const batchSchema = z
  .object({ changes: z.array(batchChangeSchema).min(1).max(MAX_BATCH_CHANGES) })
  .strict("Unknown fields are not allowed")
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.changes.forEach((change, index) => {
      if (seen.has(change.action_id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["changes", index, "action_id"],
          message: `${change.action_id} appears more than once; send one change per action.`,
        });
      }
      seen.add(change.action_id);
    });
  });

// Saves or resets several cells of one row (the "*" row or one agent) all at once: every change
// is validated first, then all of them run in one transaction, so either every cell changes or
// none does. The web UI uses it for a verb column, a connector's panel and a preset. Each cell is
// still compiled, versioned and logged (rule.changed, audit log) exactly as PUT and DELETE do.
// `reset` drops an agent's own cell so it follows "*" again; resetting a cell the agent does not
// have is a no-op (listed under `unchanged`), and the "*" row cannot be reset.
router.patch(
  "/v1/dashboard/rules/:agentKey",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { agentKey } = req.params;
    const userId = signedInUser(tenant, "Saving grid cells");

    const { changes } = batchSchema.parse(req.body ?? {});
    for (const change of changes) {
      const action = actionOr404(change.action_id);
      if ("reset" in change) {
        if (agentKey === GRID_ANY_AGENT) {
          throw new HttpError(
            400,
            "cannot_clear_default",
            "The All agents row is the fallback for every agent, so it cannot be reset. Save a different effect instead.",
          );
        }
        continue;
      }
      try {
        assertConditionsFitAction(action, change.conditions);
      } catch (error) {
        if (error instanceof HttpError) {
          throw new HttpError(error.status, error.code, `${change.action_id}: ${error.message}`);
        }
        throw error;
      }
    }
    await assertAgentKey(tenant.id, agentKey);

    const result = await prisma
      .$transaction(async (tx) => {
        const saved: SavedGridCell[] = [];
        const cleared: ClearedGridCell[] = [];
        const unchanged: string[] = [];
        for (const change of changes) {
          const key = { tenantId: tenant.id, agentKey, actionId: change.action_id };
          if ("reset" in change) {
            // Nothing to reset is not an error: the agent already follows "*" for this action.
            // clearGridCell checks this before it writes anything, so the transaction is intact.
            try {
              cleared.push(await clearCellInTx(tx, key, userId, changes.length));
            } catch (error) {
              if (error instanceof HttpError && error.code === "cell_not_found") {
                unchanged.push(change.action_id);
                continue;
              }
              throw error;
            }
          } else {
            saved.push(await saveCellInTx(tx, key, change, userId, changes.length));
          }
        }
        return { saved, cleared, unchanged };
      }, CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);

    res.json({
      agent_key: agentKey,
      saved: result.saved.map(savedCellJson),
      reset: result.cleared.map(clearedCellJson),
      unchanged: result.unchanged,
    });
  }),
);

// How the last 50 calls of an action would have been decided if this cell were saved as sent.
// Takes the PUT body and validates it the same way, but writes nothing, so any role that can read
// the grid may use it. See policies/preview.ts.
router.post(
  "/v1/dashboard/rules/:agentKey/:actionId/preview",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { agentKey, actionId } = req.params;
    const action = actionOr404(actionId);
    await assertAgentKey(tenant.id, agentKey);

    const payload = saveCellSchema.parse(req.body ?? {});
    assertConditionsFitAction(action, payload.conditions);

    res.json(
      await previewGridCell(prisma, {
        tenantId: tenant.id,
        agentKey,
        actionId,
        effect: payload.effect,
        conditions: payload.conditions,
      }),
    );
  }),
);

router.delete(
  "/v1/dashboard/rules/:agentKey/:actionId",
  authenticateRootAdmin,
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { agentKey, actionId } = req.params;
    const userId = signedInUser(tenant, "Clearing a grid cell");
    actionOr404(actionId);
    await assertAgentKey(tenant.id, agentKey);

    const cleared = await prisma
      .$transaction((tx) => clearCellInTx(tx, { tenantId: tenant.id, agentKey, actionId }, userId), CHAIN_TX_OPTIONS)
      .catch(conflictOnConcurrentWrite);

    res.json({ cleared: clearedCellJson(cleared) });
  }),
);

export { router as dashboardRuleRoutes };
