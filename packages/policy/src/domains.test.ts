// The any_domain_in / any_domain_not_in operators: a rule on a multi-recipient field matches when ANY
// recipient's domain is (or is not) in the list, after normalizing case, display names and punycode.
import { describe, expect, it } from "vitest";

import { evaluatePolicies, toLoadedPolicies } from "./engine.js";
import { policyDocumentSchema } from "./types.js";

// $.recipients.* reads to, cc and bcc in one condition.
function policyWith(operator: "any_domain_in" | "any_domain_not_in", values: string[], effect: string) {
  return {
    policy_id: `p-${operator}`,
    schema_version: "1",
    name: operator,
    scope: { tenant_id: "tenant-1", surface: "connector" },
    default_effect: "allow",
    rules: [{ id: "recipients", match: [{ jsonpath: "$.recipients.*", operator, values }], effect }],
  };
}

function decide(policyJson: unknown, recipients: Record<string, unknown>) {
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId: null,
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson,
    },
  ]);
  expect(policies[0].invalidReason).toBeUndefined();

  return evaluatePolicies(policies, {
    tenantId: "tenant-1",
    agentId: "agent-1",
    toolId: "gmail.send",
    surface: "connector",
    phase: "request",
    payload: { recipients },
  }).decision.effect;
}

// "Only within @acme.com": ask whenever any recipient is outside acme.com.
const onlyAcme = policyWith("any_domain_not_in", ["acme.com"], "require_approval");

describe("any_domain_not_in (allowlist: ask if any recipient is outside it)", () => {
  it.each([
    ["all recipients internal", { to: ["a@acme.com"], cc: ["b@acme.com"] }, "allow"],
    ["internal To + external CC", { to: ["a@acme.com"], cc: ["x@evil.com"] }, "require_approval"],
    // Negative case: an internal CC cannot hide an external To.
    [
      "external To + internal CC (an internal CC cannot hide an external To)",
      { to: ["x@evil.com"], cc: ["a@acme.com"] },
      "require_approval",
    ],
    ["one external among many internal To", { to: ["a@acme.com", "b@acme.com", "x@evil.com"] }, "require_approval"],
    ["external BCC only", { to: ["a@acme.com"], bcc: ["x@evil.com"] }, "require_approval"],
    ["a single string instead of an array", { to: "x@evil.com" }, "require_approval"],
    ["a header-style list in one string", { to: "a@acme.com, Mallory <x@evil.com>" }, "require_approval"],
    ["display name with quotes", { to: ['"Bob" <bob@acme.com>'] }, "allow"],
    ["display name without quotes", { to: ["Bob Smith <bob@acme.com>"] }, "allow"],
    ["display name that looks like an internal address", { to: ['"bob@acme.com" <x@evil.com>'] }, "require_approval"],
    ["comma inside a quoted display name", { to: ['"Smith, Bob" <bob@acme.com>'] }, "allow"],
    ["comment after the address", { to: ["bob@acme.com (Bob)"] }, "allow"],
    ["uppercase address", { to: ["BOB@ACME.COM"], cc: ["Alice@Acme.Com"] }, "allow"],
    ["trailing dot on the domain", { to: ["bob@acme.com."] }, "allow"],
    ["bare domains and @domains", { to: ["acme.com", "@acme.com"] }, "allow"],
    ["empty strings are ignored", { to: ["", "a@acme.com"], cc: [""] }, "allow"],
    ["no recipients at all", { to: [] }, "allow"],
    ["a subdomain is a different domain", { to: ["a@mail.acme.com"] }, "require_approval"],
    ["a lookalike suffix is a different domain", { to: ["a@evilacme.com"] }, "require_approval"],
    ["an unparseable recipient counts as outside", { to: ["x@evil.com/acme.com"] }, "require_approval"],
    ["a non-string recipient counts as outside", { to: [{ email: "a@acme.com" }] }, "require_approval"],
  ])("%s -> %s", (_label, recipients, expected) => {
    expect(decide(onlyAcme, recipients)).toBe(expected);
  });

  it.each([
    ["a Unicode list entry matches a punycode recipient", ["bücher.de"], "x@xn--bcher-kva.de"],
    ["a punycode list entry matches a Unicode recipient", ["xn--bcher-kva.de"], "X@BÜCHER.de"],
    ["full-width dots are normalized", ["acme.com"], "x@acme。com"],
    ["an address as a list entry means its domain", ["someone@ACME.com"], "x@acme.com"],
  ])("%s", (_label, values, recipient) => {
    const policy = policyWith("any_domain_not_in", values, "require_approval");
    expect(decide(policy, { to: [recipient] })).toBe("allow");
  });
});

// Blocklist: deny if any recipient is at evil.com.
const blockEvil = policyWith("any_domain_in", ["evil.com"], "deny");

describe("any_domain_in (blocklist: deny if any recipient is in it)", () => {
  it.each([
    ["internal To + blocked CC", { to: ["a@acme.com"], cc: ["x@evil.com"] }, "deny"],
    ["blocked To + internal CC", { to: ["x@evil.com"], cc: ["a@acme.com"] }, "deny"],
    ["blocked address in a display name form, uppercase", { to: ['"X" <X@EVIL.COM>'] }, "deny"],
    ["blocked address hidden behind an internal-looking display name", { to: ['"a@acme.com" <x@evil.com>'] }, "deny"],
    ["no blocked recipients", { to: ["a@acme.com"], cc: ["b@other.org"] }, "allow"],
    ["empty strings are ignored", { to: [""] }, "allow"],
  ])("%s -> %s", (_label, recipients, expected) => {
    expect(decide(blockEvil, recipients)).toBe(expected);
  });
});

describe("in / not_in are unchanged", () => {
  // not_in compares each jsonpath result as a whole; on an array field that is the whole array.
  // That is why any_domain_not_in exists. Kept as is for existing policies.
  it("not_in on an array field compares the whole array, so it still matches", () => {
    const policy = {
      ...onlyAcme,
      rules: [
        {
          id: "legacy-not-in",
          match: [{ jsonpath: "$.recipients.to", operator: "not_in", values: ["x@evil.com"] }],
          effect: "deny",
        },
      ],
    };
    expect(decide(policy, { to: ["x@evil.com"] })).toBe("deny");
  });

  it("not_in with [*] requires every element to be outside the list", () => {
    const policy = {
      ...onlyAcme,
      rules: [
        {
          id: "legacy-not-in",
          match: [{ jsonpath: "$.recipients.to[*]", operator: "not_in", values: ["a@acme.com"] }],
          effect: "deny",
        },
      ],
    };
    expect(decide(policy, { to: ["a@acme.com", "x@evil.com"] })).toBe("allow");
  });
});

describe("any_domain_* schema validation", () => {
  const withValues = (values: unknown) => ({
    ...onlyAcme,
    rules: [{ id: "r", match: [{ jsonpath: "$.to", operator: "any_domain_not_in", values }], effect: "deny" }],
  });

  it.each([[["acme.com"]], [["@acme.com"]], [["bob@acme.com"]], [["bücher.de", "xn--bcher-kva.de"]]])(
    "accepts %j",
    (values) => {
      expect(policyDocumentSchema.safeParse(withValues(values)).success).toBe(true);
    },
  );

  it.each([[[]], [[""]], [["acme.com/x"]], [[42]], [["not a domain"]]])("rejects %j", (values) => {
    expect(policyDocumentSchema.safeParse(withValues(values)).success).toBe(false);
  });

  it("requires values", () => {
    const policy = {
      ...onlyAcme,
      rules: [{ id: "r", match: [{ jsonpath: "$.to", operator: "any_domain_in" }], effect: "deny" }],
    };
    expect(policyDocumentSchema.safeParse(policy).success).toBe(false);
  });
});
