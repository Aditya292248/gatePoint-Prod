// The employee permission layers. The admin layer has three levels (workspace default, a person, an
// agent; the most specific one's default decides), and a member's own self layer is evaluated apart
// from it: the stricter of the two wins, so a self setting can tighten a call but never loosen it.
import { describe, expect, it } from "vitest";

import {
  evaluatePolicies,
  summarizeRequestPolicies,
  toLoadedPolicies,
  type DecisionLayer,
  type StoredPolicyRow,
} from "./engine.js";

type Effect = "allow" | "deny" | "require_approval";

const TENANT = "tenant-1";
const PRIYA = "user-priya";
const SAM = "user-sam";
const AGENT = "claude-priya";
const TOOL = "gmail.send";

interface Row {
  /** Who set it: the admin layer at one level, or Priya's (or someone's) self layer. */
  layer: "default" | "person" | "agent" | "self";
  effect: Effect;
  /** Request rules: each matches when $.derived.external is true, with this effect. */
  external?: Effect;
  user?: string;
  agent?: string;
}

let counter = 0;

function row(spec: Row): StoredPolicyRow {
  counter += 1;
  const id = `${spec.layer}-${counter}`;
  const userId = spec.layer === "person" || spec.layer === "self" ? (spec.user ?? PRIYA) : null;
  const agentId = spec.layer === "agent" ? (spec.agent ?? AGENT) : null;
  return {
    id,
    tenantId: TENANT,
    agentId,
    userId,
    layer: spec.layer === "self" ? "SELF" : "ADMIN",
    toolId: TOOL,
    version: 1,
    policyIdentifier: id,
    name: id,
    policyJson: {
      policy_id: id,
      schema_version: "1",
      name: id,
      scope: { tenant_id: TENANT, agent_id: agentId ?? "*", tool_id: TOOL },
      default_effect: spec.effect,
      rules: spec.external
        ? [
            {
              id: "external",
              phase: "request",
              match: [{ jsonpath: "$.derived.external", operator: "equals", value: true }],
              effect: spec.external,
            },
          ]
        : [],
    },
  };
}

interface Call {
  user?: string;
  agent?: string;
  external?: boolean;
}

function evaluate(rows: Row[], call: Call = {}) {
  const policies = toLoadedPolicies(rows.map(row));
  return evaluatePolicies(policies, {
    tenantId: TENANT,
    agentId: call.agent ?? AGENT,
    userId: call.user ?? PRIYA,
    toolId: TOOL,
    phase: "request",
    payload: { derived: { external: call.external ?? false } },
  }).decision;
}

interface Case {
  name: string;
  rows: Row[];
  call?: Call;
  effect: Effect;
  layer: DecisionLayer | undefined;
}

const cases: Case[] = [
  // ---- self restricts, never loosens ----
  {
    name: "admin Allow + self Ask gives Ask, decided by self",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "self", effect: "require_approval" },
    ],
    effect: "require_approval",
    layer: "self",
  },
  {
    name: "admin Allow + self Block gives Block",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "self", effect: "deny" },
    ],
    effect: "deny",
    layer: "self",
  },
  {
    name: "admin Ask + a stored self Allow gives Ask (self never loosens)",
    rows: [
      { layer: "default", effect: "require_approval" },
      { layer: "self", effect: "allow" },
    ],
    effect: "require_approval",
    layer: "default",
  },
  {
    name: "admin Ask + self Ask: the admin's Ask (a reviewer decides it)",
    rows: [
      { layer: "person", effect: "require_approval" },
      { layer: "self", effect: "require_approval" },
    ],
    effect: "require_approval",
    layer: "person",
  },
  ...(["allow", "require_approval", "deny"] as const).map((self): Case => ({
    name: `admin Block + self ${self} gives Block`,
    rows: [
      { layer: "default", effect: "deny" },
      { layer: "self", effect: self },
    ],
    effect: "deny",
    layer: "default",
  })),
  {
    name: "admin later loosened to Allow: the stricter self Ask stays",
    rows: [
      { layer: "default", effect: "deny" },
      { layer: "person", effect: "allow" },
      { layer: "self", effect: "require_approval" },
    ],
    effect: "require_approval",
    layer: "self",
  },
  {
    name: "admin later tightened to Block: a looser self Ask cannot hold it open",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "person", effect: "deny" },
      { layer: "self", effect: "require_approval" },
    ],
    effect: "deny",
    layer: "person",
  },
  {
    name: "no self setting: the admin layer alone decides",
    rows: [{ layer: "default", effect: "allow" }],
    effect: "allow",
    layer: "default",
  },
  {
    name: "a self setting alone, with no admin policy, still denies (no admin policy = deny)",
    rows: [{ layer: "self", effect: "allow" }],
    effect: "deny",
    layer: undefined,
  },

  // ---- the admin levels: agent beats person beats default ----
  {
    name: "person beats default",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "person", effect: "deny" },
    ],
    effect: "deny",
    layer: "person",
  },
  {
    name: "person can loosen the default (the admin's own choice)",
    rows: [
      { layer: "default", effect: "deny" },
      { layer: "person", effect: "allow" },
    ],
    effect: "allow",
    layer: "person",
  },
  {
    name: "agent beats person",
    rows: [
      { layer: "default", effect: "deny" },
      { layer: "person", effect: "require_approval" },
      { layer: "agent", effect: "allow" },
    ],
    effect: "allow",
    layer: "agent",
  },
  {
    name: "agent beats person even when the person's is stricter",
    rows: [
      { layer: "person", effect: "deny" },
      { layer: "agent", effect: "require_approval" },
    ],
    effect: "require_approval",
    layer: "agent",
  },
  {
    name: "another agent's setting does not apply",
    rows: [
      { layer: "person", effect: "require_approval" },
      { layer: "agent", effect: "allow", agent: "chatgpt-priya" },
    ],
    effect: "require_approval",
    layer: "person",
  },
  {
    name: "another person's setting does not apply",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "person", effect: "deny", user: SAM },
      { layer: "self", effect: "deny", user: SAM },
    ],
    effect: "allow",
    layer: "default",
  },

  // ---- conditions in either layer still apply ----
  {
    name: "an admin condition (Ask when external) applies under a self Allow",
    rows: [
      { layer: "default", effect: "allow", external: "require_approval" },
      { layer: "self", effect: "allow" },
    ],
    call: { external: true },
    effect: "require_approval",
    layer: "default",
  },
  {
    name: "a default's condition still applies under a person row",
    rows: [
      { layer: "default", effect: "allow", external: "deny" },
      { layer: "person", effect: "allow" },
    ],
    call: { external: true },
    effect: "deny",
    layer: "default",
  },
  {
    name: "a self condition (Ask before sending outside) applies",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "self", effect: "allow", external: "require_approval" },
    ],
    call: { external: true },
    effect: "require_approval",
    layer: "self",
  },
  {
    name: "a self condition that does not match restricts nothing",
    rows: [
      { layer: "default", effect: "allow" },
      { layer: "self", effect: "allow", external: "require_approval" },
    ],
    call: { external: false },
    effect: "allow",
    layer: "default",
  },
  {
    name: "a self condition that allows cannot loosen an admin Ask",
    rows: [
      { layer: "default", effect: "require_approval" },
      { layer: "self", effect: "deny", external: "allow" },
    ],
    call: { external: true },
    effect: "require_approval",
    layer: "default",
  },
  {
    name: "an admin condition that allows external sends cannot loosen a self Block",
    rows: [
      { layer: "default", effect: "deny", external: "allow" },
      { layer: "self", effect: "deny" },
    ],
    call: { external: true },
    effect: "deny",
    layer: "self",
  },
];

describe("permission layers", () => {
  it.each(cases)("$name", ({ rows, call, effect, layer }) => {
    const decision = evaluate(rows, call);
    expect(decision.effect).toBe(effect);
    expect(decision.layer).toBe(layer);
  });

  it("ignores person-scoped policies (person and self) when the call names no person", () => {
    const policies = toLoadedPolicies(
      [
        { layer: "default", effect: "allow" } as const,
        { layer: "person", effect: "deny" } as const,
        { layer: "self", effect: "deny" } as const,
      ].map(row),
    );
    const decision = evaluatePolicies(policies, {
      tenantId: TENANT,
      agentId: AGENT,
      toolId: TOOL,
      phase: "request",
      payload: {},
    }).decision;
    expect(decision).toMatchObject({ effect: "allow", layer: "default" });
  });

  it("fails closed on an invalid self policy", () => {
    const [admin] = [{ layer: "default", effect: "allow" } as const].map(row);
    const broken: StoredPolicyRow = { ...row({ layer: "self", effect: "allow" }), policyJson: { nope: true } };
    const decision = evaluatePolicies(toLoadedPolicies([admin, broken]), {
      tenantId: TENANT,
      agentId: AGENT,
      userId: PRIYA,
      toolId: TOOL,
      phase: "request",
      payload: {},
    }).decision;
    expect(decision.effect).toBe("deny");
    expect(decision.layer).toBe("self");
  });
});

describe("summarizeRequestPolicies with a self layer", () => {
  const summarize = (rows: Row[]) =>
    summarizeRequestPolicies(toLoadedPolicies(rows.map(row)), {
      tenantId: TENANT,
      agentId: AGENT,
      userId: PRIYA,
      toolId: TOOL,
    });

  it("takes the stricter default", () => {
    const summary = summarize([
      { layer: "default", effect: "allow" },
      { layer: "self", effect: "require_approval" },
    ]);
    expect(summary).toMatchObject({ defaultEffect: "require_approval", hardBlocked: false, exceptions: [] });
    expect(summary.policy?.layer).toBe("self");
  });

  it("is hard-blocked when the self layer blocks everything", () => {
    expect(
      summarize([
        { layer: "default", effect: "allow" },
        { layer: "self", effect: "deny" },
      ]).hardBlocked,
    ).toBe(true);
  });

  it("keeps the admin layer's hard block whatever the self layer says", () => {
    expect(
      summarize([
        { layer: "default", effect: "deny" },
        { layer: "self", effect: "allow" },
      ]),
    ).toMatchObject({ defaultEffect: "deny", hardBlocked: true });
  });

  it("lists what conditions in either layer can lead to", () => {
    expect(
      summarize([
        { layer: "default", effect: "allow", external: "deny" },
        { layer: "self", effect: "allow", external: "require_approval" },
      ]),
    ).toMatchObject({ defaultEffect: "allow", hardBlocked: false, exceptions: ["deny", "require_approval"] });
  });

  it("never lists an outcome looser than a stricter self default", () => {
    expect(
      summarize([
        { layer: "default", effect: "require_approval", external: "allow" },
        { layer: "self", effect: "require_approval" },
      ]),
    ).toMatchObject({ defaultEffect: "require_approval", exceptions: [] });
  });
});
