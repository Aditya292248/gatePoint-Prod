// Compiles one permission-grid cell into the policy document the engine evaluates.
//
// A cell (agentKey x actionId) becomes the policy grid:<agentKey>:<actionId>, scoped to that agent
// ("*" for every agent) and that action. The cell's effect is the policy's default_effect and each
// condition row is a request-phase rule. Because the engine takes the default only from the most
// specific applicable policy while matched rules combine across all of them, an agent's own cell
// overrides the "*" cell's effect, and the conditions of both still apply.
//
// Two kinds of fact change how a row compiles (see FactDeclaration in @gatepoint/connectors):
// - alsoChecks: a row on a move's source folder holds for the folder it moves into too.
// - emptyMeansAll: the fact is "" when the call is not narrowed (a search of every project), and such
//   a call can reach any value.
// How depends on whether the row is stricter than its cell's own effect:
// - stricter (a Block row, or an Ask row in an Allow cell): it widens. One rule per fact, either one
//   matching is enough, plus a rule matching "": a block on SEC also blocks searching everywhere.
// - not stricter (an Allow row, or an Ask row in a Block cell, an exception to the cell): it narrows.
//   One rule needing every fact to match and none to be "": allowing ENG, or asking before ENG in a
//   Block cell, says nothing about searching everywhere, which keeps the cell's effect.
// Within the cell this only ever makes a decision stricter than the row read alone. A "*" cell's
// widened Ask row also applies over an agent's own Block cell, as the "*" row's own matches already do.
//
// A person row (an admin's setting for one person on all of their agents) becomes the ADMIN policy
// person:<userId>:<actionId>, and a member's own restrict-only setting the SELF policy
// self:<userId>:<actionId>. Both are scoped to every agent; the person lives on the policy row
// (Policy.userId, Policy.layer), set by savePolicyVersion, so the document itself is unchanged.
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
  /**
   * Set for a cell about one person (agentKey is then "*"): an admin's person row (layer ADMIN) or
   * the person's own setting (layer SELF).
   */
  person?: { userId: string; layer: "ADMIN" | "SELF" };
}

/** A policy document as written (before schema defaults are filled in). */
export type CompiledGridPolicy = z.input<typeof policyDocumentSchema>;

export function gridPolicyIdentifier(agentKey: string, actionId: string): string {
  return `grid:${agentKey}:${actionId}`;
}

export function isGridPolicyIdentifier(policyIdentifier: string): boolean {
  return policyIdentifier.startsWith("grid:");
}

/** An admin's person row: person:<userId>:<actionId>. */
export function personPolicyIdentifier(userId: string, actionId: string): string {
  return `person:${userId}:${actionId}`;
}

/** A member's own (self layer) setting: self:<userId>:<actionId>. */
export function selfPolicyIdentifier(userId: string, actionId: string): string {
  return `self:${userId}:${actionId}`;
}

/** Whether a policy id belongs to a person row or a self setting (the grid's, never hand-written). */
export function isPersonLayerPolicyIdentifier(policyIdentifier: string): boolean {
  return policyIdentifier.startsWith("person:") || policyIdentifier.startsWith("self:");
}

/** The policy a cell compiles to. */
export function cellPolicyIdentifier(cell: Pick<GridCell, "agentKey" | "actionId" | "person">): string {
  if (!cell.person) return gridPolicyIdentifier(cell.agentKey, cell.actionId);
  return cell.person.layer === "SELF"
    ? selfPolicyIdentifier(cell.person.userId, cell.actionId)
    : personPolicyIdentifier(cell.person.userId, cell.actionId);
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

const STRICTNESS: Readonly<Record<GridEffect, number>> = { ALLOW: 0, ASK: 1, BLOCK: 2 };

/** The rules one condition row compiles to: usually one, more for an alsoChecks or emptyMeansAll fact. */
function conditionRules(condition: GridCondition, index: number, facts: FactDeclarations, cellEffect: GridEffect) {
  const fact = factOf(condition, facts);
  // A Block row can only ever tighten; any other row widens only when it is stricter than the cell.
  const widens = condition.effect === "BLOCK" || STRICTNESS[condition.effect] > STRICTNESS[cellEffect];
  const base = { phase: "request" as const, effect: GRID_POLICY_EFFECT[condition.effect] };
  const reason = `Grid condition ${index + 1}: ${condition.field} ${condition.operator}`;
  const fields = [condition.field, ...(fact?.alsoChecks ? [`derived.${fact.alsoChecks}`] : [])];
  const narrowed = (field: string) => ({ jsonpath: `$.${field}`, operator: "not_equals" as const, value: "" });

  if (!widens) {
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
  // Stricter than the cell: any field matching is enough, and so is an unnarrowed call.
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
            reason: `${reason} (or the call names none, e.g. a search of everything)`,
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
  const agentLabel = cell.person
    ? cell.person.layer === "SELF"
      ? `person ${cell.person.userId} (their own setting)`
      : `person ${cell.person.userId}`
    : cell.agentKey === GRID_ANY_AGENT
      ? "every agent"
      : `agent ${cell.agentKey}`;
  if (cell.person && cell.agentKey !== GRID_ANY_AGENT) {
    throw new Error("A person's cell applies to all of their agents (agentKey must be *).");
  }

  const document: CompiledGridPolicy = {
    policy_id: cellPolicyIdentifier(cell),
    schema_version: GRID_SCHEMA_VERSION,
    name: `Grid: ${cell.actionId} for ${agentLabel}`,
    scope: { tenant_id: cell.tenantId, agent_id: cell.agentKey, tool_id: cell.actionId },
    default_effect: GRID_POLICY_EFFECT[cell.effect],
    rules: cell.conditions.flatMap((condition, index) => conditionRules(condition, index, facts, cell.effect)),
    metadata: cell.person ? { source: "grid", layer: cell.person.layer.toLowerCase() } : { source: "grid" },
  };

  // The grid schema should only produce valid documents; this catches a drift between the two.
  policyDocumentSchema.parse(document);
  return document;
}
