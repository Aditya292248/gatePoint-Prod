// The condition builder's rows, compiled and run through the real engine with the facts the real
// gmail.forward action derives. This is what keeps the Permissions grid honest: a cell that reads
// "Allow, but Ask me when any recipient is outside my organization" must ask for exactly those
// requests and allow the rest, never stricter or looser than it reads.
import { describe, expect, it } from "vitest";
import { forward } from "@gatepoint/connectors";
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
