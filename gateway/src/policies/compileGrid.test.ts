// compileGridCell, and how compiled cells combine in the real policy engine: an agent's own cell
// overrides the "*" row's effect, while conditions in either one still apply.
import { describe, expect, it } from "vitest";
import {
  evaluatePolicies,
  policyDocumentSchema,
  toLoadedPolicies,
  type GridCondition,
  type GridEffect,
  type PolicyEvaluationContext,
  type StoredPolicyRow,
} from "@gatepoint/policy";

import { compileGridCell, gridPolicyIdentifier, isGridPolicyIdentifier, type GridCell } from "./compileGrid";

const TENANT = "tenant-grid";
const AGENT = "agent-priya";
const OTHER_AGENT = "agent-other";
const ACTION = "gmail.forward";

const externalBlocked: GridCondition = {
  field: "derived.external_recipients",
  operator: "equals",
  value: true,
  effect: "BLOCK",
};

function cell(agentKey: string, effect: GridEffect, conditions: GridCondition[] = [], actionId = ACTION): GridCell {
  return { tenantId: TENANT, agentKey, actionId, effect, conditions };
}

describe("compileGridCell", () => {
  it("compiles a cell to one policy scoped to its agent and action", () => {
    const document = compileGridCell(cell(AGENT, "ASK"));

    expect(document).toMatchObject({
      policy_id: `grid:${AGENT}:${ACTION}`,
      scope: { tenant_id: TENANT, agent_id: AGENT, tool_id: ACTION },
      default_effect: "require_approval",
      rules: [],
    });
    expect(policyDocumentSchema.safeParse(document).success).toBe(true);
  });

  it("scopes the * row to every agent", () => {
    const document = compileGridCell(cell("*", "ALLOW"));
    expect(document.policy_id).toBe(`grid:*:${ACTION}`);
    expect(document.scope.agent_id).toBe("*");
  });

  it("scopes by tenant, agent and action only", () => {
    expect(Object.keys(compileGridCell(cell("*", "ALLOW")).scope).sort()).toEqual(["agent_id", "tenant_id", "tool_id"]);
  });

  it.each([
    ["ALLOW", "allow"],
    ["ASK", "require_approval"],
    ["BLOCK", "deny"],
  ] as const)("maps %s to default_effect %s", (effect, expected) => {
    expect(compileGridCell(cell("*", effect)).default_effect).toBe(expected);
  });

  it("turns each condition into a request-phase rule", () => {
    const document = compileGridCell(
      cell(AGENT, "ALLOW", [
        externalBlocked,
        { field: "args.to", operator: "any_domain_not_in", value: ["acme.com"], effect: "ASK" },
        { field: "args.note", operator: "exists", effect: "ASK" },
      ]),
    );

    expect(document.rules).toEqual([
      expect.objectContaining({
        id: "condition-1",
        phase: "request",
        match: [{ jsonpath: "$.derived.external_recipients", operator: "equals", value: true }],
        effect: "deny",
      }),
      expect.objectContaining({
        id: "condition-2",
        phase: "request",
        match: [{ jsonpath: "$.args.to", operator: "any_domain_not_in", values: ["acme.com"] }],
        effect: "require_approval",
      }),
      expect.objectContaining({
        id: "condition-3",
        match: [{ jsonpath: "$.args.note", operator: "exists" }],
      }),
    ]);
  });

  it("names grid policies grid:<agentKey>:<actionId>", () => {
    expect(gridPolicyIdentifier("*", "gmail.get_message")).toBe("grid:*:gmail.get_message");
    expect(isGridPolicyIdentifier("grid:*:gmail.get_message")).toBe(true);
    expect(isGridPolicyIdentifier("payments-guard")).toBe(false);
  });
});

// Compiled cells, stored the way savePolicyVersion stores them, through the real engine.
function decide(
  cells: GridCell[],
  agentId: string,
  derived: Record<string, unknown> = {},
  to: string[] = ["someone@example.com"],
) {
  const rows: StoredPolicyRow[] = cells.map((c, index) => {
    const document = compileGridCell(c);
    return {
      id: `row-${index}`,
      tenantId: c.tenantId,
      agentId: c.agentKey === "*" ? null : c.agentKey,
      toolId: c.actionId,
      version: 1,
      policyIdentifier: document.policy_id,
      name: document.name,
      policyJson: document,
    };
  });

  const context: PolicyEvaluationContext = {
    tenantId: TENANT,
    agentId,
    toolId: ACTION,
    phase: "request",
    payload: { args: { to }, derived },
  };

  return evaluatePolicies(toLoadedPolicies(rows), context).decision;
}

describe("grid composition (real engine)", () => {
  it("wildcard Block + specific Allow -> allow", () => {
    const cells = [cell("*", "BLOCK"), cell(AGENT, "ALLOW")];
    expect(decide(cells, AGENT).effect).toBe("allow");
    // Every other agent still gets the * row.
    expect(decide(cells, OTHER_AGENT).effect).toBe("deny");
  });

  it("wildcard Allow + specific Ask -> ask", () => {
    const cells = [cell("*", "ALLOW"), cell(AGENT, "ASK")];
    expect(decide(cells, AGENT).effect).toBe("require_approval");
    expect(decide(cells, OTHER_AGENT).effect).toBe("allow");
  });

  it("wildcard condition deny + specific Allow default -> deny", () => {
    const cells = [cell("*", "ASK", [externalBlocked]), cell(AGENT, "ALLOW")];
    const decision = decide(cells, AGENT, { external_recipients: true });

    expect(decision.effect).toBe("deny");
    expect(decision.policy?.identifier).toBe(`grid:*:${ACTION}`);
    // Without an external recipient no condition matches, so the agent's own Allow decides.
    expect(decide(cells, AGENT, { external_recipients: false }).effect).toBe("allow");
  });

  it("a condition in the agent's own cell applies on top of the * row", () => {
    const cells = [cell("*", "ALLOW"), cell(AGENT, "ALLOW", [{ ...externalBlocked, effect: "ASK" }])];
    expect(decide(cells, AGENT, { external_recipients: true }).effect).toBe("require_approval");
    expect(decide(cells, OTHER_AGENT, { external_recipients: true }).effect).toBe("allow");
  });

  it("an ALLOW condition in the * row decides over an agent's own BLOCK (GET shows it as inherited_conditions)", () => {
    const internalAllowed: GridCondition = {
      field: "args.to",
      operator: "any_domain_in",
      value: ["acme.com"],
      effect: "ALLOW",
    };
    const cells = [cell("*", "BLOCK", [internalAllowed]), cell(AGENT, "BLOCK")];
    // decide() sends to someone@example.com: the condition does not match, so the agent's BLOCK stands.
    expect(decide(cells, AGENT).effect).toBe("deny");
    // A matched rule beats every default, so the * row's ALLOW condition lets it through.
    expect(decide(cells, AGENT, {}, ["someone@acme.com"]).effect).toBe("allow");
  });

  it("denies an action with no cell at all", () => {
    expect(decide([cell("*", "ALLOW", [], "gmail.get_message")], AGENT).effect).toBe("deny");
  });
});

// Audit #7: a list condition is its entries, one by one. An entry with commas, quotes or semicolons
// compiles to exactly that value, and an edit elsewhere on the cell keeps the row's compiled rule.
describe("list conditions keep their entries", () => {
  const PUNCTUATED = ["Acme, Inc.", 'say "hi"; then bye', "O'Brien & Sons", "a,b;c\nd"];

  // A Block for forwarding that allows notes naming "Acme, Inc.". If the entry were split into
  // "Acme" and "Inc.", every note that merely mentions Acme would be allowed.
  const acmeAllowed: GridCondition = {
    field: "args.note",
    operator: "contains_any",
    value: ["Acme, Inc.", 'say "hi"; then bye'],
    effect: "ALLOW",
  };
  const externalAsk: GridCondition = { ...externalBlocked, effect: "ASK" };
  const partnersAllowed: GridCondition = {
    field: "derived.recipient_domains",
    operator: "any_domain_in",
    value: ["partner.com"],
    effect: "ALLOW",
  };
  const before = cell(AGENT, "BLOCK", [acmeAllowed, externalAsk, partnersAllowed]);

  const forwardNote = (cells: GridCell[], note: string) => {
    const rows: StoredPolicyRow[] = cells.map((c, index) => {
      const document = compileGridCell(c);
      return {
        id: `row-${index}`,
        tenantId: c.tenantId,
        agentId: c.agentKey === "*" ? null : c.agentKey,
        toolId: c.actionId,
        version: 1,
        policyIdentifier: document.policy_id,
        name: document.name,
        policyJson: document,
      };
    });
    return evaluatePolicies(toLoadedPolicies(rows), {
      tenantId: TENANT,
      agentId: AGENT,
      toolId: ACTION,
      phase: "request",
      payload: { args: { to: ["someone@example.com"], note }, derived: { external_recipients: false } },
    }).decision.effect;
  };

  const compiledRule = (document: ReturnType<typeof compileGridCell>, field: string) =>
    document.rules
      ?.filter((rule) => rule.match.some((match) => "jsonpath" in match && match.jsonpath === `$.${field}`))
      .map((rule) => ({ match: rule.match, effect: rule.effect }));

  it.each([
    ["contains_any", "args.note"],
    ["any_domain_in", "derived.recipient_domains"],
  ] as const)("compiles %s to exactly its entries", (operator, field) => {
    const value = operator === "contains_any" ? PUNCTUATED : ["Acme.com", "bob@partner.com"];
    const document = compileGridCell(cell(AGENT, "BLOCK", [{ field, operator, value, effect: "ALLOW" }]));
    expect(document.rules?.[0].match).toEqual([{ jsonpath: `$.${field}`, operator, values: value }]);
  });

  it("matches the whole entry, not its pieces (real engine)", () => {
    expect(forwardNote([before], "Invoice from Acme, Inc. attached")).toBe("allow");
    expect(forwardNote([before], 'They say "hi"; then bye')).toBe("allow");
    expect(forwardNote([before], "Acme")).toBe("deny");
    expect(forwardNote([before], "Inc.")).toBe("deny");
    expect(forwardNote([before], "Acme Inc.")).toBe("deny");
  });

  // Negative case: whatever else changes on the cell, the "Acme, Inc." Allow compiles to the same
  // rule, and a note that only mentions "Acme" is decided exactly as before.
  it.each<[string, GridCell, "deny" | "require_approval" | "allow"]>([
    ["nothing", before, "deny"],
    ["the rule, Block to Ask", { ...before, effect: "ASK" }, "require_approval"],
    ["the rule, Block to Allow", { ...before, effect: "ALLOW" }, "allow"],
    [
      "another row's effect, Ask to Allow",
      { ...before, conditions: [acmeAllowed, { ...externalAsk, effect: "ALLOW" }, partnersAllowed] },
      "deny",
    ],
    [
      "another row's entries",
      {
        ...before,
        conditions: [acmeAllowed, externalAsk, { ...partnersAllowed, value: ["partner.com", "other.com"] }],
      },
      "deny",
    ],
    ["away another row", { ...before, conditions: [acmeAllowed, partnersAllowed] }, "deny"],
    [
      "in a new row",
      { ...before, conditions: [externalAsk, acmeAllowed, partnersAllowed, { ...externalBlocked, value: false }] },
      "deny",
    ],
  ])("editing %s keeps the Allow row's compiled rule exactly", (_, after, acmeOnly) => {
    expect(compiledRule(compileGridCell(after), "args.note")).toEqual(
      compiledRule(compileGridCell(before), "args.note"),
    );
    expect(compiledRule(compileGridCell(after), "args.note")).toEqual([
      {
        match: [{ jsonpath: "$.args.note", operator: "contains_any", values: ["Acme, Inc.", 'say "hi"; then bye'] }],
        effect: "allow",
      },
    ]);
    // A note naming Acme, Inc. is still allowed by the row, unless a new Block row matches it too.
    const blockedByNewRow = after.conditions.some((c) => c.effect === "BLOCK");
    expect(forwardNote([after], "From Acme, Inc.")).toBe(blockedByNewRow ? "deny" : "allow");
    // A note that only mentions Acme does not match the row: the rule's own decision applies.
    expect(forwardNote([after], "Acme")).toBe(blockedByNewRow ? "deny" : acmeOnly);
  });
});
