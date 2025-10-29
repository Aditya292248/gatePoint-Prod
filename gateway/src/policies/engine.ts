import { JSONPath } from "jsonpath-plus";
import { Prisma, ApprovalKind, ApprovalStatus } from "@prisma/client";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

import { prisma } from "../prisma";
import {
  AppliedRedaction,
  PolicyDocument,
  PolicyEffect,
  PolicyRule,
  PolicyRuleMatchCondition,
  policyDocumentSchema,
} from "./types";

interface LoadedPolicy {
  dbId: string;
  tenantId: string;
  agentId: string | null;
  toolId: string | null;
  version: number;
  identifier: string;
  name: string;
  defaultEffect: "allow" | "deny" | "require_approval";
  ruleSet: PolicyDocument["rules"];
  document: PolicyDocument;
}

interface PolicyEvaluationContext {
  tenantId: string;
  agentId: string;
  toolId: string;
  phase: "request" | "response";
  payload: Record<string, unknown>;
}

interface EvaluationResult {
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
  return JSONPath({ path: condition.jsonpath, json: payload, wrap: true }) as unknown[];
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
  if (process.env.DEBUG_POLICIES === "true" || condition.jsonpath?.includes("action") || condition.jsonpath?.includes("environment")) {
    console.log(`[PolicyEngine] Condition check: JSONPath="${condition.jsonpath}", Operator="${condition.operator}", Value=${JSON.stringify(condition.value)}`);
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
        (value) => typeof value === "string" && typeof condition.value === "string" && value.startsWith(condition.value),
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

      try {
        const regex = new RegExp(pattern, flags);
        return values.some((value) => typeof value === "string" && regex.test(value));
      } catch {
        return false;
      }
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
      console.log(`[PolicyEngine] Rule ${rule.id}: Skipping - phase mismatch (rule: ${rule.phase}, context: ${context.phase})`);
    }
    return undefined;
  }

  // Debug: Log rule evaluation start
  if (process.env.DEBUG_POLICIES === "true" || rule.match.some(c => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))) {
    console.log(`[PolicyEngine] Evaluating rule: ${rule.id} (${policy.identifier})`);
    console.log(`[PolicyEngine] Rule effect: ${rule.effect}, Phase: ${rule.phase}`);
    console.log(`[PolicyEngine] Match conditions: ${rule.match.length}`);
  }

  const matches = rule.match.every((condition) => {
    const result = matchesCondition(condition, context.payload);
    if (process.env.DEBUG_POLICIES === "true" || condition.jsonpath?.includes("action") || condition.jsonpath?.includes("environment")) {
      console.log(`[PolicyEngine] Condition ${condition.jsonpath} ${condition.operator} ${JSON.stringify(condition.value)}: ${result ? "✓ MATCH" : "✗ NO MATCH"}`);
    }
    return result;
  });

  if (!matches) {
    if (process.env.DEBUG_POLICIES === "true" || rule.match.some(c => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))) {
      console.log(`[PolicyEngine] Rule ${rule.id}: No match - not all conditions satisfied`);
    }
    return undefined;
  }

  if (process.env.DEBUG_POLICIES === "true" || rule.match.some(c => c.jsonpath?.includes("action") || c.jsonpath?.includes("environment"))) {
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

/**
 * Load system policies that are built into the Gateway.
 * These policies are always active and apply to all tenants/agents/tools.
 * System policies are loaded first and have the highest priority.
 */
function loadSystemPolicies(): LoadedPolicy[] {
  const results: LoadedPolicy[] = [];

  try {
    // Get the directory of this file
    // In ESM, use import.meta.url; in CommonJS, use __dirname
    let policyDir: string;
    if (typeof import.meta !== "undefined" && import.meta.url) {
      policyDir = dirname(fileURLToPath(import.meta.url));
    } else {
      // For CommonJS or fallback
      // @ts-ignore - __dirname exists in CommonJS
      policyDir = typeof __dirname !== "undefined" ? __dirname : process.cwd();
    }
    
    const systemPolicyPath = join(policyDir, "system-allow.json");
    const systemPolicyJson = readFileSync(systemPolicyPath, "utf-8");
    const systemPolicyDoc = JSON.parse(systemPolicyJson);
    
    // Validate against schema
    const validated = policyDocumentSchema.parse(systemPolicyDoc);
    const { policy_id, name, default_effect, rules } = validated;
    
    // Create a LoadedPolicy for the system policy
    // System policies are identified by having dbId starting with "system-"
    results.push({
      dbId: `system-${policy_id}`,
      tenantId: "*", // System policies apply to all tenants
      agentId: null, // System policies apply to all agents
      toolId: null, // System policies apply to all tools
      version: 1, // System policies always version 1
      identifier: policy_id,
      name: name,
      defaultEffect: default_effect,
      ruleSet: rules,
      document: validated,
    });
  } catch (error) {
    console.error("Failed to load system policies", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return results;
}

export async function loadActivePolicies(
  tenantId: string,
  agentId: string,
  toolId: string,
): Promise<LoadedPolicy[]> {
  // System policies are always loaded first and have highest priority
  // They apply to all tenants/agents/tools
  const systemPolicies = loadSystemPolicies();

  // Load tenant-specific policies from database
  const policies = await prisma.policy.findMany({
    where: {
      tenantId,
      isEnabled: true,
      AND: [
        { OR: [{ agentId: null }, { agentId }] },
        { OR: [{ toolId: null }, { toolId }] },
      ],
    },
    orderBy: [{ createdAt: "desc" }],
  });

  const results: LoadedPolicy[] = [...systemPolicies]; // Start with system policies

  for (const policy of policies) {
    try {
      const validated = policyDocumentSchema.parse(policy.policyJson as unknown);
      const { policy_id, name, default_effect, rules } = validated;
      results.push({
        dbId: policy.id,
        tenantId: policy.tenantId,
        agentId: policy.agentId ?? null,
        toolId: policy.toolId ?? null,
        version: policy.version,
        identifier: policy.policyIdentifier || policy_id,
        name: policy.name || name,
        defaultEffect: default_effect,
        ruleSet: rules,
        document: validated,
      });
    } catch (error) {
      console.error("Failed to parse policy document", {
        policyId: policy.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Sort by specificity: system policies first, then by agent/tool specificity
  return results.sort((a, b) => {
    // System policies (starting with "system-") always come first
    const aIsSystem = a.dbId.startsWith("system-");
    const bIsSystem = b.dbId.startsWith("system-");
    if (aIsSystem && !bIsSystem) return -1;
    if (!aIsSystem && bIsSystem) return 1;
    
    // For non-system policies or both system, use standard specificity comparison
    return comparePolicySpecificity(a, b);
  });
}

export function evaluatePolicies(
  policies: LoadedPolicy[],
  context: PolicyEvaluationContext,
): EvaluationResult {
  // Start with no decision - we'll build it up from policies
  // If no policies match any rules, we'll apply the most specific policy's default effect
  let decision: EvaluationResult["decision"] | null = null;
  const redactions: AppliedRedaction[] = [];

  if (process.env.DEBUG_POLICIES === "true") {
    console.log(`[PolicyEngine] Evaluating ${policies.length} policy(ies) for tool_id="${context.toolId}", phase="${context.phase}"`);
  }

  for (const policy of policies) {
    if (process.env.DEBUG_POLICIES === "true") {
      console.log(`[PolicyEngine] Processing policy: ${policy.identifier} (${policy.ruleSet.length} rules, default: ${policy.defaultEffect})`);
    }
    
    let matched = false;

    for (const rule of policy.ruleSet) {
      const outcome = evaluateRule(rule, policy, context);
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
      }
    }
  }

  // If no policy rules matched, default to DENY (security-first approach)
  if (!decision) {
    decision = { 
      effect: "deny", 
      reason: "No matching policy rules found - default deny for security" 
    };
  }

  if (process.env.DEBUG_POLICIES === "true") {
    console.log(`[PolicyEngine] Final decision: ${decision.effect.toUpperCase()}${decision.reason ? ` - ${decision.reason}` : ""}`);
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

export function applyRedactionsToPayload(
  target: Record<string, unknown>,
  redactions: AppliedRedaction[],
): void {
  for (const redaction of redactions) {
    try {
      const matches = JSONPath({
        path: redaction.jsonpath,
        json: target,
        resultType: "all",
        wrap: true,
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
