// The Outlook Mail manifest as the gateway and the rule grid will read it.
import { describe, expect, it } from "vitest";

import { githubConnector } from "../github/manifest.js";
import { GMAIL_SCOPES } from "../gmail/client.js";
import { gmailConnector } from "../gmail/manifest.js";
import {
  actionInputSchema,
  actionOutputSchema,
  CONNECT_PROVIDERS,
  conditionFields,
  deriveFacts,
  findAction,
  mcpToolName,
  RISK_TIERS,
  VERBS,
} from "../types.js";
import { OUTLOOK_MAIL_CONNECTION_SCOPES, OUTLOOK_MAIL_SCOPES } from "./client.js";
import { FakeOutlookMailClient } from "./fake.js";
import { outlookMailConnector } from "./manifest.js";
import { demoOutlookMailbox, OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID } from "./seed.js";

const { read, readWrite, send } = OUTLOOK_MAIL_SCOPES;

describe("outlook_mail manifest", () => {
  it("lists the six actions with their verbs and tiers, mirroring Gmail's names", () => {
    expect(outlookMailConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["outlook_mail.search_messages", "read", "READ"],
      ["outlook_mail.get_message", "read", "READ"],
      ["outlook_mail.create_draft", "create", "WRITE"],
      ["outlook_mail.forward", "send", "WRITE"],
      ["outlook_mail.send", "send", "WRITE"],
      ["outlook_mail.delete_message", "delete", "DESTRUCTIVE"],
    ]);
    const gmailNames = gmailConnector.actions.map((a) => a.id.replace(/^gmail\./, ""));
    const outlookNames = outlookMailConnector.actions.map((a) => a.id.replace(/^outlook_mail\./, ""));
    for (const name of gmailNames) expect(outlookNames).toContain(name);
  });

  it("asks for the narrowest Graph permission each action needs", () => {
    const scopes = Object.fromEntries(outlookMailConnector.actions.map((a) => [a.id, [...a.scopes].sort()]));
    expect(scopes).toEqual({
      "outlook_mail.search_messages": [read],
      "outlook_mail.get_message": [read],
      "outlook_mail.create_draft": [readWrite],
      "outlook_mail.forward": [readWrite, send],
      "outlook_mail.send": [send],
      "outlook_mail.delete_message": [readWrite],
    });
    // Short names, as Microsoft returns them in a token's `scope` for Graph.
    for (const scope of Object.values(scopes).flat()) expect(scope).toMatch(/^Mail\.(Read|ReadWrite|Send)$/);
    // Connection-level scopes are not any action's.
    expect(OUTLOOK_MAIL_CONNECTION_SCOPES).toEqual(["offline_access", "User.Read"]);
    for (const scope of OUTLOOK_MAIL_CONNECTION_SCOPES) expect(Object.values(scopes).flat()).not.toContain(scope);
    // No overlap with Gmail's Google scopes.
    for (const scope of Object.values(GMAIL_SCOPES)) expect(Object.values(scopes).flat()).not.toContain(scope);
  });

  it.each(outlookMailConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("outlook_mail");
    expect(action.id.startsWith("outlook_mail.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("the actions that send mention approval for external recipients", () => {
    for (const id of ["outlook_mail.forward", "outlook_mail.send"]) {
      expect(findAction(outlookMailConnector, id)?.description).toMatch(/approval for external recipients/);
    }
    expect(mcpToolName({ id: "outlook_mail.forward" })).toBe("outlook_mail_forward");
  });

  it("connects through the microsoft provider at a gateway path", () => {
    expect(CONNECT_PROVIDERS).toContain("microsoft");
    expect(outlookMailConnector.connect).toEqual({ provider: "microsoft", path: "/v1/connections/microsoft/start" });
    const verbs = new Set(outlookMailConnector.actions.map((a) => a.verb));
    for (const verb of Object.keys(outlookMailConnector.verbLabels ?? {})) expect(verbs).toContain(verb);
    expect(outlookMailConnector.description?.length).toBeGreaterThan(0);
  });

  it("MCP tool names are unique across connectors", () => {
    const names = [...gmailConnector.actions, ...githubConnector.actions, ...outlookMailConnector.actions].map(
      mcpToolName,
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(outlookMailConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports strict input and output schemas",
    (_id, action) => {
      const input = actionInputSchema(action);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(input).not.toHaveProperty("$schema");
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it("forward's required fields and defaults are what an MCP client needs", () => {
    const input = actionInputSchema(findAction(outlookMailConnector, "outlook_mail.forward")!);
    expect(input.required).toEqual(["messageId", "to"]);
    expect(input.properties).toMatchObject({
      to: { type: "array", minItems: 1, maxItems: 100, items: { type: "string", maxLength: 320 } },
      bcc: { type: "array", default: [] },
    });
  });

  it("every action whose facts depend on a message reads it through lookup", () => {
    for (const action of outlookMailConnector.actions) {
      const needsMessage = "messageId" in ((actionInputSchema(action).properties as object) ?? {});
      if (needsMessage && Object.keys(action.facts).length > 0) expect(action.lookup, action.id).toBeTypeOf("function");
    }
  });
});

const SAMPLE_ARGS: Record<string, unknown> = {
  "outlook_mail.search_messages": {},
  "outlook_mail.get_message": { messageId: OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID },
  "outlook_mail.create_draft": {
    to: ["a@acme.com"],
    subject: "Hi",
    body: "",
    attachments: [{ filename: "a.txt", mimeType: "text/plain", contentBase64: "aGk=" }],
  },
  "outlook_mail.forward": { messageId: OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID, to: ["a@acme.com"] },
  "outlook_mail.send": { to: ["a@acme.com"], subject: "Hi", body: "" },
  "outlook_mail.delete_message": { messageId: OUTLOOK_MAIL_DEMO_INJECTION_MESSAGE_ID },
};

describe("outlook_mail condition fields", () => {
  it.each(outlookMailConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns",
    async (id, action) => {
      const client = new FakeOutlookMailClient({ messages: demoOutlookMailbox() });
      const facts = await deriveFacts(action, action.args.parse(SAMPLE_ARGS[id]), {
        client,
        tenantVerifiedDomains: ["acme.com"],
      });
      expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
      for (const [name, fact] of Object.entries(action.facts)) {
        const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
        expect(typeof facts[name], `${id} derived.${name}`).toBe(expected);
      }
      expect(() => conditionFields(action)).not.toThrow();
    },
  );

  it("lists forward's fields: derived facts first, then the note", () => {
    expect(
      conditionFields(findAction(outlookMailConnector, "outlook_mail.forward")!).map((f) => [f.field, f.kind]),
    ).toEqual([
      ["derived.external_recipients", "boolean"],
      ["derived.recipient_domains", "domains"],
      ["derived.recipient_count", "number"],
      ["derived.has_attachments", "boolean"],
      ["derived.attachment_count", "number"],
      ["args.note", "text"],
    ]);
  });
});
