import { afterEach, describe, expect, it } from "vitest";

import {
  applyRedactionsToPayload,
  evaluatePolicies,
  toLoadedPolicies,
  type LoadedPolicy,
  type StoredPolicyRow,
} from "./engine.js";
import { policyDocumentSchema } from "./types.js";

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
      doc("p", "allow", [
        { ...denyDeleteRule, match: [{ jsonpath: "$.action", operator: "regex", value: "a", flags: "zz" }] },
      ]),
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

describe("policy jsonpath safety", () => {
  // Escapes the vm sandbox when jsonpath-plus script evaluation is enabled.
  const scriptPath = "$.items[?(@.constructor.constructor('globalThis.__gatepointPwned = true')())]";
  const globals = globalThis as { __gatepointPwned?: unknown };

  afterEach(() => {
    delete globals.__gatepointPwned;
  });

  it.each(["$.items[?(@.x)]", "$..[?(@.x)]", "$.items[(@.length-1)]", "$..secret", "$.items[`x`]", scriptPath])(
    "schema rejects non-simple jsonpath %s in match and redaction",
    (jsonpath) => {
      const matchDoc = doc("p", "allow", [{ ...denyDeleteRule, match: [{ jsonpath, operator: "exists" }] }]);
      const redactDoc = doc("p", "allow", [
        {
          id: "r",
          phase: "response",
          match: [{ jsonpath: "$.action", operator: "exists" }],
          effect: "redact",
          redactions: [{ jsonpath }],
        },
      ]);

      expect(policyDocumentSchema.safeParse(matchDoc).success).toBe(false);
      expect(policyDocumentSchema.safeParse(redactDoc).success).toBe(false);
    },
  );

  it.each(["$.a.b", "$.a[0]", "$.a[*]", "$.meta.*", "$['key']", "$.args.headers['user-agent']", "$.body[*].field"])(
    "schema accepts simple jsonpath %s",
    (jsonpath) => {
      const parsed = policyDocumentSchema.safeParse(
        doc("p", "allow", [{ ...denyDeleteRule, match: [{ jsonpath, operator: "exists" }] }]),
      );

      expect(parsed.success).toBe(true);
    },
  );

  it.each([
    ["a sandbox-escape script", scriptPath],
    ["a plain filter", "$.items[?(@.x)]"],
  ])("does not evaluate %s jsonpath in a hand-built policy and denies instead", (_label, jsonpath) => {
    const [policy] = toLoadedPolicies([row("allow-all", doc("allow-all", "allow"))]);
    const withScriptPath: LoadedPolicy = {
      ...policy,
      ruleSet: [
        {
          id: "script-path",
          phase: "request",
          match: [{ jsonpath, operator: "exists" }],
          effect: "allow",
          redactions: [],
        },
      ],
    };

    const result = evaluate([withScriptPath], { items: [{ x: 1 }] });

    expect(globals.__gatepointPwned).toBeUndefined();
    expect(result.decision.effect).toBe("deny");
    expect(result.decision.reason).toBe("jsonpath_invalid:script-path");
  });

  it("does not execute a script jsonpath during redaction", () => {
    const payload = { items: [{ x: 1 }] };

    applyRedactionsToPayload(payload, [
      { policyId: "p", policyIdentifier: "p", policyVersion: 1, ruleId: "r", jsonpath: scriptPath, replacement: "[X]" },
    ]);

    expect(globals.__gatepointPwned).toBeUndefined();
    expect(payload).toEqual({ items: [{ x: 1 }] });
  });

  it("still matches simple and wildcard paths", () => {
    const policies = toLoadedPolicies([
      row(
        "guard",
        doc("guard", "allow", [
          {
            id: "no-admin-items",
            match: [{ jsonpath: "$.items[*].role", operator: "equals", value: "admin" }],
            effect: "deny",
          },
        ]),
      ),
    ]);

    expect(policies[0].invalidReason).toBeUndefined();
    expect(evaluate(policies, { items: [{ role: "user" }, { role: "admin" }] }).decision.effect).toBe("deny");
    expect(evaluate(policies, { items: [{ role: "user" }] }).decision.effect).toBe("allow");
  });

  it("still redacts simple and wildcard paths", () => {
    const payload = { user: { ssn: "123" }, items: [{ token: "a" }, { token: "b" }] };

    applyRedactionsToPayload(payload, [
      {
        policyId: "p",
        policyIdentifier: "p",
        policyVersion: 1,
        ruleId: "r",
        jsonpath: "$.user.ssn",
        replacement: "[X]",
      },
      {
        policyId: "p",
        policyIdentifier: "p",
        policyVersion: 1,
        ruleId: "r",
        jsonpath: "$.items[*].token",
        replacement: "[X]",
      },
    ]);

    expect(payload).toEqual({ user: { ssn: "[X]" }, items: [{ token: "[X]" }, { token: "[X]" }] });
  });
});

describe("comparison operators", () => {
  // Whether a deny rule with one condition on $.v matches the payload { v }.
  function matches(operator: string, value: unknown, v: unknown): boolean {
    const policies = toLoadedPolicies([
      row("p", doc("p", "allow", [{ id: "r", match: [{ jsonpath: "$.v", operator, value }], effect: "deny" }])),
    ]);
    return evaluate(policies, { v }).decision.effect === "deny";
  }

  it.each([
    ["greater_than", 10, 11, true],
    ["greater_than", 10, 10, false],
    ["greater_than", "10", "11", true],
    ["greater_than", 10, " ", false],
    ["greater_than", 10, "abc", false],
    ["greater_than", "x", 11, false],
    ["greater_than", 10, [20], false],
    ["greater_than_or_equal", 10, 10, true],
    ["greater_than_or_equal", 10, 9, false],
    ["less_than", 10, 9, true],
    ["less_than", 10, 10, false],
    ["less_than", 10, true, false],
    ["less_than_or_equal", 10, 10, true],
    ["less_than_or_equal", 10, 11, false],
    ["length_greater_than", 2, "abc", true],
    ["length_greater_than", 3, "abc", false],
    ["length_greater_than", "2", "abc", true],
    ["length_greater_than", "x", "abc", false],
    ["length_greater_than", 0, 123, false],
    ["length_greater_than", 1, ["a", "b"], true],
    ["length_less_than", 4, "abc", true],
    ["length_less_than", 3, "abc", false],
    ["hostname_in", "acme.com", "https://acme.com/x", true],
    ["hostname_in", ["evil.com", "acme.com"], "https://acme.com/x", true],
    ["hostname_in", "acme.com", "https://sub.acme.com/x", false],
    ["hostname_in", "acme.com", "acme.com", false],
    ["hostname_in", "acme.com", 7, false],
  ])("%s %j against %j: %s", (operator, value, v, expected) => {
    expect(matches(operator, value, v)).toBe(expected);
  });
});
