import { describe, expect, it } from "vitest";

import { evaluatePolicies, toLoadedPolicies, type LoadedPolicy, type StoredPolicyRow } from "./engine";
import { policyDocumentSchema } from "./types";

function row(id: string, policyJson: unknown): StoredPolicyRow {
  return {
    id,
    tenantId: "tenant-1",
    agentId: null,
    toolId: null,
    version: 1,
    policyIdentifier: id,
    name: id,
    policyJson,
  };
}

function doc(policyId: string, defaultEffect: "allow" | "deny", rules: unknown[] = []) {
  return {
    policy_id: policyId,
    schema_version: "1",
    name: policyId,
    scope: { tenant_id: "tenant-1" },
    default_effect: defaultEffect,
    rules,
  };
}

const denyDeleteRule = {
  id: "no-delete",
  match: [{ jsonpath: "$.action", operator: "regex", value: "^delete" }],
  effect: "deny",
};

function evaluate(policies: LoadedPolicy[], payload: Record<string, unknown>) {
  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId: "tool-1",
    phase: "request",
    payload,
  });
}

describe("policy engine fails closed", () => {
  it("denies when any loaded policy is invalid, even next to an allow-default policy", () => {
    const policies = toLoadedPolicies([
      row("allow-all", doc("allow-all", "allow")),
      row("broken-deny", { policy_id: "broken-deny", default_effect: "deny" }),
    ]);

    expect(policies).toHaveLength(2);
    const result = evaluate(policies, { action: "read" });

    expect(result.decision.effect).toBe("deny");
    expect(result.decision.reason).toBe("policy_invalid:broken-deny");
  });

  it("denies when a deny rule's regex does not compile at evaluation time", () => {
    const [policy] = toLoadedPolicies([row("allow-all", doc("allow-all", "allow"))]);
    const withBadRegex: LoadedPolicy = {
      ...policy,
      ruleSet: [
        {
          id: "bad-regex",
          phase: "request",
          match: [{ jsonpath: "$.action", operator: "regex", value: "([" }],
          effect: "deny",
          redactions: [],
        },
      ],
    };

    const result = evaluate([withBadRegex], { action: "read" });

    expect(result.decision.effect).toBe("deny");
    expect(result.decision.reason).toBe("regex_invalid:bad-regex");
  });

  it("schema rejects a regex pattern that does not compile", () => {
    const parsed = policyDocumentSchema.safeParse(
      doc("p", "allow", [{ ...denyDeleteRule, match: [{ jsonpath: "$.action", operator: "regex", value: "([" }] }]),
    );

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0].message).toMatch(/regex pattern does not compile/);
  });

  it("schema rejects invalid regex flags", () => {
    const parsed = policyDocumentSchema.safeParse(
      doc("p", "allow", [{ ...denyDeleteRule, match: [{ jsonpath: "$.action", operator: "regex", value: "a", flags: "zz" }] }]),
    );

    expect(parsed.success).toBe(false);
  });
});

describe("policy engine with valid policies", () => {
  const policies = toLoadedPolicies([row("guard", doc("guard", "allow", [denyDeleteRule]))]);

  it("allows via the allow default when no rule matches", () => {
    const result = evaluate(policies, { action: "read" });

    expect(result.decision.effect).toBe("allow");
    expect(policies[0].invalidReason).toBeUndefined();
  });

  it("denies when a valid deny rule matches", () => {
    const result = evaluate(policies, { action: "delete_bucket" });

    expect(result.decision.effect).toBe("deny");
    expect(result.decision.rule?.id).toBe("no-delete");
  });

  it("denies by default when there are no policies", () => {
    expect(evaluate([], { action: "read" }).decision.effect).toBe("deny");
  });
});
