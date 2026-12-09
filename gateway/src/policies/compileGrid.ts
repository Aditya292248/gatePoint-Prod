// Compiles one permission-grid cell into the policy document the engine evaluates.
//
// A cell (agentKey x actionId) becomes the policy grid:<agentKey>:<actionId>, scoped to that agent
// ("*" for every agent) and that action. The cell's effect is the policy's default_effect and each
// condition row is a request-phase rule. Because the engine takes the default only from the most
// specific applicable policy while matched rules combine across all of them, an agent's own cell
// overrides the "*" cell's effect, and the conditions of both still apply.
//
// Two kinds of fact change how a row compiles (see FactDeclaration in @gatepoint/connectors):
// - alsoChecks: a row on a move's source folder holds for the folder it moves into too. A Block or
//   Ask row becomes one rule per fact (either one matching is enough); an Allow row needs both.
// - emptyMeansAll: the fact is "" when the call is not narrowed (a search of every project), and such
//   a call can reach any value. A Block or Ask row also matches "" (a block on SEC blocks searching
//   everywhere); an Allow row never matches "" (allowing ENG does not allow searching everywhere).
// Both only ever make a decision stricter than the row read alone.
import type { FactDeclaration } from "@gatepoint/connectors";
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

import { connectorRegistry } from "../pipeline/connectors";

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

type FactDeclarations = Readonly<Record<string, Pick<FactDeclaration, "alsoChecks" | "emptyMeansAll">>>;

function conditionMatch(condition: GridCondition, field = condition.field) {
  const jsonpath = `$.${field}`;

  if (GRID_PRESENCE_OPERATORS.has(condition.operator)) {
    return { jsonpath, operator: condition.operator };
  }
  if (GRID_LIST_OPERATORS.has(condition.operator)) {
    return { jsonpath, operator: condition.operator, values: condition.value as unknown[] };
  }
  return { jsonpath, operator: condition.operator, value: condition.value };
}

/** The fact a `derived.<name>` row is on, or undefined for an argument row. */
function factOf(condition: GridCondition, facts: FactDeclarations) {
  const name = condition.field.startsWith("derived.") ? condition.field.slice("derived.".length) : null;
  return name !== null && Object.hasOwn(facts, name) ? facts[name] : undefined;
}

/** The rules one condition row compiles to: usually one, more for an alsoChecks or emptyMeansAll fact. */
function conditionRules(condition: GridCondition, index: number, facts: FactDeclarations) {
  const fact = factOf(condition, facts);
  const allows = condition.effect === "ALLOW";
  const base = { phase: "request" as const, effect: GRID_POLICY_EFFECT[condition.effect] };
  const reason = `Grid condition ${index + 1}: ${condition.field} ${condition.operator}`;
  const fields = [condition.field, ...(fact?.alsoChecks ? [`derived.${fact.alsoChecks}`] : [])];
  const narrowed = (field: string) => ({ jsonpath: `$.${field}`, operator: "not_equals" as const, value: "" });

  if (allows) {
    // One rule: every field matches, and none is the unnarrowed "".
    return [
      {
        id: `condition-${index + 1}`,
        ...base,
        match: [
          ...fields.map((field) => conditionMatch(condition, field)),
          ...(fact?.emptyMeansAll ? fields.map(narrowed) : []),
        ],
        reason,
      },
    ];
  }
  // Block or Ask: any field matching is enough, and so is an unnarrowed call.
  return [
    ...fields.map((field, n) => ({
      id: n === 0 ? `condition-${index + 1}` : `condition-${index + 1}-${field.slice("derived.".length)}`,
      ...base,
      match: [conditionMatch(condition, field)],
      reason,
    })),
    ...(fact?.emptyMeansAll
      ? [
          {
            id: `condition-${index + 1}-unnarrowed`,
            ...base,
            match: [{ jsonpath: `$.${condition.field}`, operator: "equals" as const, value: "" }],
            reason: `${reason} (the call is not narrowed, so it can reach any value)`,
          },
        ]
      : []),
  ];
}

/**
 * Compiles a cell. `facts` are its action's fact declarations, from the connector registry by
 * default; a row on a fact declared alsoChecks or emptyMeansAll compiles to more than one match.
 */
export function compileGridCell(
  cell: GridCell,
  facts: FactDeclarations = connectorRegistry.findAction(cell.actionId)?.facts ?? {},
): CompiledGridPolicy {
  const agentLabel = cell.agentKey === GRID_ANY_AGENT ? "every agent" : `agent ${cell.agentKey}`;

  const document: CompiledGridPolicy = {
    policy_id: gridPolicyIdentifier(cell.agentKey, cell.actionId),
    schema_version: GRID_SCHEMA_VERSION,
    name: `Grid: ${cell.actionId} for ${agentLabel}`,
    scope: { tenant_id: cell.tenantId, agent_id: cell.agentKey, tool_id: cell.actionId },
    default_effect: GRID_POLICY_EFFECT[cell.effect],
    rules: cell.conditions.flatMap((condition, index) => conditionRules(condition, index, facts)),
    metadata: { source: "grid" },
  };

  // The grid schema should only produce valid documents; this catches a drift between the two.
  policyDocumentSchema.parse(document);
  return document;
}
