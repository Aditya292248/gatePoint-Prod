import { z } from "zod";

import { isValidDomainEntry } from "./domains.js";

export const policyEffectSchema = z.enum(["allow", "deny", "require_approval", "redact"]);

export type PolicyEffect = z.infer<typeof policyEffectSchema>;

export const policyPhaseSchema = z.enum(["request", "response", "both"]);

export type PolicyPhase = z.infer<typeof policyPhaseSchema>;

export const policyRuleOperatorSchema = z.enum([
  "equals",
  "not_equals",
  "in",
  "not_in",
  "prefix",
  "suffix",
  "regex",
  "exists",
  "not_exists",
  "greater_than",
  "greater_than_or_equal",
  "less_than",
  "less_than_or_equal",
  "length_greater_than",
  "length_less_than",
  "contains",
  "contains_any",
  "hostname_in",
  // Recipient-domain checks: match when ANY email or domain in the field is (or is not) in `values`.
  "any_domain_in",
  "any_domain_not_in",
]);

export type PolicyRuleOperator = z.infer<typeof policyRuleOperatorSchema>;

// Simple paths only: $.a.b, $.a.*, $.a[0], $.a[*], $['key'], $["key"].
// Rejects filter/script expressions, deep scan ($..) and other jsonpath-plus extensions.
const SIMPLE_JSONPATH = /^\$(?:\.[A-Za-z0-9_-]+|\.\*|\[\d+\]|\[\*\]|\['[^'\\\]()@?`]*'\]|\["[^"\\\]()@?`]*"\])*$/;

const jsonPathSchema = z
  .string()
  .min(1)
  .regex(SIMPLE_JSONPATH, "jsonpath must be a simple path like $.a.b, $.a[0], $.a[*] or $['key']");

const policyRuleMatchConditionSchema = z
  .object({
    jsonpath: jsonPathSchema,
    operator: policyRuleOperatorSchema,
    value: z.unknown().optional(),
    values: z.array(z.unknown()).optional(),
    flags: z.string().max(6).optional(),
  })
  .superRefine((val, ctx) => {
    const needsValue = new Set<PolicyRuleOperator>([
      "equals",
      "not_equals",
      "prefix",
      "suffix",
      "regex",
      "greater_than",
      "greater_than_or_equal",
      "less_than",
      "less_than_or_equal",
      "length_greater_than",
      "length_less_than",
      "contains",
      "hostname_in",
    ]);

    const needsValues = new Set<PolicyRuleOperator>([
      "in",
      "not_in",
      "contains_any",
      "any_domain_in",
      "any_domain_not_in",
    ]);

    if (needsValue.has(val.operator) && typeof val.value === "undefined") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `operator ${val.operator} requires a value`,
        path: ["value"],
      });
    }

    if (needsValues.has(val.operator) && (!Array.isArray(val.values) || val.values.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `operator ${val.operator} requires a non-empty values array`,
        path: ["values"],
      });
    }

    if (
      (val.operator === "any_domain_in" || val.operator === "any_domain_not_in") &&
      Array.isArray(val.values) &&
      val.values.some((entry) => !isValidDomainEntry(entry))
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `operator ${val.operator} requires values that are domains or email addresses`,
        path: ["values"],
      });
    }

    if (val.operator === "regex" && typeof val.value !== "string") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "regex operator requires a string pattern value",
        path: ["value"],
      });
    }

    if (val.operator === "regex" && typeof val.value === "string") {
      try {
        new RegExp(val.value, val.flags ?? "");
      } catch (error) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `regex pattern does not compile: ${error instanceof Error ? error.message : String(error)}`,
          path: ["value"],
        });
      }
    }
  });

const policyRuleRedactionSchema = z.object({
  jsonpath: jsonPathSchema,
  replacement: z.unknown().optional(),
});

export const policyRuleSchema = z
  .object({
    id: z.string().min(1).max(128),
    description: z.string().max(512).optional(),
    phase: policyPhaseSchema.default("request"),
    match: z.array(policyRuleMatchConditionSchema).min(1),
    effect: policyEffectSchema,
    reason: z.string().max(512).optional(),
    redactions: z.array(policyRuleRedactionSchema).default([]),
  })
  .superRefine((val, ctx) => {
    if (val.effect === "redact" && val.phase === "request") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "redact effect can only be used in response phase",
        path: ["effect"],
      });
    }

    if (val.effect !== "redact" && val.redactions.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "redactions may only be provided when effect is redact",
        path: ["redactions"],
      });
    }
  });

// Which kind of call a policy governs. "legacy" policies apply only to /v1/call; "connector"
// policies (compiled from the permission grid) apply only to connector actions. Neither affects the other.
export const policySurfaceSchema = z.enum(["legacy", "connector"]);

export type PolicySurface = z.infer<typeof policySurfaceSchema>;

const policyScopeSchema = z.object({
  tenant_id: z.string().min(1),
  surface: policySurfaceSchema.default("legacy"),
  agent_id: z.string().min(1).or(z.literal("*")).default("*"),
  tool_id: z.string().min(1).or(z.literal("*")).default("*"),
});

export const policyDocumentSchema = z
  .object({
    policy_id: z.string().min(1),
    schema_version: z.string().min(1),
    name: z.string().min(1).max(256),
    description: z.string().max(2048).optional(),
    scope: policyScopeSchema,
    default_effect: z.enum(["allow", "deny", "require_approval"]),
    rules: z.array(policyRuleSchema).default([]),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

export type PolicyRule = z.infer<typeof policyRuleSchema>;
export type PolicyDocument = z.infer<typeof policyDocumentSchema>;
export type PolicyRuleMatchCondition = z.infer<typeof policyRuleMatchConditionSchema>;
export type PolicyRuleRedaction = z.infer<typeof policyRuleRedactionSchema>;

export interface AppliedRedaction {
  policyId: string;
  policyIdentifier: string;
  policyVersion: number;
  ruleId: string;
  jsonpath: string;
  replacement: unknown;
}
