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
  // in / not_in compare the whole value, so "only these repositories" cannot match a lookalike
  // ("acme/web-evil" is not "acme/web"), which contains_any would.
  text: ["contains", "contains_any", "equals", "prefix", "suffix", "in", "not_in"],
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
  /** For a text field whose values have a canonical form, such as a repository (see GRID_VALUE_FORMATS). */
  format?: GridValueFormat;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** The text operators whose value is a list. */
const TEXT_LIST_OPERATORS: ReadonlySet<GridConditionOperator> = new Set(["contains_any", "in", "not_in"]);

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
      if (TEXT_LIST_OPERATORS.has(condition.operator)) {
        return Array.isArray(value) && value.every(isText) ? null : "needs a list of non-empty text";
      }
      return isText(value) ? null : "needs non-empty text";
    case "domains":
      return null;
  }
}

// ---- Value formats -----------------------------------------------------------------------------
//
// Some text facts are derived in a canonical form, such as a repository's lowercased owner/name. A
// condition on one must use that form too: the engine compares text exactly, so "Acme/Web" or
// "acme/web/" would never match, and a Block row written that way would silently let the call
// through. The gateway refuses such values; the builder writes them in canonical form.

// "upper_case" and "lower_case" are for facts derived in one case and compared as is, such as a Linear
// team key ("SEC") or a workflow state type ("completed").
export const GRID_VALUE_FORMATS = ["repository", "upper_case", "lower_case"] as const;

export type GridValueFormat = (typeof GRID_VALUE_FORMATS)[number];

// GitHub's rules, lowercased: an owner is 1-39 letters, digits and single hyphens; a repository name
// is 1-100 of [a-z0-9._-] and never "." or "..".
const REPOSITORY_NAME = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/;

/** Whether `value` is a repository in canonical form: lowercase owner/name, e.g. "acme/web". */
export function isRepositoryName(value: string): boolean {
  return REPOSITORY_NAME.test(value);
}

/**
 * A repository as typed ("Acme/Web", " acme/web/ ", "acme/web.git", "https://github.com/acme/web")
 * in canonical form ("acme/web"). The result may still not be a repository; check isRepositoryName.
 */
export function normalizeRepositoryName(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .toLowerCase();
}

// Operators that compare the whole value, so each value must be a whole repository.
const WHOLE_VALUE_OPERATORS: ReadonlySet<GridConditionOperator> = new Set(["equals", "in", "not_in"]);

/**
 * Why `condition`'s value is not in `format`'s canonical form, or null when it is. Prefix, suffix and
 * contains rows may hold part of a name ("acme/"), but still lowercase, as the fact is.
 */
export function gridConditionFormatProblem(condition: GridCondition, format: GridValueFormat): string | null {
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  if (format === "upper_case" || format === "lower_case") {
    for (const value of values) {
      if (typeof value !== "string") continue;
      const canonical = format === "upper_case" ? value.toUpperCase() : value.toLowerCase();
      if (value !== canonical) {
        const which = format === "upper_case" ? "upper case" : "lower case";
        return `needs ${which} text, as this field is compared in ${which} ("${canonical}")`;
      }
    }
    return null;
  }
  for (const value of values) {
    if (typeof value !== "string") continue;
    const canonical = normalizeRepositoryName(value);
    if (WHOLE_VALUE_OPERATORS.has(condition.operator)) {
      if (value !== canonical || !isRepositoryName(value)) {
        const hint = isRepositoryName(canonical) ? ` (write "${canonical}")` : "";
        return `needs repositories as lowercase owner/name, e.g. "acme/web"; "${value}" is not one${hint}`;
      }
    } else if (value !== value.toLowerCase()) {
      return `needs lowercase text, as repositories are compared in lowercase ("${value.toLowerCase()}")`;
    }
  }
  return null;
}
