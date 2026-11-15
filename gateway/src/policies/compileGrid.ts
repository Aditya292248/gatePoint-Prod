// Compiles one permission-grid cell into the policy document the engine evaluates.
//
// A cell (agentKey x actionId) becomes the policy grid:<agentKey>:<actionId>, scoped to that agent
// ("*" for every agent) and that action. The cell's effect is the policy's default_effect and each
// condition row is a request-phase rule. Because the engine takes the default only from the most
// specific applicable policy while matched rules combine across all of them, an agent's own cell
// overrides the "*" cell's effect, and the conditions of both still apply.
import {
  GRID_ANY_AGENT,
  GRID_LIST_OPERATORS,
  GRID_POLICY_EFFECT,
  GRID_PRESENCE_OPERATORS,
  policyDocumentSchema,
  type GridCondition,
  type GridEffect,
} from "@gatepoint/policy";
import type { z } from "zod";

/** The schema_version of compiled grid policies. */
export const GRID_SCHEMA_VERSION = "2024-05-01";

export interface GridCell {
  tenantId: string;
  /** An agent id, or "*" for every agent. */
  agentKey: string;
  /** A connector action id, e.g. "gmail.forward". */
  actionId: string;
  effect: GridEffect;
  conditions: readonly GridCondition[];
}

/** A policy document as written (before schema defaults are filled in). */
export type CompiledGridPolicy = z.input<typeof policyDocumentSchema>;

export function gridPolicyIdentifier(agentKey: string, actionId: string): string {
  return `grid:${agentKey}:${actionId}`;
}

export function isGridPolicyIdentifier(policyIdentifier: string): boolean {
  return policyIdentifier.startsWith("grid:");
}

function conditionMatch(condition: GridCondition) {
  const jsonpath = `$.${condition.field}`;

  if (GRID_PRESENCE_OPERATORS.has(condition.operator)) {
    return { jsonpath, operator: condition.operator };
  }
  if (GRID_LIST_OPERATORS.has(condition.operator)) {
    return { jsonpath, operator: condition.operator, values: condition.value as unknown[] };
  }
  return { jsonpath, operator: condition.operator, value: condition.value };
}

export function compileGridCell(cell: GridCell): CompiledGridPolicy {
  const agentLabel = cell.agentKey === GRID_ANY_AGENT ? "every agent" : `agent ${cell.agentKey}`;

  const document: CompiledGridPolicy = {
    policy_id: gridPolicyIdentifier(cell.agentKey, cell.actionId),
    schema_version: GRID_SCHEMA_VERSION,
    name: `Grid: ${cell.actionId} for ${agentLabel}`,
    scope: { tenant_id: cell.tenantId, agent_id: cell.agentKey, tool_id: cell.actionId },
    default_effect: GRID_POLICY_EFFECT[cell.effect],
    rules: cell.conditions.map((condition, index) => ({
      id: `condition-${index + 1}`,
      phase: "request",
      match: [conditionMatch(condition)],
      effect: GRID_POLICY_EFFECT[condition.effect],
      reason: `Grid condition ${index + 1}: ${condition.field} ${condition.operator}`,
    })),
    metadata: { source: "grid" },
  };

  // The grid schema should only produce valid documents; this catches a drift between the two.
  policyDocumentSchema.parse(document);
  return document;
}
