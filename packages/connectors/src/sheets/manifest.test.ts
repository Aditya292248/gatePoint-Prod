// The Sheets manifest as the gateway and the rule grid will read it. Kept in this folder rather than the
// shared src/manifest.test.ts so connector packages built in parallel do not edit the same file.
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
import { SHEETS_SCOPES } from "./client.js";
import { FakeSheetsClient } from "./fake.js";
import { sheetsConnector } from "./manifest.js";
import { demoSheets, SHEETS_DEMO_CUSTOMERS_ID } from "./seed.js";

const ID = SHEETS_DEMO_CUSTOMERS_ID;

describe("sheets manifest", () => {
  it("lists the five actions with their verbs and tiers", () => {
    expect(sheetsConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["sheets.list_sheets", "read", "READ"],
      ["sheets.read_range", "read", "READ"],
      ["sheets.append_rows", "create", "WRITE"],
      ["sheets.update_range", "update", "WRITE"],
      ["sheets.clear_range", "delete", "DESTRUCTIVE"],
    ]);
  });

  it("asks for the read-only scope to read and the spreadsheets scope to write", () => {
    const scopes = Object.fromEntries(sheetsConnector.actions.map((a) => [a.id, [...a.scopes]]));
    expect(scopes).toEqual({
      "sheets.list_sheets": [SHEETS_SCOPES.spreadsheetsReadonly],
      "sheets.read_range": [SHEETS_SCOPES.spreadsheetsReadonly],
      "sheets.append_rows": [SHEETS_SCOPES.spreadsheets],
      "sheets.update_range": [SHEETS_SCOPES.spreadsheets],
      "sheets.clear_range": [SHEETS_SCOPES.spreadsheets],
    });
    for (const scope of Object.values(scopes).flat()) {
      expect(scope).toMatch(/^https:\/\/www\.googleapis\.com\/auth\/spreadsheets(\.readonly)?$/);
      // No Drive scope: these actions never list or open other Drive files.
      expect(scope).not.toContain("drive");
    }
    // Shares the Google connection with Gmail without overlapping its scopes.
    const gmail = new Set<string>(Object.values(GMAIL_SCOPES));
    expect(Object.values(SHEETS_SCOPES).some((scope) => gmail.has(scope))).toBe(false);
  });

  it.each(sheetsConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, action) => {
    expect(action.connectorId).toBe("sheets");
    expect(action.id.startsWith("sheets.")).toBe(true);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(40);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(action)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // Reads need only the read-only scope; anything else needs the write scope.
    expect(action.scopes).toEqual(
      action.verb === "read" ? [SHEETS_SCOPES.spreadsheetsReadonly] : [SHEETS_SCOPES.spreadsheets],
    );
    // Every action is about one spreadsheet, so a rule can name it.
    expect(action.facts).toHaveProperty("spreadsheet_id");
  });

  it("descriptions tell the model what is untrusted, what becomes a formula and what may need approval", () => {
    expect(findAction(sheetsConnector, "sheets.read_range")?.description).toMatch(/untrusted/);
    for (const id of ["sheets.append_rows", "sheets.update_range"]) {
      expect(findAction(sheetsConnector, id)?.description, id).toMatch(/becomes a formula/);
      expect(findAction(sheetsConnector, id)?.description, id).toMatch(/approval/);
    }
    expect(findAction(sheetsConnector, "sheets.clear_range")?.description).toMatch(/version history/);
  });

  it("connects through the existing Google connection", () => {
    expect(CONNECT_PROVIDERS).toContain("google");
    expect(sheetsConnector.connect).toEqual(gmailConnector.connect);
    expect(sheetsConnector.connect).toEqual({ provider: "google", path: "/v1/connections/google/start" });
  });

  it("names only verbs it has, and describes itself", () => {
    const verbs = new Set(sheetsConnector.actions.map((action) => action.verb));
    for (const verb of Object.keys(sheetsConnector.verbLabels ?? {})) expect(verbs).toContain(verb);
    expect(Object.keys(sheetsConnector.verbLabels ?? {}).sort()).toEqual([...verbs].sort());
    expect(sheetsConnector.description?.length ?? 0).toBeGreaterThan(20);
  });

  it("MCP tool names are unique across connectors", () => {
    const names = [...gmailConnector.actions, ...githubConnector.actions, ...sheetsConnector.actions].map(mcpToolName);
    expect(new Set(names).size).toBe(names.length);
    expect(sheetsConnector.actions.map(mcpToolName)).toEqual([
      "sheets_list_sheets",
      "sheets_read_range",
      "sheets_append_rows",
      "sheets_update_range",
      "sheets_clear_range",
    ]);
  });

  it.each(sheetsConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports strict input and output schemas",
    (_id, action) => {
      const input = actionInputSchema(action);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(input).not.toHaveProperty("$schema");
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(input.required).toEqual(expect.arrayContaining(["spreadsheetId"]));
      expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
    },
  );

  it("update_range's input schema shows the model the shape of values", () => {
    const input = actionInputSchema(findAction(sheetsConnector, "sheets.update_range")!);
    expect(input.required).toEqual(["spreadsheetId", "range", "values"]);
    expect(input.properties).toMatchObject({
      spreadsheetId: { type: "string", maxLength: 500 },
      range: { type: "string", description: 'Top-left cell to write from, for example "Customers!G2"' },
      values: { type: "array", minItems: 1, maxItems: 1000, items: { type: "array", maxItems: 200 } },
    });
  });
});

const SAMPLE_ARGS: Record<string, unknown> = {
  "sheets.list_sheets": { spreadsheetId: ID },
  "sheets.read_range": { spreadsheetId: ID, range: "Customers!A1:B2" },
  "sheets.append_rows": { spreadsheetId: ID, range: "Customers", values: [["a"]] },
  "sheets.update_range": { spreadsheetId: ID, range: "Customers!G1", values: [["a"]] },
  "sheets.clear_range": { spreadsheetId: ID, range: "Customers!G1:G9" },
};

describe("sheets condition fields", () => {
  it.each(sheetsConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns",
    async (id, action) => {
      const client = new FakeSheetsClient({ spreadsheets: demoSheets() });
      const facts = await deriveFacts(action, action.args.parse(SAMPLE_ARGS[id]), {
        client,
        tenantVerifiedDomains: [],
      });
      expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
      for (const [name, fact] of Object.entries(action.facts)) {
        const expected = { boolean: "boolean", number: "number", text: "string", domains: "object" }[fact.kind];
        expect(typeof facts[name], `${id} derived.${name}`).toBe(expected);
      }
      expect(() => conditionFields(action)).not.toThrow();
    },
  );

  it("lists sheets.update_range's fields: derived facts only, the tab as Sheets names it, no raw range", () => {
    expect(conditionFields(findAction(sheetsConnector, "sheets.update_range")!)).toEqual([
      { field: "derived.spreadsheet_id", kind: "text", label: "Spreadsheet id" },
      { field: "derived.cells_written", kind: "number", label: "Number of cells written" },
      {
        field: "derived.writes_formula",
        kind: "boolean",
        label: "It writes a formula",
        falseLabel: "It writes only plain values",
      },
      {
        field: "derived.writes_external_formula",
        kind: "boolean",
        label: "It writes a formula that loads or links to web content (IMPORTXML, IMAGE, HYPERLINK and similar)",
        falseLabel: "It writes no formula that reaches the web",
      },
      { field: "derived.sheet_title", kind: "text", label: "Tab (its name as Sheets shows it)" },
      {
        field: "derived.overwrites_nonempty",
        kind: "boolean",
        label: "It overwrites cells that have data",
        falseLabel: "It writes only into empty cells",
      },
    ]);
  });

  // The raw range is not canonical ('payroll'!A1, a named range), so no rule may key on it.
  it("offers sheet_title, never the raw range, wherever an action takes a range", () => {
    for (const action of sheetsConnector.actions) {
      const fields = conditionFields(action).map((field) => field.field);
      expect(fields, action.id).not.toContain("args.range");
      const takesRange = "range" in (actionInputSchema(action).properties as object);
      expect(fields.includes("derived.sheet_title"), action.id).toBe(takesRange);
      if (takesRange) expect(action.target, action.id).toBeTypeOf("function");
    }
  });

  it("every action that takes a range looks it up first", () => {
    const withLookup = sheetsConnector.actions.filter((a) => a.lookup).map((a) => a.id);
    expect(withLookup).toEqual([
      "sheets.read_range",
      "sheets.append_rows",
      "sheets.update_range",
      "sheets.clear_range",
    ]);
  });
});
