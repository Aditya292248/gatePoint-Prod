// How several policies combine into one decision. Each case lists the policies loaded for a call,
// the call, and the expected effect plus which policy decided it. See README "Evaluation".
import { describe, expect, it } from "vitest";

import {
  evaluatePolicies,
  summarizeRequestPolicies,
  toLoadedPolicies,
  type LoadedPolicy,
  type StoredPolicyRow,
} from "./engine.js";
import type { PolicySurface } from "./types.js";

type Effect = "allow" | "deny" | "require_approval";

const TENANT = "tenant-1";
const AGENT = "chatgpt-priya";
const TOOL = "gmail.send";

interface Scope {
  agent?: string; // omitted = "*" (every agent)
  tool?: string; // omitted = "*" (every tool)
  surface?: PolicySurface; // omitted = "legacy", the schema default
  version?: number;
}

// One stored policy row. The row's agent/tool columns and the document's scope always agree here.
function policy(id: string, defaultEffect: Effect, rules: unknown[] = [], scope: Scope = {}): StoredPolicyRow {
  return {
    id,
    tenantId: TENANT,
    agentId: scope.agent ?? null,
    toolId: scope.tool ?? null,
    version: scope.version ?? 1,
    policyIdentifier: id,
    name: id,
    policyJson: {
      policy_id: id,
      schema_version: "1",
      name: id,
      scope: {
        tenant_id: TENANT,
        agent_id: scope.agent ?? "*",
        tool_id: scope.tool ?? "*",
        ...(scope.surface ? { surface: scope.surface } : {}),
      },
      default_effect: defaultEffect,
      rules,
    },
  };
}

function rule(id: string, effect: Effect | "redact", phase: "request" | "response" = "request") {
  return {
    id,
    phase,
    match: [{ jsonpath: "$.action", operator: "equals", value: "send" }],
    effect,
    ...(effect === "redact" ? { redactions: [{ jsonpath: "$.body" }] } : {}),
  };
}

interface Call {
  surface?: PolicySurface;
  phase?: "request" | "response";
  agent?: string;
  tool?: string;
  payload?: Record<string, unknown>;
}

function evaluate(policies: LoadedPolicy[], call: Call = {}) {
  return evaluatePolicies(policies, {
    tenantId: TENANT,
    agentId: call.agent ?? AGENT,
    toolId: call.tool ?? TOOL,
    surface: call.surface ?? "connector",
    phase: call.phase ?? "request",
    payload: call.payload ?? { action: "send", body: "hello" },
  });
}

const connector = { surface: "connector" as const };
const forPriya = { ...connector, agent: AGENT };

interface Case {
  name: string;
  policies: StoredPolicyRow[];
  call?: Call;
  effect: Effect;
  decidedBy?: string; // policy identifier on the decision; omitted when no policy decided
  reason?: string;
}

const cases: Case[] = [
  // Specific policies override broad defaults.
  {
    name: "wildcard Block + agent-specific Allow, no rules -> allow (the specific default wins)",
    policies: [policy("all-agents-block", "deny", [], connector), policy("priya-allow", "allow", [], forPriya)],
    effect: "allow",
    decidedBy: "priya-allow",
  },
  {
    name: "wildcard Allow + agent-specific Ask, no rules -> require_approval",
    policies: [
      policy("all-agents-allow", "allow", [], connector),
      policy("priya-ask", "require_approval", [], forPriya),
    ],
    effect: "require_approval",
    decidedBy: "priya-ask",
  },
  {
    name: "agent-specific Block + wildcard Allow -> deny (specific can tighten as well as loosen)",
    policies: [policy("all-agents-allow", "allow", [], connector), policy("priya-block", "deny", [], forPriya)],
    effect: "deny",
    decidedBy: "priya-block",
  },
  {
    name: "specificity order: agent+tool beats agent+*, *+tool and *+*",
    policies: [
      policy("any-any", "deny", [], connector),
      policy("any-tool", "deny", [], { ...connector, tool: TOOL }),
      policy("agent-any", "deny", [], forPriya),
      policy("agent-tool", "allow", [], { ...forPriya, tool: TOOL }),
    ],
    effect: "allow",
    decidedBy: "agent-tool",
  },
  {
    name: "specificity order: agent+* beats *+tool",
    policies: [
      policy("any-tool", "deny", [], { ...connector, tool: TOOL }),
      policy("agent-any", "allow", [], forPriya),
    ],
    effect: "allow",
    decidedBy: "agent-any",
  },
  {
    name: "specificity order: *+tool beats *+*",
    policies: [policy("any-any", "deny", [], connector), policy("any-tool", "allow", [], { ...connector, tool: TOOL })],
    effect: "allow",
    decidedBy: "any-tool",
  },
  {
    name: "same specificity: the higher version's default wins",
    policies: [
      policy("old", "deny", [], { ...forPriya, version: 1 }),
      policy("new", "allow", [], { ...forPriya, version: 2 }),
    ],
    effect: "allow",
    decidedBy: "new",
  },
  {
    name: "same specificity and version: the stricter default wins",
    policies: [policy("a-allow", "allow", [], forPriya), policy("b-ask", "require_approval", [], forPriya)],
    effect: "require_approval",
    decidedBy: "b-ask",
  },

  // Matched rules still combine across every applicable policy, broad ones included.
  {
    name: "wildcard policy's matching deny rule + agent-specific Allow default -> deny (rules still combine)",
    policies: [
      policy("all-agents-guard", "allow", [rule("no-send", "deny")], connector),
      policy("priya-allow", "allow", [], forPriya),
    ],
    effect: "deny",
    decidedBy: "all-agents-guard",
  },
  {
    name: "wildcard policy's matching ask rule + agent-specific Allow default -> require_approval",
    policies: [
      policy("all-agents-guard", "allow", [rule("ask-send", "require_approval")], connector),
      policy("priya-allow", "allow", [], forPriya),
    ],
    effect: "require_approval",
    decidedBy: "all-agents-guard",
  },
  {
    name: "matched deny rule beats a matched ask rule in another policy",
    policies: [
      policy("asker", "allow", [rule("ask-send", "require_approval")], forPriya),
      policy("blocker", "allow", [rule("no-send", "deny")], connector),
    ],
    effect: "deny",
    decidedBy: "blocker",
  },
  {
    name: "a matched allow rule decides, so no default is used, not even a broad Block",
    policies: [
      policy("all-agents-block", "deny", [], connector),
      policy("priya-allow-send", "deny", [rule("allow-send", "allow")], forPriya),
    ],
    effect: "allow",
    decidedBy: "priya-allow-send",
  },

  // Defaults apply in the request phase only.
  {
    name: "response phase with an Ask default and no matching rule -> allow, not require_approval",
    policies: [policy("priya-ask", "require_approval", [], forPriya)],
    call: { phase: "response" },
    effect: "allow",
  },
  {
    name: "response phase with a Block default and no matching rule -> allow",
    policies: [policy("priya-block", "deny", [], forPriya)],
    call: { phase: "response" },
    effect: "allow",
  },
  {
    name: "response phase still applies a matching response deny rule",
    policies: [policy("priya", "allow", [rule("no-send-result", "deny", "response")], forPriya)],
    call: { phase: "response" },
    effect: "deny",
    decidedBy: "priya",
  },
  {
    name: "request phase ignores a response-only rule and uses the default",
    policies: [policy("priya", "require_approval", [rule("no-send-result", "deny", "response")], forPriya)],
    effect: "require_approval",
    decidedBy: "priya",
  },

  // Surfaces are separate: legacy policies never affect connector actions, and vice versa.
  {
    name: "a legacy Allow policy does not apply to a connector evaluation -> deny (none applicable)",
    policies: [policy("legacy-allow-all", "allow")],
    call: { surface: "connector" },
    effect: "deny",
    reason: "No connector policy applies to this agent and tool - default deny",
  },
  {
    name: "a legacy deny rule does not affect a connector evaluation",
    policies: [
      policy("legacy-guard", "allow", [rule("no-send", "deny")]),
      policy("priya-allow", "allow", [], forPriya),
    ],
    call: { surface: "connector" },
    effect: "allow",
    decidedBy: "priya-allow",
  },
  {
    name: "a connector Block policy does not affect a legacy evaluation",
    policies: [policy("connector-block", "deny", [], forPriya), policy("legacy-allow-all", "allow")],
    call: { surface: "legacy" },
    effect: "allow",
    decidedBy: "legacy-allow-all",
  },
  {
    name: "a policy without scope.surface is legacy",
    policies: [policy("no-surface", "allow")],
    call: { surface: "legacy" },
    effect: "allow",
    decidedBy: "no-surface",
  },

  // No applicable policy means deny.
  {
    name: "no policies at all -> deny",
    policies: [],
    effect: "deny",
  },
  {
    name: "only policies for another agent or another tool -> deny",
    policies: [
      policy("other-agent", "allow", [], { ...connector, agent: "claude-sam" }),
      policy("other-tool", "allow", [], { ...connector, tool: "gmail.read" }),
    ],
    effect: "deny",
  },

  // Fail closed (unchanged).
  {
    name: "an invalid policy -> deny, even next to an agent-specific Allow",
    policies: [
      policy("priya-allow", "allow", [], forPriya),
      { ...policy("broken", "allow"), policyJson: { policy_id: "broken", default_effect: "allow" } },
    ],
    effect: "deny",
    decidedBy: "broken",
    reason: "policy_invalid:broken",
  },
  {
    name: "an invalid policy denies on every surface, because its surface cannot be read",
    policies: [
      policy("priya-allow", "allow", [], forPriya),
      { ...policy("broken", "allow"), policyJson: { policy_id: "broken" } },
    ],
    call: { surface: "connector" },
    effect: "deny",
    reason: "policy_invalid:broken",
  },
];

describe("policy composition", () => {
  it.each(cases)("$name", ({ policies, call, effect, decidedBy, reason }) => {
    const result = evaluate(toLoadedPolicies(policies), call);

    expect(result.decision.effect).toBe(effect);
    if (decidedBy !== undefined) {
      expect(result.decision.policy?.identifier).toBe(decidedBy);
    }
    if (reason !== undefined) {
      expect(result.decision.reason).toBe(reason);
    }
  });

  it("does not depend on the order policies are passed in", () => {
    const loaded = toLoadedPolicies([
      policy("all-agents-block", "deny", [], connector),
      policy("priya-allow", "allow", [], forPriya),
    ]);

    expect(evaluate([...loaded].reverse()).decision.effect).toBe("allow");
    expect(evaluate(loaded).decision.effect).toBe("allow");
  });

  it("response phase still collects redactions from every applicable policy", () => {
    const loaded = toLoadedPolicies([
      policy("broad", "require_approval", [rule("redact-body", "redact", "response")], connector),
      policy("priya", "require_approval", [rule("redact-body-too", "redact", "response")], forPriya),
    ]);

    const result = evaluate(loaded, { phase: "response" });

    expect(result.decision.effect).toBe("allow");
    expect(result.redactions.map((r) => r.ruleId).sort()).toEqual(["redact-body", "redact-body-too"]);
  });

  it("invalid regex in an applicable policy -> deny (unchanged)", () => {
    const [loaded] = toLoadedPolicies([policy("priya-allow", "allow", [], forPriya)]);
    const withBadRegex: LoadedPolicy = {
      ...loaded,
      ruleSet: [
        {
          id: "bad-regex",
          phase: "request",
          match: [{ jsonpath: "$.action", operator: "regex", value: "([" }],
          effect: "allow",
          redactions: [],
        },
      ],
    };

    const result = evaluate([withBadRegex]);

    expect(result.decision.effect).toBe("deny");
    expect(result.decision.reason).toBe("regex_invalid:bad-regex");
  });
});

// summarizeRequestPolicies: what the MCP server uses to hide tools that every request would be
// denied for. evaluatePolicies still decides each call.
describe("summarizeRequestPolicies", () => {
  const summarize = (rows: StoredPolicyRow[], call: Pick<Call, "agent" | "tool" | "surface"> = {}) =>
    summarizeRequestPolicies(toLoadedPolicies(rows), {
      tenantId: TENANT,
      agentId: call.agent ?? AGENT,
      toolId: call.tool ?? TOOL,
      surface: call.surface ?? "connector",
    });

  const cases: Array<{
    name: string;
    policies: StoredPolicyRow[];
    call?: Call;
    defaultEffect: Effect;
    hardBlocked: boolean;
    from?: string;
  }> = [
    { name: "no policy -> hard block", policies: [], defaultEffect: "deny", hardBlocked: true },
    {
      name: "only a legacy policy -> hard block for the connector surface",
      policies: [policy("legacy-allow", "allow")],
      defaultEffect: "deny",
      hardBlocked: true,
    },
    {
      name: "wildcard Block -> hard block",
      policies: [policy("all-block", "deny", [], connector)],
      defaultEffect: "deny",
      hardBlocked: true,
      from: "all-block",
    },
    {
      name: "wildcard Block + agent-specific Ask -> listed, ask",
      policies: [policy("all-block", "deny", [], connector), policy("priya-ask", "require_approval", [], forPriya)],
      defaultEffect: "require_approval",
      hardBlocked: false,
      from: "priya-ask",
    },
    {
      name: "wildcard Allow + agent-specific Block -> hard block",
      policies: [policy("all-allow", "allow", [], connector), policy("priya-block", "deny", [], forPriya)],
      defaultEffect: "deny",
      hardBlocked: true,
      from: "priya-block",
    },
    {
      name: "Block default with a request rule that allows -> listed (some calls get through)",
      policies: [policy("priya-block", "deny", [rule("internal-ok", "allow")], forPriya)],
      defaultEffect: "deny",
      hardBlocked: false,
    },
    {
      name: "Block default with only a response rule -> hard block",
      policies: [policy("priya-block", "deny", [rule("redact", "redact", "response")], forPriya)],
      defaultEffect: "deny",
      hardBlocked: true,
    },
    {
      name: "another agent's Allow does not apply",
      policies: [
        policy("all-block", "deny", [], connector),
        policy("other-allow", "allow", [], { ...connector, agent: "other" }),
      ],
      defaultEffect: "deny",
      hardBlocked: true,
      from: "all-block",
    },
    {
      name: "another tool's Allow does not apply",
      policies: [policy("drafts-allow", "allow", [], { ...forPriya, tool: "gmail.create_draft" })],
      defaultEffect: "deny",
      hardBlocked: true,
    },
  ];

  it.each(cases)("$name", ({ policies, call, defaultEffect, hardBlocked, from }) => {
    const summary = summarize(policies, call);
    expect(summary.defaultEffect).toBe(defaultEffect);
    expect(summary.hardBlocked).toBe(hardBlocked);
    if (from) expect(summary.policy?.identifier).toBe(from);
  });

  it("an invalid policy in scope -> hard block", () => {
    const invalid: StoredPolicyRow = { ...policy("broken", "allow", [], forPriya), policyJson: { not: "a policy" } };
    expect(summarize([policy("all-allow", "allow", [], connector), invalid])).toMatchObject({
      defaultEffect: "deny",
      hardBlocked: true,
    });
  });
});
