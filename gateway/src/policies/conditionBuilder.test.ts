// The condition builder's rows, compiled and run through the real engine with the facts the real
// gmail.forward action derives. This is what keeps the Permissions grid honest: a cell that reads
// "Allow, but Ask me when any recipient is outside my organization" must ask for exactly those
// requests and allow the rest, never stricter or looser than it reads.
import { describe, expect, it } from "vitest";
import {
  commitFile,
  forward,
  githubConnector,
  gmailConnector,
  presetCondition,
  type AnyActionDefinition,
} from "@gatepoint/connectors";
import {
  evaluatePolicies,
  toLoadedPolicies,
  type GridCondition,
  type GridEffect,
  type PolicyEffect,
  type StoredPolicyRow,
} from "@gatepoint/policy";

import { HttpError } from "../lib/errors";
import { compileGridCell, type GridCell } from "./compileGrid";
import { assertConditionsFitAction } from "./gridCells";

const TENANT = "tenant-builder";
const AGENT = "agent-inbox";
const VERIFIED = ["acme.com"];

const outsideOrganization: GridCondition = {
  field: "derived.external_recipients",
  operator: "equals",
  value: true,
  effect: "ASK",
};
const outsideTypedDomains: GridCondition = {
  field: "derived.recipient_domains",
  operator: "any_domain_not_in",
  value: ["acme.com"],
  effect: "ASK",
};

function cell(agentKey: string, effect: GridEffect, conditions: GridCondition[] = []): GridCell {
  return { tenantId: TENANT, agentKey, actionId: forward.id, effect, conditions };
}

/** What the engine decides for a gmail.forward with these recipients, as executeAction runs it. */
function decideForward(
  cells: GridCell[],
  recipients: { to: string[]; cc?: string[]; bcc?: string[] },
  verified: readonly string[] = VERIFIED,
): PolicyEffect {
  // Every cell passes the same validation the rules API runs before saving.
  for (const c of cells) assertConditionsFitAction(forward, c.conditions);

  const rows: StoredPolicyRow[] = cells.map((c, index) => {
    const document = compileGridCell(c);
    return {
      id: `row-${index}`,
      tenantId: TENANT,
      agentId: c.agentKey === "*" ? null : c.agentKey,
      toolId: c.actionId,
      version: 1,
      policyIdentifier: document.policy_id,
      name: document.name,
      policyJson: document,
    };
  });
  const args = forward.args.parse({ messageId: "m1", ...recipients });
  const derived = forward.derive(args, { tenantVerifiedDomains: verified });

  return evaluatePolicies(toLoadedPolicies(rows), {
    tenantId: TENANT,
    agentId: AGENT,
    toolId: forward.id,
    phase: "request",
    payload: { args, derived },
  }).decision.effect;
}

const INTERNAL = { to: ["dan@acme.com"], cc: ["eve@acme.com"] };
const EXTERNAL_TO_INTERNAL_CC = { to: ["billing@evil-payments.com"], cc: ["dan@acme.com"] };
const INTERNAL_TO_EXTERNAL_BCC = { to: ["dan@acme.com"], bcc: ["leak@evil-payments.com"] };

describe("condition builder rows through the real engine (gmail.forward)", () => {
  describe.each([
    ["my organization (verified domains)", outsideOrganization],
    ["typed domains", outsideTypedDomains],
  ])("Allow, but Ask me when any recipient is outside %s", (_label, condition) => {
    it.each([
      ["every recipient internal", INTERNAL, "allow"],
      ["an external To with an internal CC", EXTERNAL_TO_INTERNAL_CC, "require_approval"],
      ["an internal To with an external BCC", INTERNAL_TO_EXTERNAL_BCC, "require_approval"],
      ["a subdomain (a different domain)", { to: ["dan@mail.acme.com"] }, "require_approval"],
      ["mixed case and a display name", { to: ["Dan <DAN@Acme.COM>"] }, "allow"],
    ] as const)("%s -> %s", (_case, recipients, expected) => {
      expect(decideForward([cell("*", "ALLOW", [condition])], recipients)).toBe(expected);
    });
  });

  it("with no verified domains, 'outside my organization' asks for every recipient (fails closed)", () => {
    expect(decideForward([cell("*", "ALLOW", [outsideOrganization])], INTERNAL, [])).toBe("require_approval");
  });

  it("a Block row beats an Ask row when both match", () => {
    const blockEvil: GridCondition = {
      field: "derived.recipient_domains",
      operator: "any_domain_in",
      value: ["evil-payments.com"],
      effect: "BLOCK",
    };
    const cells = [cell("*", "ALLOW", [outsideOrganization, blockEvil])];
    expect(decideForward(cells, EXTERNAL_TO_INTERNAL_CC)).toBe("deny");
    expect(decideForward(cells, { to: ["sam@partner.example"] })).toBe("require_approval");
    expect(decideForward(cells, INTERNAL)).toBe("allow");
  });

  it("a number row: Ask me when the number of recipients is more than 2", () => {
    const many: GridCondition = {
      field: "derived.recipient_count",
      operator: "greater_than",
      value: 2,
      effect: "ASK",
    };
    const cells = [cell("*", "ALLOW", [many])];
    expect(decideForward(cells, INTERNAL)).toBe("allow");
    expect(decideForward(cells, { to: ["a@acme.com", "b@acme.com"], cc: ["c@acme.com"] })).toBe("require_approval");
  });

  it("the All agents row's condition still applies under an agent's own Allow", () => {
    const cells = [cell("*", "ALLOW", [outsideOrganization]), cell(AGENT, "ALLOW")];
    expect(decideForward(cells, EXTERNAL_TO_INTERNAL_CC)).toBe("require_approval");
    expect(decideForward(cells, INTERNAL)).toBe("allow");
  });
});

describe("assertConditionsFitAction (what the rules API accepts)", () => {
  const refuse = (condition: GridCondition) => {
    try {
      assertConditionsFitAction(forward, [condition]);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError);
      expect((error as HttpError).code).toBe("invalid_condition");
      return;
    }
    throw new Error("expected the condition to be refused");
  };

  it("accepts the rows the builder makes", () => {
    expect(() =>
      assertConditionsFitAction(forward, [
        outsideOrganization,
        outsideTypedDomains,
        { field: "args.note", operator: "contains", value: "urgent", effect: "BLOCK" },
      ]),
    ).not.toThrow();
  });

  it.each([
    [
      "an argument the builder does not offer",
      { field: "args.to", operator: "any_domain_not_in", value: ["acme.com"] },
    ],
    ["a fact the action does not derive", { field: "derived.attachment_count", operator: "greater_than", value: 0 }],
    ["a presence check", { field: "args.note", operator: "exists" }],
    ["a domain operator on text", { field: "args.note", operator: "any_domain_in", value: ["acme.com"] }],
    ["a boolean written as text", { field: "derived.external_recipients", operator: "equals", value: "true" }],
  ])("refuses %s", (_label, row) => {
    refuse({ ...row, effect: "ASK" } as GridCondition);
  });
});

describe("GitHub presets through the rules API's validation and the grid compiler", () => {
  // The rows the builder's presets add, compiled into a "*" cell whose own effect is Allow, then run
  // with the facts github.commit_file derives.
  function decideCommit(conditions: GridCondition[], derived: Record<string, unknown>): PolicyEffect {
    assertConditionsFitAction(commitFile, conditions);
    const document = compileGridCell({
      tenantId: TENANT,
      agentKey: "*",
      actionId: commitFile.id,
      effect: "ALLOW",
      conditions,
    });
    const policies = toLoadedPolicies([
      {
        id: "row-0",
        tenantId: TENANT,
        agentId: null,
        toolId: commitFile.id,
        version: 1,
        policyIdentifier: document.policy_id,
        name: document.name,
        policyJson: document,
      },
    ]);
    return evaluatePolicies(policies, {
      tenantId: TENANT,
      agentId: AGENT,
      toolId: commitFile.id,
      phase: "request",
      payload: { derived },
    }).decision.effect;
  }

  const facts = (overrides: Record<string, unknown> = {}) => ({
    repo: "acme/web",
    repo_visibility: "private",
    target_branch: "fix/x",
    is_default_branch: false,
    touches_workflows: false,
    ...overrides,
  });

  it("Only these repos blocks another repository and allows the listed one", () => {
    const rows = [presetCondition(commitFile, "only_repos", { values: ["Acme/Web/"] })];
    expect(decideCommit(rows, facts())).toBe("allow");
    expect(decideCommit(rows, facts({ repo: "acme/docs" }))).toBe("deny");
    expect(decideCommit(rows, facts({ repo: "acme/web-evil" }))).toBe("deny");
  });

  it("Ask before targeting the default branch and Ask before changing workflow files hold the commit they describe", () => {
    const rows = [
      presetCondition(commitFile, "never_default_branch"),
      presetCondition(commitFile, "never_workflow_files"),
    ];
    expect(decideCommit(rows, facts())).toBe("allow");
    expect(decideCommit(rows, facts({ is_default_branch: true, target_branch: "main" }))).toBe("require_approval");
    expect(decideCommit(rows, facts({ touches_workflows: true }))).toBe("require_approval");
  });

  it("a Block from Only these repos beats an Ask before targeting the default branch", () => {
    const rows = [
      presetCondition(commitFile, "only_repos", { values: ["acme/web"] }),
      presetCondition(commitFile, "never_default_branch"),
    ];
    expect(decideCommit(rows, facts({ repo: "evil/web", is_default_branch: true }))).toBe("deny");
  });

  // Typed through the API rather than the builder: a repository in any other spelling would never
  // match the derived name, so a Block row on it would block nothing. The API refuses it.
  it.each([
    ["different case", { operator: "in", value: ["Acme/Web"] }],
    ["a trailing slash", { operator: "in", value: ["acme/web/"] }],
    ["a mixed list", { operator: "not_in", value: ["acme/web", "ACME/docs"] }],
    ["an exact match in another case", { operator: "equals", value: "Acme/web" }],
    ["an uppercase prefix", { operator: "prefix", value: "Acme/" }],
  ])("refuses a repository row with %s", (_label, row) => {
    expect(() =>
      assertConditionsFitAction(commitFile, [{ field: "derived.repo", effect: "BLOCK", ...row } as GridCondition]),
    ).toThrow(/lowercase/);
  });

  it("accepts not_in / in on other text fields with any text", () => {
    expect(() =>
      assertConditionsFitAction(commitFile, [
        { field: "derived.target_branch", operator: "in", value: ["Release", "main"], effect: "BLOCK" },
      ]),
    ).not.toThrow();
  });
});

// A preset's label is the button the admin presses, so it has to say what the compiled rule does.
// Each preset's row is compiled into an Allow cell the way the rules API saves it and run with facts
// that match it. "Ask before ..." must hold the call for approval; refusing words ("Only", "Never",
// "Block") are kept for a row that denies it. Negative case: no label with "Never" or "Block"
// compiles to an Ask rule.
describe("preset labels match what the compiled rule decides", () => {
  const REFUSING = /\b(only|never|block|blocks|blocked|deny|denies|refuse|refuses)\b/i;
  const everyPreset = [...githubConnector.actions, ...gmailConnector.actions].flatMap((action) =>
    (action.presets ?? []).map((preset) => [action.id, preset.label, action, preset] as const),
  );

  function decide(action: AnyActionDefinition, condition: GridCondition, derived: Record<string, unknown>) {
    assertConditionsFitAction(action, [condition]);
    const document = compileGridCell({
      tenantId: TENANT,
      agentKey: "*",
      actionId: action.id,
      effect: "ALLOW",
      conditions: [condition],
    });
    const policies = toLoadedPolicies([
      {
        id: "row-0",
        tenantId: TENANT,
        agentId: null,
        toolId: action.id,
        version: 1,
        policyIdentifier: document.policy_id,
        name: document.name,
        policyJson: document,
      },
    ]);
    return evaluatePolicies(policies, {
      tenantId: TENANT,
      agentId: AGENT,
      toolId: action.id,
      phase: "request",
      payload: { derived },
    }).decision.effect;
  }

  it.each(everyPreset)("%s: “%s”", (_id, label, action, preset) => {
    const isList = preset.value === undefined;
    const condition = presetCondition(action, preset.id, isList ? { values: ["acme/web"] } : {});
    const fact = condition.field.replace(/^derived\./, "");
    const decision = decide(action, condition, { [fact]: isList ? "acme/docs" : preset.value });
    if (condition.effect === "ASK") {
      expect(label).toMatch(/^Ask before /);
      expect(label).not.toMatch(REFUSING);
      expect(decision).toBe("require_approval");
    } else {
      expect(label).toMatch(REFUSING);
      expect(condition.effect).toBe("BLOCK");
      expect(decision).toBe("deny");
    }
  });
});
