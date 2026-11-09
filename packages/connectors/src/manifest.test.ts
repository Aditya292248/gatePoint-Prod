// The Gmail manifest as the gateway and the rule grid will read it.
import { describe, expect, it } from "vitest";

import { GMAIL_SCOPES } from "./gmail/client.js";
import { gmailConnector } from "./gmail/manifest.js";
import {
  actionInputSchema,
  actionOutputSchema,
  defineAction,
  findAction,
  mcpToolName,
  RISK_TIERS,
  VERBS,
} from "./types.js";

describe("gmail manifest", () => {
  it("lists the four release-1 actions with their verbs and tiers", () => {
    expect(gmailConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["gmail.search_messages", "read", "READ"],
      ["gmail.get_message", "read", "READ"],
      ["gmail.create_draft", "create", "WRITE"],
      ["gmail.forward", "send", "WRITE"],
    ]);
  });

  it("asks for the documented Google scopes", () => {
    const scopes = Object.fromEntries(gmailConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(scopes).toEqual({
      "gmail.search_messages": [GMAIL_SCOPES.readonly],
      "gmail.get_message": [GMAIL_SCOPES.readonly],
      "gmail.create_draft": [GMAIL_SCOPES.compose],
      "gmail.forward": [GMAIL_SCOPES.readonly, GMAIL_SCOPES.send].sort(),
    });
  });

  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("gmail");
    expect(action.id.startsWith("gmail.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(false);
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("only the forward description mentions approval for external recipients", () => {
    expect(findAction(gmailConnector, "gmail.forward")?.description).toBe(
      "Forward an email, with its attachments, to new recipients. May need your approval for external recipients.",
    );
    expect(mcpToolName({ id: "gmail.forward" })).toBe("gmail_forward");
    expect(findAction(gmailConnector, "gmail.nope")).toBeUndefined();
  });
});

describe("JSON Schema export", () => {
  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports input and output schemas",
    (_id, action) => {
      const input = actionInputSchema(action);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(input).not.toHaveProperty("$schema");
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(Object.keys(input.properties as object).length).toBeGreaterThan(0);
      expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it("marks required fields and defaults the way an MCP client needs them", () => {
    const forward = actionInputSchema(findAction(gmailConnector, "gmail.forward")!);
    expect(forward.required).toEqual(["messageId", "to"]);
    expect(forward.properties).toMatchObject({
      to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", maxLength: 320 } },
      cc: { type: "array", default: [] },
      note: { type: "string", maxLength: 10000 },
    });

    const search = actionInputSchema(findAction(gmailConnector, "gmail.search_messages")!);
    expect(search.required).toBeUndefined();
    expect(search.properties).toMatchObject({
      maxResults: { type: "integer", minimum: 1, maximum: 50, default: 10 },
    });
  });
});

describe("defineAction", () => {
  it("rejects an id outside its connector", () => {
    const gmailForward = findAction(gmailConnector, "gmail.forward")!;
    expect(() => defineAction({ ...gmailForward, connectorId: "slack" })).toThrow(/must start with "slack\."/);
  });
});
