import { JSONPath } from "jsonpath-plus";
import { Prisma, ApprovalKind, ApprovalStatus } from "@prisma/client";

import { prisma } from "../prisma";
import {
  AppliedRedaction,
  PolicyDocument,
  PolicyEffect,
  PolicyRule,
  PolicyRuleMatchCondition,
  policyDocumentSchema,
} from "./types";

export interface LoadedPolicy {
  dbId: string;
  tenantId: string;
  agentId: string | null;
  toolId: string | null;
  version: number;
  identifier: string;
  name: string;
  defaultEffect: "allow" | "deny" | "require_approval";
  ruleSet: PolicyDocument["rules"];
  document: PolicyDocument | null;
  // Set when the stored policyJson failed validation; evaluation then fails closed.
  invalidReason?: string;
}

export interface StoredPolicyRow {
  id: string;
  tenantId: string;
  agentId: string | null;
  toolId: string | null;
  version: number;
  policyIdentifier: string;
  name: string;
  policyJson: unknown;
}

export interface PolicyEvaluationContext {
  tenantId: string;
  agentId: string;
  toolId: string;
  phase: "request" | "response";
  payload: Record<string, unknown>;
}

export interface EvaluationResult {
  decision: {
    effect: "allow" | "deny" | "require_approval";
    reason?: string;
    policy?: LoadedPolicy;
    rule?: PolicyRule;
  };
  redactions: AppliedRedaction[];
}

const EFFECT_PRIORITY: Record<"allow" | "deny" | "require_approval", number> = {
  allow: 0,
  require_approval: 1,
  deny: 2,
};

class InvalidRegexError extends Error {}
class InvalidJsonPathError extends Error {}

function normalizePhase(rule: PolicyRule): ("request" | "response")[] {
  if (rule.phase === "both") {
    return ["request", "response"];
  }

  return [rule.phase];
}

function ensureArray(value: unknown): unknown[] {
  if (Array.isArray(value)) {
    return value;
  }

  return [value];
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return value;
  }

  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }

  return undefined;
}

function getValues(condition: PolicyRuleMatchCondition, payload: Record<string, unknown>): unknown[] {
  try {
    // eval: false stops filter/script expressions in policy-supplied paths from running.
    return JSONPath({ path: condition.jsonpath, json: payload, wrap: true, eval: false }) as unknown[];
  } catch (error) {
    throw new InvalidJsonPathError(error instanceof Error ? error.message : String(error));
  }
}

function hostnameFromValue(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  try {
    const url = new URL(value);
    return url.hostname;
  } catch {
    return null;
  }
}

function matchesCondition(condition: PolicyRuleMatchCondition, payload: Record<string, unknown>): boolean {
  const values = getValues(condition, payload);

  // Debug logging for policy evaluation
  if (
    process.env.DEBUG_POLICIES === "true" ||
    condition.jsonpath?.includes("action") ||
    condition.jsonpath?.includes("environment")
  ) {
    console.log(
      `[PolicyEngine] Condition check: JSONPath="${condition.jsonpath}", Operator="${condition.operator}", Value=${JSON.stringify(condition.value)}`,
    );
    console.log(`[PolicyEngine] Extracted values: ${JSON.stringify(values)}`);
  }

  switch (condition.operator) {
    case "exists":
      return values.length > 0 && values.some((value) => value !== undefined && value !== null);
    case "not_exists":
      return values.length === 0 || values.every((value) => value === undefined || value === null);
    case "equals":
      return values.some((value) => value === condition.value);
    case "not_equals":
      return values.every((value) => value !== condition.value);
    case "in":
      return values.some((value) => (condition.values ?? []).includes(value));
    case "not_in":
      return values.every((value) => !(condition.values ?? []).includes(value));
    case "prefix":
      return values.some(
        (value) =>
          typeof value === "string" && typeof condition.value === "string" && value.startsWith(condition.value),
      );
    case "suffix":
      return values.some(
        (value) => typeof value === "string" && typeof condition.value === "string" && value.endsWith(condition.value),
      );
    case "contains":
      return values.some((value) => {
        if (typeof condition.value === "string" && typeof value === "string") {
          return value.includes(condition.value);
        }

        if (Array.isArray(value)) {
          return value.includes(condition.value);
        }

        return false;
      });
    case "contains_any": {
      const checks = ensureArray(condition.values ?? []);
      return values.some((value) => {
        if (typeof value === "string") {
          return checks.some((needle) => typeof needle === "string" && value.includes(needle));
        }

        if (Array.isArray(value)) {
          return checks.some((needle) => value.includes(needle));
        }

        return false;
      });
    }
    case "regex": {
      const pattern = typeof condition.value === "string" ? condition.value : "";
      const flags = condition.flags ?? "";

      let regex: RegExp;
      try {
        regex = new RegExp(pattern, flags);
      } catch (error) {
        throw new InvalidRegexError(error instanceof Error ? error.message : String(error));
      }
      return values.some((value) => typeof value === "string" && regex.test(value));
    }
    case "greater_than":
      return values.some((value) => {
        const numeric = toNumber(value);
        const target = toNumber(condition.value);
        return typeof numeric === "number" && typeof target === "number" && numeric > target;
      });
    case "greater_than_or_equal":
      return values.some((value) => {
        const numeric = toNumber(value);
        const target = toNumber(condition.value);
        return typeof numeric === "number" && typeof target === "number" && numeric >= target;
      });
    case "less_than":
      return values.some((value) => {
        const numeric = toNumber(value);
        const target = toNumber(condition.value);
        return typeof numeric === "number" && typeof target === "number" && numeric < target;
      });
    case "less_than_or_equal":
      return values.some((value) => {
        const numeric = toNumber(value);
        const target = toNumber(condition.value);
        return typeof numeric === "number" && typeof target === "number" && numeric <= target;
      });
    case "length_greater_than":
      return values.some((value) => {
        const target = toNumber(condition.value);
        if (typeof target !== "number") {
          return false;
        }

        if (typeof value === "string" || Array.isArray(value)) {
          return value.length > target;
        }

        return false;
      });
    case "length_less_than":
      return values.some((value) => {
        const target = toNumber(condition.value);
        if (typeof target !== "number") {
          return false;
        }

        if (typeof value === "string" || Array.isArray(value)) {
          return value.length < target;
        }

        return false;
      });
    case "hostname_in":
      return values.some((value) => {
        const hostname = hostnameFromValue(value);
        if (!hostname) {
          return false;
        }

        return ensureArray(condition.value).some((candidate) => candidate === hostname);
      });
    default:
      return false;
  }
}

function evaluateRule(
  rule: PolicyRule,
  policy: LoadedPolicy,
  context: PolicyEvaluationContext,
): { effect: PolicyEffect; reason?: string; redactions?: AppliedRedaction[] } | undefined {
  const phases = normalizePhase(rule);

  if (!phases.includes(context.phase)) {
    if (process.env.DEBUG_POLICIES === "true") {
      console.log(
        `[PolicyEngine] Rule ${rule.id}: Skipping - phase mismatch (rule: ${rule.phase}, context: ${context.phase})`,
      );
    }
    return undefined;
  }

  // Debug: Log rule evaluation start
  if (
    process.env.DEBUG_POLICIES === "true" ||
    rule.match.some((c) => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))
  ) {
    console.log(`[PolicyEngine] Evaluating rule: ${rule.id} (${policy.identifier})`);
    console.log(`[PolicyEngine] Rule effect: ${rule.effect}, Phase: ${rule.phase}`);
    console.log(`[PolicyEngine] Match conditions: ${rule.match.length}`);
  }

  const matches = rule.match.every((condition) => {
    const result = matchesCondition(condition, context.payload);
    if (
      process.env.DEBUG_POLICIES === "true" ||
      condition.jsonpath?.includes("action") ||
      condition.jsonpath?.includes("environment")
    ) {
      console.log(
        `[PolicyEngine] Condition ${condition.jsonpath} ${condition.operator} ${JSON.stringify(condition.value)}: ${result ? "✓ MATCH" : "✗ NO MATCH"}`,
      );
    }
    return result;
  });

  if (!matches) {
    if (
      process.env.DEBUG_POLICIES === "true" ||
      rule.match.some((c) => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))
    ) {
      console.log(`[PolicyEngine] Rule ${rule.id}: No match - not all conditions satisfied`);
    }
    return undefined;
  }

  if (
    process.env.DEBUG_POLICIES === "true" ||
    rule.match.some((c) => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))
  ) {
    console.log(`[PolicyEngine] ✓ Rule ${rule.id} MATCHED! Effect: ${rule.effect}`);
  }

  if (rule.effect === "redact") {
    const redactions: AppliedRedaction[] = (rule.redactions ?? []).map((redaction) => ({
      policyId: policy.dbId,
      policyIdentifier: policy.identifier,
      policyVersion: policy.version,
      ruleId: rule.id,
      jsonpath: redaction.jsonpath,
      replacement: redaction.replacement ?? "[REDACTED]",
    }));

    return { effect: rule.effect, reason: rule.reason, redactions };
  }

  return { effect: rule.effect, reason: rule.reason };
}

function applyDefaultEffect(policy: LoadedPolicy): { effect: PolicyEffect; reason?: string } {
  return {
    effect: policy.defaultEffect,
    reason: `Default policy effect (${policy.defaultEffect}) for ${policy.identifier}`,
  };
}

function comparePolicySpecificity(a: LoadedPolicy, b: LoadedPolicy): number {
  const agentScore = Number(Boolean(b.agentId)) - Number(Boolean(a.agentId));
  if (agentScore !== 0) {
    return agentScore;
  }

  const toolScore = Number(Boolean(b.toolId)) - Number(Boolean(a.toolId));
  if (toolScore !== 0) {
    return toolScore;
  }

  // Higher version takes precedence when specificity is equal
  return b.version - a.version;
}

export async function loadActivePolicies(tenantId: string, agentId: string, toolId: string): Promise<LoadedPolicy[]> {
  // Load tenant-specific policies from database
  // Note: Internal Gateway routes are handled by isInternalGatewayRoute()
  // in utils/security.ts before policy evaluation, so no system policies needed
  const rows = await prisma.policy.findMany({
    where: {
      tenantId,
      isEnabled: true,
      AND: [{ OR: [{ agentId: null }, { agentId }] }, { OR: [{ toolId: null }, { toolId }] }],
    },
    orderBy: [{ createdAt: "desc" }],
  });

  return toLoadedPolicies(rows);
}

// Pure parse step: invalid documents are kept as marked entries, never skipped.
export function toLoadedPolicies(rows: StoredPolicyRow[]): LoadedPolicy[] {
  const results: LoadedPolicy[] = rows.map((row) => {
    const base = {
      dbId: row.id,
      tenantId: row.tenantId,
      agentId: row.agentId ?? null,
      toolId: row.toolId ?? null,
      version: row.version,
    };
    const parsed = policyDocumentSchema.safeParse(row.policyJson);

    if (!parsed.success) {
      return {
        ...base,
        identifier: row.policyIdentifier || row.id,
        name: row.name,
        defaultEffect: "deny",
        ruleSet: [],
        document: null,
        invalidReason: parsed.error.message,
      };
    }

    const { policy_id, name, default_effect, rules } = parsed.data;
    return {
      ...base,
      identifier: row.policyIdentifier || policy_id,
      name: row.name || name,
      defaultEffect: default_effect,
      ruleSet: rules,
      document: parsed.data,
    };
  });

  // Sort by specificity (agent/tool specificity)
  return results.sort((a, b) => comparePolicySpecificity(a, b));
}

export function evaluatePolicies(policies: LoadedPolicy[], context: PolicyEvaluationContext): EvaluationResult {
  // Start with no decision - we'll build it up from policies
  // If no policies match any rules, we'll apply the most specific policy's default effect
  let decision: EvaluationResult["decision"] | null = null;
  const redactions: AppliedRedaction[] = [];
  // Track the most specific policy with default_effect: "allow" in case no rules match
  let mostSpecificAllowPolicy: LoadedPolicy | null = null;

  const invalidPolicies = policies.filter((policy) => policy.invalidReason !== undefined);
  if (invalidPolicies.length > 0) {
    const [first] = invalidPolicies;
    console.error("[PolicyEngine] Denying: stored policy failed validation", {
      tenantId: context.tenantId,
      toolId: context.toolId,
      phase: context.phase,
      invalid: invalidPolicies.map((policy) => ({
        policyId: policy.dbId,
        identifier: policy.identifier,
        version: policy.version,
        error: policy.invalidReason,
      })),
    });
    return {
      decision: { effect: "deny", reason: `policy_invalid:${first.identifier}`, policy: first },
      redactions: [],
    };
  }

  if (process.env.DEBUG_POLICIES === "true") {
    console.log(
      `[PolicyEngine] Evaluating ${policies.length} policy(ies) for tool_id="${context.toolId}", phase="${context.phase}"`,
    );
  }

  for (const policy of policies) {
    if (process.env.DEBUG_POLICIES === "true") {
      console.log(
        `[PolicyEngine] Processing policy: ${policy.identifier} (${policy.ruleSet.length} rules, default: ${policy.defaultEffect})`,
      );
    }

    let matched = false;

    for (const rule of policy.ruleSet) {
      let outcome: ReturnType<typeof evaluateRule>;
      try {
        outcome = evaluateRule(rule, policy, context);
      } catch (error) {
        if (error instanceof InvalidJsonPathError) {
          console.error("[PolicyEngine] Denying: rule has an invalid jsonpath", {
            policyId: policy.dbId,
            identifier: policy.identifier,
            ruleId: rule.id,
            error: error.message,
          });
          return {
            decision: { effect: "deny", reason: `jsonpath_invalid:${rule.id}`, policy, rule },
            redactions: [],
          };
        }
        if (!(error instanceof InvalidRegexError)) {
          throw error;
        }
        console.error("[PolicyEngine] Denying: rule has an invalid regex", {
          policyId: policy.dbId,
          identifier: policy.identifier,
          ruleId: rule.id,
          error: error.message,
        });
        return {
          decision: { effect: "deny", reason: `regex_invalid:${rule.id}`, policy, rule },
          redactions: [],
        };
      }
      if (!outcome) {
        continue;
      }

      matched = true;

      if (outcome.effect === "redact" && outcome.redactions) {
        redactions.push(...outcome.redactions);
        continue;
      }

      const effect = outcome.effect === "redact" ? "allow" : outcome.effect;
      const reason = outcome.reason ?? `Policy ${policy.identifier} rule ${rule.id} triggered`;

      if (!decision || EFFECT_PRIORITY[effect] > EFFECT_PRIORITY[decision.effect]) {
        decision = {
          effect,
          reason,
          policy,
          rule,
        };
      }

      if (effect === "deny") {
        return { decision, redactions };
      }
    }

    if (!matched) {
      const defaultOutcome = applyDefaultEffect(policy);
      const effect = defaultOutcome.effect === "redact" ? "allow" : defaultOutcome.effect;

      if (effect !== "allow") {
        if (!decision || EFFECT_PRIORITY[effect] >= EFFECT_PRIORITY[decision.effect]) {
          decision = {
            effect,
            reason: defaultOutcome.reason,
            policy,
            rule: undefined,
          };

          if (effect === "deny") {
            return { decision, redactions };
          }
        }
      } else {
        // Track policies with default_effect: "allow" for fallback decision
        if (!mostSpecificAllowPolicy) {
          mostSpecificAllowPolicy = policy;
        }
      }
    }
  }

  // If no decision was made, use the most specific policy's default effect, or deny if no policies
  if (!decision) {
    if (mostSpecificAllowPolicy) {
      const defaultOutcome = applyDefaultEffect(mostSpecificAllowPolicy);
      decision = {
        effect: defaultOutcome.effect === "redact" ? "allow" : defaultOutcome.effect,
        reason: defaultOutcome.reason,
        policy: mostSpecificAllowPolicy,
        rule: undefined,
      };
    } else {
      // No policies or all policies had deny defaults - default to deny (security-first)
      decision = {
        effect: "deny",
        reason: "No matching policy rules found and no allow default - default deny for security",
      };
    }
  }

  if (process.env.DEBUG_POLICIES === "true") {
    console.log(
      `[PolicyEngine] Final decision: ${decision.effect.toUpperCase()}${decision.reason ? ` - ${decision.reason}` : ""}`,
    );
  }

  return { decision, redactions };
}

export async function createApprovalRecord(options: {
  tenantId: string;
  agentId: string;
  toolCallId: string;
  toolId: string;
  kind: ApprovalKind;
  args?: Prisma.InputJsonValue;
  result?: Prisma.InputJsonValue;
  reason?: string | null;
}): Promise<void> {
  await prisma.approval.create({
    data: {
      tenantId: options.tenantId,
      agentId: options.agentId,
      toolCallId: options.toolCallId,
      toolId: options.toolId,
      kind: options.kind,
      status: ApprovalStatus.PENDING,
      argsRedacted: options.args ?? Prisma.DbNull,
      resultRedacted: options.result ?? Prisma.DbNull,
      reason: options.reason ?? null,
    },
  });
}

export function applyRedactionsToPayload(target: Record<string, unknown>, redactions: AppliedRedaction[]): void {
  for (const redaction of redactions) {
    try {
      const matches = JSONPath({
        path: redaction.jsonpath,
        json: target,
        resultType: "all",
        wrap: true,
        eval: false,
      }) as unknown[];

      for (const match of matches) {
        if (!match || typeof match !== "object") {
          continue;
        }

        const candidate = match as {
          parent?: Record<string, unknown>;
          parentProperty?: string | number;
        };

        if (
          candidate.parent &&
          (typeof candidate.parentProperty === "string" || typeof candidate.parentProperty === "number")
        ) {
          candidate.parent[candidate.parentProperty] = redaction.replacement ?? "[REDACTED]";
        }
      }
    } catch (error) {
      console.error("Failed to apply redaction", {
        policyId: redaction.policyId,
        ruleId: redaction.ruleId,
        jsonpath: redaction.jsonpath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
