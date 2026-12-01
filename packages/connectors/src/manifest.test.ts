// The Gmail manifest as the gateway and the rule grid will read it.
import { describe, expect, it } from "vitest";

import { GMAIL_SCOPES } from "./gmail/client.js";
import { gmailConnector } from "./gmail/manifest.js";
import {
  actionInputSchema,
  actionOutputSchema,
  conditionFields,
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

// Arguments that make every action's derive run (recipients, attachments).
const SAMPLE_ARGS: Record<string, unknown> = {
  "gmail.search_messages": {},
  "gmail.get_message": { messageId: "m1" },
  "gmail.create_draft": {
    to: ["a@acme.com"],
    subject: "Hi",
    body: "",
    attachments: [{ filename: "a.txt", mimeType: "text/plain", contentBase64: "aGk=" }],
  },
  "gmail.forward": { messageId: "m1", to: ["a@acme.com"] },
};

describe("condition fields", () => {
  it.each(gmailConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns",
    (id, action) => {
      const facts = action.derive(action.args.parse(SAMPLE_ARGS[id]), { tenantVerifiedDomains: ["acme.com"] });
      expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
      for (const [name, fact] of Object.entries(action.facts)) {
        const value = facts[name];
        const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
        expect(typeof value, `${id} derived.${name}`).toBe(expected);
      }
      // Every field the builder offers resolves to a kind (conditionFields throws otherwise).
      expect(() => conditionFields(action)).not.toThrow();
    },
  );

  it("lists gmail.forward's fields: derived facts first, then the note", () => {
    expect(conditionFields(findAction(gmailConnector, "gmail.forward")!)).toEqual([
      {
        field: "derived.external_recipients",
        kind: "boolean",
        label: "Any recipient is outside my organization",
        falseLabel: "Every recipient is in my organization",
      },
      { field: "derived.recipient_domains", kind: "domains", label: "Recipient domains" },
      { field: "derived.recipient_count", kind: "number", label: "Number of recipients" },
      { field: "args.note", kind: "text", label: "Note" },
    ]);
  });

  it("refuses an argument the schema does not have or cannot compare", () => {
    const draft = findAction(gmailConnector, "gmail.create_draft")!;
    expect(() => conditionFields({ ...draft, conditionArgs: { amount: "Amount" } })).toThrow(/amount/);
    expect(() => conditionFields({ ...draft, conditionArgs: { attachments: "Files" } })).toThrow(/attachments/);
  });
});

describe("defineAction", () => {
  it("rejects an id outside its connector", () => {
    const gmailForward = findAction(gmailConnector, "gmail.forward")!;
    expect(() => defineAction({ ...gmailForward, connectorId: "slack" })).toThrow(/must start with "slack\."/);
  });
});

describe("connector manifests describe themselves for the dashboard", () => {
  it.each([gmailConnector])("$id names only verbs it has, and connects through a gateway path", (manifest) => {
    const verbs = new Set(manifest.actions.map((action) => action.verb));
    for (const verb of Object.keys(manifest.verbLabels ?? {})) expect(verbs).toContain(verb);
    if (manifest.connect) expect(manifest.connect.path).toMatch(/^\/v1\//);
    expect(manifest.description?.length ?? 1).toBeGreaterThan(0);
  });
});
