import { JSONPath } from "jsonpath-plus";

import {
  AppliedRedaction,
  PolicyDocument,
  PolicyEffect,
  PolicyRule,
  PolicyRuleMatchCondition,
  policyDocumentSchema,
} from "./types.js";
import { UNRECOGNIZED, domainSet, recipientDomains } from "./domains.js";

/**
 * Who set a policy. "admin" policies are the workspace's rules. "self" policies are a member's own
 * restrictions: they are evaluated as a separate layer and the stricter of the two layers wins, so a
 * self policy can make a call stricter but never looser (see evaluatePolicies).
 */
export type PolicyLayer = "admin" | "self";

/**
 * Which layer decided a call: the workspace default ("*" for every person and agent), an admin's
 * setting for the person, an admin's setting for the agent, or the person's own (self) setting.
 */
export type DecisionLayer = "default" | "person" | "agent" | "self";

type DecisionEffect = "allow" | "deny" | "require_approval";

export interface LoadedPolicy {
  dbId: string;
  tenantId: string;
  agentId: string | null;
  /** The person (portal user) the policy applies to, on any of their agents; null for everyone. */
  userId: string | null;
  layer: PolicyLayer;
  toolId: string | null;
  version: number;
  identifier: string;
  name: string;
  defaultEffect: DecisionEffect;
  ruleSet: PolicyDocument["rules"];
  document: PolicyDocument | null;
  // Set when the stored policyJson failed validation; evaluation then fails closed.
  invalidReason?: string;
}

export interface StoredPolicyRow {
  id: string;
  tenantId: string;
  agentId: string | null;
  /** Policy.userId; missing or null applies to every person. */
  userId?: string | null;
  /** Policy.layer ("ADMIN" | "SELF"); missing means ADMIN. */
  layer?: string | null;
  toolId: string | null;
  version: number;
  policyIdentifier: string;
  name: string;
  policyJson: unknown;
}

export interface PolicyEvaluationContext {
  tenantId: string;
  agentId: string;
  /**
   * The person the agent acts for. Person-scoped policies (an admin's person row, the person's own
   * self layer) apply only when it is given and matches.
   */
  userId?: string;
  toolId: string;
  phase: "request" | "response";
  payload: Record<string, unknown>;
}

export interface EvaluationResult {
  decision: {
    effect: DecisionEffect;
    reason?: string;
    policy?: LoadedPolicy;
    rule?: PolicyRule;
    /** The layer of the policy that decided; undefined when no policy did (nothing applies). */
    layer?: DecisionLayer;
  };
  redactions: AppliedRedaction[];
}

const EFFECT_PRIORITY: Record<DecisionEffect, number> = {
  allow: 0,
  require_approval: 1,
  deny: 2,
};

class InvalidRegexError extends Error {}
class InvalidJsonPathError extends Error {}

const ensureArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

function toNumber(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return undefined;
}

// Whether any value and the condition's value are both numbers (or numeric strings) that `compare` holds for.
function compareNumbers(values: unknown[], expected: unknown, compare: (value: number, target: number) => boolean) {
  return values.some((value) => {
    const numeric = toNumber(value);
    const target = toNumber(expected);
    return numeric !== undefined && target !== undefined && compare(numeric, target);
  });
}

// Whether any value is a string or array whose length `compare` holds for against the condition's value.
function compareLengths(values: unknown[], expected: unknown, compare: (length: number, target: number) => boolean) {
  const target = toNumber(expected);
  return (
    target !== undefined &&
    values.some((value) => (typeof value === "string" || Array.isArray(value)) && compare(value.length, target))
  );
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
  if (typeof value !== "string") return null;
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
}

// DEBUG_POLICIES=true logs each policy, rule and condition the engine evaluates. The message is built
// only when it is logged.
function debugLog(message: () => string): void {
  if (process.env.DEBUG_POLICIES === "true") console.log(`[PolicyEngine] ${message()}`);
}

function matchesCondition(condition: PolicyRuleMatchCondition, payload: Record<string, unknown>): boolean {
  const values = getValues(condition, payload);

  debugLog(
    () =>
      `Condition check: JSONPath="${condition.jsonpath}", Operator="${condition.operator}", Value=${JSON.stringify(condition.value)}`,
  );
  debugLog(() => `Extracted values: ${JSON.stringify(values)}`);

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
        if (typeof condition.value === "string" && typeof value === "string") return value.includes(condition.value);
        return Array.isArray(value) && value.includes(condition.value);
      });
    case "contains_any": {
      const checks = ensureArray(condition.values ?? []);
      return values.some((value) => {
        if (typeof value === "string") {
          return checks.some((needle) => typeof needle === "string" && value.includes(needle));
        }
        return Array.isArray(value) && checks.some((needle) => value.includes(needle));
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
      return compareNumbers(values, condition.value, (value, target) => value > target);
    case "greater_than_or_equal":
      return compareNumbers(values, condition.value, (value, target) => value >= target);
    case "less_than":
      return compareNumbers(values, condition.value, (value, target) => value < target);
    case "less_than_or_equal":
      return compareNumbers(values, condition.value, (value, target) => value <= target);
    case "length_greater_than":
      return compareLengths(values, condition.value, (length, target) => length > target);
    case "length_less_than":
      return compareLengths(values, condition.value, (length, target) => length < target);
    case "hostname_in":
      return values.some((value) => {
        const hostname = hostnameFromValue(value);
        return Boolean(hostname) && ensureArray(condition.value).some((candidate) => candidate === hostname);
      });
    case "any_domain_in": {
      const listed = domainSet(condition.values);
      return recipientDomains(values).some((domain) => domain !== UNRECOGNIZED && listed.has(domain));
    }
    case "any_domain_not_in": {
      // One recipient outside the list is enough: an internal CC cannot hide an external To.
      const listed = domainSet(condition.values);
      return recipientDomains(values).some((domain) => domain === UNRECOGNIZED || !listed.has(domain));
    }
    default:
      return false;
  }
}

function evaluateRule(
  rule: PolicyRule,
  policy: LoadedPolicy,
  context: PolicyEvaluationContext,
): { effect: PolicyEffect; reason?: string; redactions?: AppliedRedaction[] } | undefined {
  if (rule.phase !== "both" && rule.phase !== context.phase) {
    debugLog(() => `Rule ${rule.id}: Skipping - phase mismatch (rule: ${rule.phase}, context: ${context.phase})`);
    return undefined;
  }

  debugLog(() => `Evaluating rule: ${rule.id} (${policy.identifier})`);
  debugLog(() => `Rule effect: ${rule.effect}, Phase: ${rule.phase}`);
  debugLog(() => `Match conditions: ${rule.match.length}`);

  const matches = rule.match.every((condition) => {
    const result = matchesCondition(condition, context.payload);
    debugLog(
      () =>
        `Condition ${condition.jsonpath} ${condition.operator} ${JSON.stringify(condition.value)}: ${result ? "✓ MATCH" : "✗ NO MATCH"}`,
    );
    return result;
  });

  if (!matches) {
    debugLog(() => `Rule ${rule.id}: No match - not all conditions satisfied`);
    return undefined;
  }

  debugLog(() => `✓ Rule ${rule.id} MATCHED! Effect: ${rule.effect}`);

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

// Within a layer: an agent's own policy beats a person's, which beats one for everyone; then a
// tool's own beats one for every tool; then the higher version.
function comparePolicySpecificity(a: LoadedPolicy, b: LoadedPolicy): number {
  return (
    Number(Boolean(b.agentId)) - Number(Boolean(a.agentId)) ||
    Number(Boolean(b.userId)) - Number(Boolean(a.userId)) ||
    Number(Boolean(b.toolId)) - Number(Boolean(a.toolId)) ||
    b.version - a.version
  );
}

// Pure parse step: invalid documents are kept as marked entries, never skipped.
export function toLoadedPolicies(rows: StoredPolicyRow[]): LoadedPolicy[] {
  const results: LoadedPolicy[] = rows.map((row) => {
    const base = {
      dbId: row.id,
      tenantId: row.tenantId,
      agentId: row.agentId ?? null,
      userId: row.userId ?? null,
      layer: row.layer?.toLowerCase() === "self" ? ("self" as const) : ("admin" as const),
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

  return results.sort(comparePolicySpecificity);
}

type CallScope = Pick<PolicyEvaluationContext, "tenantId" | "agentId" | "userId" | "toolId">;

// A policy applies to a call when its tenant matches and its agent/person/tool are either the call's
// or "*" (null). A person-scoped policy never applies to a call made for nobody in particular.
function appliesToCall(policy: LoadedPolicy, context: CallScope): boolean {
  return (
    policy.tenantId === context.tenantId &&
    (policy.agentId === null || policy.agentId === context.agentId) &&
    (policy.userId === null || (context.userId !== undefined && policy.userId === context.userId)) &&
    (policy.toolId === null || policy.toolId === context.toolId)
  );
}

// The single policy whose default_effect is used when no rule matched: agent+tool > agent+* >
// *+tool > *+*, then the higher version. Remaining ties go to the stricter default.
function mostSpecificPolicy(policies: LoadedPolicy[]): LoadedPolicy {
  return policies.reduce((best, policy) => {
    const order = comparePolicySpecificity(policy, best);
    return order < 0 || (order === 0 && isStricter(policy.defaultEffect, best.defaultEffect)) ? policy : best;
  });
}

/** Which layer a policy speaks for when it decides. */
export function decisionLayerOf(policy: LoadedPolicy): DecisionLayer {
  if (policy.layer === "self") return "self";
  if (policy.agentId !== null) return "agent";
  if (policy.userId !== null) return "person";
  return "default";
}

/** Whether `candidate` is stricter than `current` (deny > require_approval > allow). */
function isStricter(candidate: DecisionEffect, current: DecisionEffect): boolean {
  return EFFECT_PRIORITY[candidate] > EFFECT_PRIORITY[current];
}

// How policies combine (see README "Evaluation"):
// 1. Only policies for this tenant, agent, person and tool take part.
// 2. The admin layer and the self layer are evaluated separately, each as follows:
//    a. Matched rules from all of the layer's policies combine: deny > require_approval > allow.
//       Redactions accumulate.
//    b. If no rule matched, the request phase uses the default_effect of the layer's most specific
//       policy only (agent > person > everyone). The response phase has no default: without a
//       matching rule the response passes (with redactions).
//    c. Invalid policies, regexes and jsonpaths deny.
// 3. No admin policy means deny. No self policy means the self layer restricts nothing.
// 4. The stricter of the two layers decides; on a tie the admin layer does (so an Ask both layers
//    impose is the admin's Ask, which a reviewer decides). A self policy can therefore never let
//    through what the admin layer would not, whatever it says.
export function evaluatePolicies(policies: LoadedPolicy[], context: PolicyEvaluationContext): EvaluationResult {
  const applicable = policies.filter((policy) => appliesToCall(policy, context));
  const admin = evaluateLayer(
    applicable.filter((policy) => policy.layer === "admin"),
    policies.length,
    context,
  );
  const selfPolicies = applicable.filter((policy) => policy.layer === "self");
  if (selfPolicies.length === 0) return admin;

  const self = evaluateLayer(selfPolicies, policies.length, context);
  const decision = isStricter(self.decision.effect, admin.decision.effect) ? self.decision : admin.decision;
  return { decision, redactions: [...admin.redactions, ...self.redactions] };
}

function evaluateLayer(
  applicable: LoadedPolicy[],
  totalPolicies: number,
  context: PolicyEvaluationContext,
): EvaluationResult {
  const result = evaluateLayerPolicies(applicable, totalPolicies, context);
  const { policy } = result.decision;
  return policy ? { ...result, decision: { ...result.decision, layer: decisionLayerOf(policy) } } : result;
}

function evaluateLayerPolicies(
  applicable: LoadedPolicy[],
  totalPolicies: number,
  context: PolicyEvaluationContext,
): EvaluationResult {
  let decision: EvaluationResult["decision"] | null = null;
  const redactions: AppliedRedaction[] = [];

  const invalidPolicies = applicable.filter((policy) => policy.invalidReason !== undefined);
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

  debugLog(
    () =>
      `Evaluating ${applicable.length} of ${totalPolicies} policy(ies) for tool_id="${context.toolId}", phase="${context.phase}"`,
  );

  if (applicable.length === 0) {
    return {
      decision: {
        effect: "deny",
        reason: "No policy applies to this agent and tool - default deny",
      },
      redactions: [],
    };
  }

  for (const policy of applicable) {
    debugLog(
      () =>
        `Processing policy: ${policy.identifier} (${policy.ruleSet.length} rules, default: ${policy.defaultEffect})`,
    );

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
      if (!outcome) continue;

      // A redact rule adds redactions but does not decide the effect.
      if (outcome.effect === "redact") {
        redactions.push(...(outcome.redactions ?? []));
        continue;
      }

      const effect = outcome.effect;
      const reason = outcome.reason ?? `Policy ${policy.identifier} rule ${rule.id} triggered`;

      if (!decision || isStricter(effect, decision.effect)) {
        decision = { effect, reason, policy, rule };
      }
      if (effect === "deny") return { decision, redactions };
    }
  }

  if (!decision) {
    if (context.phase === "response") {
      decision = { effect: "allow", reason: "No response rule matched; defaults apply to requests only" };
    } else {
      const policy = mostSpecificPolicy(applicable);
      decision = {
        effect: policy.defaultEffect,
        reason: `Default policy effect (${policy.defaultEffect}) for ${policy.identifier}`,
        policy,
        rule: undefined,
      };
    }
  }

  debugLog(() => `Final decision: ${decision.effect.toUpperCase()}${decision.reason ? ` - ${decision.reason}` : ""}`);

  return { decision, redactions };
}

export interface RequestPolicySummary {
  /** The request-phase effect when no rule matches (deny when no policy applies or one is invalid). */
  defaultEffect: DecisionEffect;
  /** The policy that default comes from; undefined when none applies. */
  policy?: LoadedPolicy;
  /**
   * True when every request is denied whatever its arguments: no applicable policy, an invalid
   * one, or a deny default with no request rule that could allow or ask. The MCP server hides
   * such actions; evaluatePolicies still decides every call.
   */
  hardBlocked: boolean;
  /**
   * The effects request rules can lead to other than the default, from every applicable policy
   * (rules combine across policies at evaluation), strictest first. Empty when nothing applies.
   */
  exceptions: DecisionEffect[];
}

const EXCEPTION_ORDER = ["deny", "require_approval", "allow"] as const;

const DENY_EVERYTHING: RequestPolicySummary = { defaultEffect: "deny", hardBlocked: true, exceptions: [] };

// One layer's summary: no applicable policy, or an invalid one, denies everything.
function summarizeLayer(applicable: LoadedPolicy[]): RequestPolicySummary {
  if (applicable.length === 0 || applicable.some((policy) => policy.invalidReason !== undefined)) {
    return DENY_EVERYTHING;
  }
  const policy = mostSpecificPolicy(applicable);
  const ruleEffects = new Set(
    applicable.flatMap((candidate) =>
      candidate.ruleSet.filter((rule) => rule.phase !== "response").map((rule) => rule.effect),
    ),
  );
  const exceptions = EXCEPTION_ORDER.filter((effect) => effect !== policy.defaultEffect && ruleEffects.has(effect));
  const escapable = applicable.some((candidate) =>
    candidate.ruleSet.some(
      (rule) => rule.phase !== "response" && (rule.effect === "allow" || rule.effect === "require_approval"),
    ),
  );
  const hardBlocked = policy.defaultEffect === "deny" && !escapable;
  return { defaultEffect: policy.defaultEffect, policy, hardBlocked, exceptions: hardBlocked ? [] : exceptions };
}

/** The effects a layer can end in: its default and its exceptions. */
const outcomesOf = (summary: RequestPolicySummary): DecisionEffect[] => [summary.defaultEffect, ...summary.exceptions];

// What evaluatePolicies would do for a tool before seeing any payload: the default effect and
// whether any request can get past a deny default (a rule that allows or asks may match). With a
// self layer, the two layers combine as evaluatePolicies combines them: the stricter one wins.
export function summarizeRequestPolicies(
  policies: LoadedPolicy[],
  context: Omit<PolicyEvaluationContext, "phase" | "payload">,
): RequestPolicySummary {
  const applicable = policies.filter((policy) => appliesToCall(policy, context));
  const admin = summarizeLayer(applicable.filter((policy) => policy.layer === "admin"));
  const selfPolicies = applicable.filter((policy) => policy.layer === "self");
  if (selfPolicies.length === 0 || admin.hardBlocked) return admin;

  const self = summarizeLayer(selfPolicies);
  if (self.hardBlocked) return self;
  const winner = isStricter(self.defaultEffect, admin.defaultEffect) ? self : admin;
  // Every pairing of an admin outcome with a self outcome, each resolved strictest-wins.
  const outcomes = new Set<DecisionEffect>();
  for (const adminEffect of outcomesOf(admin)) {
    for (const selfEffect of outcomesOf(self)) {
      outcomes.add(isStricter(selfEffect, adminEffect) ? selfEffect : adminEffect);
    }
  }
  return {
    defaultEffect: winner.defaultEffect,
    policy: winner.policy,
    hardBlocked: false,
    exceptions: EXCEPTION_ORDER.filter((effect) => effect !== winner.defaultEffect && outcomes.has(effect)),
  };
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
        if (!match || typeof match !== "object") continue;
        const candidate = match as { parent?: Record<string, unknown>; parentProperty?: string | number };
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
