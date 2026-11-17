// The permission grid's data types: a cell's effect and its condition rows. Shared by the gateway
// (which validates and compiles cells into policy documents) and the web UI (which edits them).
import { z } from "zod";

import { isValidDomainEntry } from "./domains.js";

export const GRID_EFFECTS = ["ALLOW", "ASK", "BLOCK"] as const;

export const gridEffectSchema = z.enum(GRID_EFFECTS);

export type GridEffect = z.infer<typeof gridEffectSchema>;

/** The agentKey of a grid row that applies to every agent of the tenant. */
export const GRID_ANY_AGENT = "*";

/** How a grid effect reads as a policy effect. */
export const GRID_POLICY_EFFECT = {
  ALLOW: "allow",
  ASK: "require_approval",
  BLOCK: "deny",
} as const satisfies Record<GridEffect, "allow" | "require_approval" | "deny">;

// The operators a grid condition may use. A subset of the policy DSL: no regex (internal only),
// no URL or length checks, nothing an end user would have to write an expression for.
export const gridConditionOperatorSchema = z.enum([
  "equals",
  "not_equals",
  "in",
  "not_in",
  "contains",
  "contains_any",
  "prefix",
  "suffix",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
  "exists",
  "not_exists",
  "any_domain_in",
  "any_domain_not_in",
]);

export type GridConditionOperator = z.infer<typeof gridConditionOperatorSchema>;

/** Operators whose value is a non-empty list (compiled to the policy condition's `values`). */
export const GRID_LIST_OPERATORS: ReadonlySet<GridConditionOperator> = new Set([
  "in",
  "not_in",
  "contains_any",
  "any_domain_in",
  "any_domain_not_in",
]);

/** Operators that take no value. */
export const GRID_PRESENCE_OPERATORS: ReadonlySet<GridConditionOperator> = new Set(["exists", "not_exists"]);

const NUMERIC_OPERATORS: ReadonlySet<GridConditionOperator> = new Set([
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
]);

const STRING_OPERATORS: ReadonlySet<GridConditionOperator> = new Set(["prefix", "suffix"]);

// `args.<name>`: a top-level argument of the action (a property of its args JSON Schema; the
// gateway checks the name against the action). `derived.<name>`: a fact the gateway derives from
// the validated arguments, such as derived.external_recipients.
export const GRID_CONDITION_FIELD = /^(args|derived)\.[A-Za-z_][A-Za-z0-9_]{0,63}$/;

const scalarSchema = z.union([z.string().max(1024), z.number().finite(), z.boolean()]);

export const gridConditionSchema = z
  .object({
    field: z
      .string()
      .regex(GRID_CONDITION_FIELD, "field must be args.<argument> or derived.<fact>, e.g. derived.external_recipients"),
    operator: gridConditionOperatorSchema,
    value: z.union([scalarSchema, z.array(scalarSchema).max(100)]).optional(),
    // What happens to a request this condition matches.
    effect: gridEffectSchema,
  })
  .strict()
  .superRefine((condition, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ["value"] });
    const { operator, value } = condition;

    if (GRID_PRESENCE_OPERATORS.has(operator)) {
      if (value !== undefined) issue(`operator ${operator} takes no value`);
      return;
    }

    if (GRID_LIST_OPERATORS.has(operator)) {
      if (!Array.isArray(value) || value.length === 0) {
        issue(`operator ${operator} needs a non-empty list of values`);
      } else if (
        (operator === "any_domain_in" || operator === "any_domain_not_in") &&
        value.some((entry) => !isValidDomainEntry(entry))
      ) {
        issue(`operator ${operator} needs domains or email addresses`);
      }
      return;
    }

    if (value === undefined || Array.isArray(value)) {
      issue(`operator ${operator} needs a single value`);
    } else if (NUMERIC_OPERATORS.has(operator) && typeof value !== "number") {
      issue(`operator ${operator} needs a number`);
    } else if (STRING_OPERATORS.has(operator) && typeof value !== "string") {
      issue(`operator ${operator} needs a string`);
    }
  });

export type GridCondition = z.infer<typeof gridConditionSchema>;

export const gridConditionsSchema = z.array(gridConditionSchema).max(25);

// ---- Condition fields --------------------------------------------------------------------------
//
// Every field the condition builder offers has a kind, and each kind allows a few operators with
// one value shape. The gateway accepts only these combinations, so a saved row is always one the
// builder can show in words and edit again. Anything else (presence checks, a domain operator on a
// subject, a number compared as text) is refused even though the policy DSL could express it.

export const GRID_FIELD_KINDS = ["boolean", "number", "text", "domains"] as const;

export type GridFieldKind = (typeof GRID_FIELD_KINDS)[number];

/** The operators each kind of field allows, in the order the builder lists them. */
export const GRID_KIND_OPERATORS = {
  boolean: ["equals"],
  number: ["greater_than", "greater_than_or_equal", "less_than", "less_than_or_equal", "equals"],
  text: ["contains", "contains_any", "equals", "prefix", "suffix"],
  domains: ["any_domain_not_in", "any_domain_in"],
} as const satisfies Record<GridFieldKind, readonly GridConditionOperator[]>;

/** One field a condition row may test, e.g. derived.external_recipients. */
export interface GridConditionField {
  /** args.<argument> or derived.<fact>. */
  field: string;
  kind: GridFieldKind;
  /** How the field reads in a sentence: "Subject", "Any recipient is outside my organization". */
  label: string;
  /** For a boolean field: how it reads when it is false ("Every recipient is in my organization"). */
  falseLabel?: string;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/**
 * Why `condition` does not fit a field of `kind`, or null when it does. The condition has already
 * passed gridConditionSchema (so list operators have lists, domains are domains).
 */
export function gridConditionKindProblem(condition: GridCondition, kind: GridFieldKind): string | null {
  const operators: readonly GridConditionOperator[] = GRID_KIND_OPERATORS[kind];
  if (!operators.includes(condition.operator)) {
    return `operator ${condition.operator} does not apply to this field (use ${operators.join(", ")})`;
  }
  const { value } = condition;
  switch (kind) {
    case "boolean":
      return typeof value === "boolean" ? null : "needs true or false";
    case "number":
      return typeof value === "number" && value >= 0 ? null : "needs a number of 0 or more";
    case "text":
      if (condition.operator === "contains_any") {
        return Array.isArray(value) && value.every(isText) ? null : "needs a list of non-empty text";
      }
      return isText(value) ? null : "needs non-empty text";
    case "domains":
      return null;
  }
}
