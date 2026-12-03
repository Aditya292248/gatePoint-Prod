// The Notion manifest as the gateway and the rule grid read it: actions, verbs, capabilities, JSON Schemas
// and condition fields. (Kept in this folder; the shared src/manifest.test.ts is left to the wiring PR.)
import { describe, expect, it } from "vitest";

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
import { NOTION_CAPABILITIES } from "./client.js";
import { FakeNotionClient } from "./fake.js";
import { notionConnector } from "./manifest.js";
import {
  demoNotion,
  NOTION_DEMO_CONTRACTOR_RATES_PAGE,
  NOTION_DEMO_ONCALL_PAGE,
  NOTION_DEMO_RUNBOOKS_PAGE,
} from "./seed.js";

const actions = notionConnector.actions.map((a) => [a.id, a] as const);

describe("notion manifest", () => {
  it("lists the five actions with their verbs and tiers", () => {
    expect(notionConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["notion.search", "read", "READ"],
      ["notion.get_page", "read", "READ"],
      ["notion.create_page", "create", "WRITE"],
      ["notion.append_blocks", "update", "WRITE"],
      ["notion.archive_page", "delete", "DESTRUCTIVE"],
    ]);
  });

  it("asks for the integration capabilities each action needs", () => {
    const { readContent, insertContent, updateContent } = NOTION_CAPABILITIES;
    expect(Object.fromEntries(notionConnector.actions.map((a) => [a.id, [...a.scopes].sort()]))).toEqual({
      "notion.search": [readContent],
      "notion.get_page": [readContent],
      "notion.create_page": [insertContent, readContent],
      "notion.append_blocks": [insertContent, readContent],
      "notion.archive_page": [readContent, updateContent],
    });
  });

  it.each(actions)("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("notion");
    expect(action.id.startsWith("notion.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // Every action that names a page reads where it sits from Notion first.
    if (Object.keys(action.facts).length > 0) expect(action.lookup).toBeTypeOf("function");
  });

  it("tells the model page content is untrusted wherever it reads some", () => {
    expect(findAction(notionConnector, "notion.search")?.description).toMatch(/untrusted/);
    expect(findAction(notionConnector, "notion.get_page")?.description).toMatch(/untrusted/);
  });

  it("describes itself for the dashboard and connects through the notion provider", () => {
    expect(CONNECT_PROVIDERS).toContain("notion");
    expect(notionConnector.connect).toEqual({ provider: "notion", path: "/v1/connections/notion/start" });
    const verbs = new Set(notionConnector.actions.map((a) => a.verb));
    expect(Object.keys(notionConnector.verbLabels ?? {}).sort()).toEqual([...verbs].sort());
    expect(notionConnector.description).toMatch(/pages you share with Gatepoint/);
  });

  it("MCP tool names are unique", () => {
    const names = notionConnector.actions.map(mcpToolName);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([
      "notion_search",
      "notion_get_page",
      "notion_create_page",
      "notion_append_blocks",
      "notion_archive_page",
    ]);
  });
});

describe("notion JSON Schemas", () => {
  it.each(actions)("%s exports strict input and output schemas", (_id, action) => {
    const input = actionInputSchema(action);
    expect(input).toMatchObject({ type: "object", additionalProperties: false });
    expect(JSON.stringify(input)).not.toContain("$ref");
    expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
  });

  it("marks required fields, defaults and block types the way an MCP client needs them", () => {
    const create = actionInputSchema(findAction(notionConnector, "notion.create_page")!);
    expect(create.required).toEqual(["parentId", "title"]);
    expect(create.properties).toMatchObject({
      parentId: { type: "string" },
      parentType: { type: "string", enum: ["page", "database"], default: "page" },
      title: { type: "string", minLength: 1, maxLength: 2000 },
      content: {
        type: "array",
        maxItems: 100,
        default: [],
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: { enum: expect.arrayContaining(["paragraph", "to_do", "code", "divider"]), default: "paragraph" },
            text: { type: "string", maxLength: 6000 },
          },
        },
      },
    });

    const append = actionInputSchema(findAction(notionConnector, "notion.append_blocks")!);
    expect(append.required).toEqual(["pageId", "content"]);
    expect(append.properties).toMatchObject({ content: { minItems: 1, maxItems: 100 } });

    const search = actionInputSchema(findAction(notionConnector, "notion.search")!);
    expect(search.required).toBeUndefined();
    expect(search.properties).toMatchObject({ pageSize: { type: "integer", minimum: 1, maximum: 50, default: 10 } });
  });
});

const SAMPLE_ARGS: Record<string, unknown> = {
  "notion.search": {},
  "notion.get_page": { pageId: NOTION_DEMO_CONTRACTOR_RATES_PAGE },
  "notion.create_page": { parentId: NOTION_DEMO_RUNBOOKS_PAGE, title: "New", content: [{ text: "https://x.example" }] },
  "notion.append_blocks": { pageId: NOTION_DEMO_ONCALL_PAGE, content: [{ text: "Hi" }] },
  "notion.archive_page": { pageId: NOTION_DEMO_ONCALL_PAGE },
};

// A list fact is "text" in the grid (contains / contains any match one element), so it may be an array.
const LIST_FACTS = new Set(["ancestor_ids"]);

describe("notion condition fields", () => {
  it.each(actions)("%s declares exactly the facts derive returns", async (id, action) => {
    const client = new FakeNotionClient(demoNotion());
    const facts = await deriveFacts(action, action.args.parse(SAMPLE_ARGS[id]), {
      client,
      tenantVerifiedDomains: ["acme.com"],
    });
    expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
    for (const [name, fact] of Object.entries(action.facts)) {
      const value = facts[name];
      if (LIST_FACTS.has(name) || fact.kind === "domains") {
        expect(Array.isArray(value), `${id} derived.${name}`).toBe(true);
        expect((value as unknown[]).every((item) => typeof item === "string")).toBe(true);
        continue;
      }
      const expected = { boolean: "boolean", number: "number", text: "string" }[fact.kind];
      expect(typeof value, `${id} derived.${name}`).toBe(expected);
    }
    expect(() => conditionFields(action)).not.toThrow();
  });

  it("lists notion.append_blocks's fields: page location first, then links", () => {
    expect(conditionFields(findAction(notionConnector, "notion.append_blocks")!).map((f) => [f.field, f.kind])).toEqual(
      [
        ["derived.page_id", "text"],
        ["derived.parent_type", "text"],
        ["derived.ancestor_ids", "text"],
        ["derived.ancestry_complete", "boolean"],
        ["derived.shared_to_web", "boolean"],
        ["derived.is_top_level", "boolean"],
        ["derived.contains_external_links", "boolean"],
        ["derived.link_domains", "domains"],
      ],
    );
  });

  it("boolean facts read both ways", () => {
    for (const action of notionConnector.actions) {
      for (const fact of Object.values(action.facts)) {
        if (fact.kind === "boolean") expect(fact.falseLabel).toBeTruthy();
      }
    }
  });
});
