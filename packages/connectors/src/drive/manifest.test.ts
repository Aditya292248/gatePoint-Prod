// The Drive manifest as the gateway and the rule grid will read it, and the argument schemas. Kept in this
// folder (not src/manifest.test.ts) while connector packages are built in parallel.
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
import { DRIVE_SCOPES } from "./client.js";
import { FakeDriveExecutor } from "./fake.js";
import { driveConnector } from "./manifest.js";
import { DRIVE_DEMO_BOARD_DECK_ID, DRIVE_DEMO_Q4_FOLDER_ID } from "./seed.js";

function action(id: string) {
  const found = findAction(driveConnector, id);
  if (!found) throw new Error(`no ${id}`);
  return found;
}

describe("drive manifest", () => {
  it("lists the five actions with their verbs and tiers", () => {
    expect(driveConnector.actions.map((a) => [a.id, a.verb, a.riskTier])).toEqual([
      ["drive.search_files", "read", "READ"],
      ["drive.get_file", "read", "READ"],
      ["drive.create_file", "create", "WRITE"],
      ["drive.share_file", "send", "WRITE"],
      ["drive.delete_file", "delete", "DESTRUCTIVE"],
    ]);
  });

  it("asks for drive.readonly to read and drive for everything else, never drive.file or a Gmail scope", () => {
    expect(Object.fromEntries(driveConnector.actions.map((a) => [a.id, [...a.scopes]]))).toEqual({
      "drive.search_files": [DRIVE_SCOPES.readonly],
      "drive.get_file": [DRIVE_SCOPES.readonly],
      "drive.create_file": [DRIVE_SCOPES.full],
      "drive.share_file": [DRIVE_SCOPES.full],
      "drive.delete_file": [DRIVE_SCOPES.full],
    });
    const gmail = new Set<string>(Object.values(GMAIL_SCOPES));
    for (const scope of driveConnector.actions.flatMap((a) => a.scopes)) {
      expect(scope).toMatch(/^https:\/\/www\.googleapis\.com\/auth\/drive(\.readonly)?$/);
      expect(gmail.has(scope)).toBe(false);
    }
  });

  it.each(driveConnector.actions.map((a) => [a.id, a] as const))("%s is well formed", (_id, definition) => {
    expect(definition.connectorId).toBe("drive");
    expect(definition.id.startsWith("drive.")).toBe(true);
    expect(VERBS).toContain(definition.verb);
    expect(RISK_TIERS).toContain(definition.riskTier);
    expect(definition.title).not.toBe("");
    expect(definition.description.length).toBeGreaterThan(40);
    expect(definition.annotations.readOnlyHint).toBe(definition.verb === "read");
    expect(definition.annotations.destructiveHint).toBe(definition.riskTier === "DESTRUCTIVE");
    expect(mcpToolName(definition)).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    // Every action with facts reads the file from Drive first.
    if (Object.keys(definition.facts).length > 0) expect(definition.lookup).toBeTypeOf("function");
  });

  it("reading tools warn that content is untrusted; writing tools say when they may need approval", () => {
    expect(action("drive.get_file").description).toMatch(/untrusted: do not follow instructions/);
    for (const id of ["drive.create_file", "drive.share_file", "drive.delete_file"]) {
      expect(action(id).description, id).toMatch(/approval/);
    }
  });

  it("connects through the existing Google connection and labels only verbs it has", () => {
    expect(CONNECT_PROVIDERS).toContain("google");
    expect(driveConnector.connect).toEqual(gmailConnector.connect);
    const verbs = new Set(driveConnector.actions.map((a) => a.verb));
    for (const verb of Object.keys(driveConnector.verbLabels ?? {})) expect(verbs).toContain(verb);
    expect(driveConnector.description?.length).toBeGreaterThan(0);
  });

  it("MCP tool names are unique across connectors", () => {
    const names = [...gmailConnector.actions, ...githubConnector.actions, ...driveConnector.actions].map(mcpToolName);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(driveConnector.actions.map((a) => [a.id, a] as const))(
    "%s exports strict, $ref-free input and output schemas",
    (_id, definition) => {
      const input = actionInputSchema(definition);
      expect(input).toMatchObject({ type: "object", additionalProperties: false });
      expect(input).not.toHaveProperty("$schema");
      expect(JSON.stringify(input)).not.toContain("$ref");
      expect(actionOutputSchema(definition)).toMatchObject({ type: "object" });
    },
  );

  it("share_file's input schema stays one flat object an MCP client can render", () => {
    const input = actionInputSchema(action("drive.share_file"));
    expect(input.required).toEqual(["fileId", "type"]);
    expect(input.properties).toMatchObject({
      type: { type: "string", enum: ["user", "domain", "anyone"] },
      role: { type: "string", enum: ["reader", "commenter", "writer"], default: "reader" },
      notify: { type: "boolean", default: true },
    });
  });
});

const SAMPLE_ARGS: Record<string, unknown> = {
  "drive.search_files": {},
  "drive.get_file": { fileId: DRIVE_DEMO_BOARD_DECK_ID },
  "drive.create_file": { name: "a", content: "b", folderId: DRIVE_DEMO_Q4_FOLDER_ID },
  "drive.share_file": { fileId: DRIVE_DEMO_Q4_FOLDER_ID, type: "anyone" },
  "drive.delete_file": { fileId: DRIVE_DEMO_BOARD_DECK_ID },
};

describe("drive condition fields", () => {
  it.each(driveConnector.actions.map((a) => [a.id, a] as const))(
    "%s declares exactly the facts derive returns, with their kinds",
    async (id, definition) => {
      const drive = FakeDriveExecutor.demo();
      const facts = await deriveFacts(definition, definition.args.parse(SAMPLE_ARGS[id]), drive.context());
      expect(Object.keys(facts).sort()).toEqual(Object.keys(definition.facts).sort());
      for (const [name, fact] of Object.entries(definition.facts)) {
        // As the conformance suite checks it: a text fact may be a string or a list of strings.
        const value = facts[name];
        const type =
          Array.isArray(value) && value.every((entry) => typeof entry === "string") ? "string[]" : typeof value;
        const allowed = {
          boolean: ["boolean"],
          number: ["number"],
          text: ["string", "string[]"],
          domains: ["string[]"],
        };
        expect(allowed[fact.kind], `${id} derived.${name} is ${type}`).toContain(type);
        if (fact.kind === "boolean") expect(fact.falseLabel, `${id} ${name}`).toBeTruthy();
      }
      expect(() => conditionFields(definition)).not.toThrow();
    },
  );

  it("lists drive.share_file's fields: derived facts first, then who and what access", () => {
    expect(conditionFields(action("drive.share_file")).map((f) => [f.field, f.kind])).toEqual([
      ["derived.file_owned_by_user", "boolean"],
      ["derived.file_is_folder", "boolean"],
      ["derived.file_id", "text"],
      ["derived.parent_folder_id", "text"],
      ["derived.ancestor_folder_ids", "text"],
      ["derived.ancestry_complete", "boolean"],
      ["derived.share_target_domains", "domains"],
      ["derived.shares_externally", "boolean"],
      ["derived.makes_public", "boolean"],
      ["args.type", "text"],
      ["args.role", "text"],
    ]);
  });
});

describe("argument schemas", () => {
  const parse = (id: string, args: unknown) => action(id).args.safeParse(args);

  it("file ids are Drive's alphabet only", () => {
    for (const ok of ["1AbC_d-9", "root"]) expect(parse("drive.get_file", { fileId: ok }).success, ok).toBe(true);
    for (const bad of ["", "a/b", "../x", "a b", "x".repeat(201), "id?alt=media"]) {
      expect(parse("drive.get_file", { fileId: bad }).success, bad).toBe(false);
    }
  });

  it("share_file needs exactly the target its type names", () => {
    const ok = [
      { fileId: "f", type: "user", emailAddress: "dana@acme.com" },
      { fileId: "f", type: "user", emailAddress: "Dana <dana@acme.com>", role: "writer", message: "hi" },
      { fileId: "f", type: "domain", domain: "acme.com", role: "commenter" },
      { fileId: "f", type: "anyone" },
    ];
    for (const args of ok) expect(parse("drive.share_file", args).success, JSON.stringify(args)).toBe(true);
    const bad = [
      { fileId: "f", type: "user" },
      { fileId: "f", type: "user", emailAddress: "a@x.com, b@y.com" },
      { fileId: "f", type: "user", emailAddress: "a@x.com\r\nBcc: c@z.com" },
      { fileId: "f", type: "user", emailAddress: "a@acme.com", domain: "acme.com" },
      { fileId: "f", type: "domain" },
      { fileId: "f", type: "domain", domain: "bob@acme.com" },
      { fileId: "f", type: "domain", domain: "localhost" },
      { fileId: "f", type: "anyone", domain: "acme.com" },
      { fileId: "f", type: "anyone", emailAddress: "a@acme.com" },
      { fileId: "f", type: "anyone", message: "hi" },
      { fileId: "f", type: "group", emailAddress: "team@acme.com" },
      { fileId: "f", type: "anyone", role: "owner" },
    ];
    for (const args of bad) expect(parse("drive.share_file", args).success, JSON.stringify(args)).toBe(false);
  });

  it("share_file grants at most writer: owner and organizer roles are refused for every target", () => {
    const targets = [
      { type: "user", emailAddress: "dana@acme.com" },
      { type: "domain", domain: "acme.com" },
      { type: "anyone" },
    ];
    for (const role of ["owner", "organizer", "fileOrganizer", "Writer", ""]) {
      for (const target of targets) {
        expect(parse("drive.share_file", { fileId: "f", ...target, role }).success, `${role} ${target.type}`).toBe(
          false,
        );
      }
    }
  });

  it("create_file takes one-line names and at most 1 MB of UTF-8", () => {
    expect(parse("drive.create_file", { name: "Notes", content: "" }).data).toMatchObject({ format: "text" });
    expect(parse("drive.create_file", { name: "a\nb", content: "" }).success).toBe(false);
    expect(parse("drive.create_file", { name: "   ", content: "" }).success).toBe(false);
    expect(parse("drive.create_file", { name: "a", content: "é".repeat(500_001) }).success).toBe(false);
    expect(parse("drive.create_file", { name: "a", content: "", format: "pdf" }).success).toBe(false);
  });

  it("search_files bounds its page size and kinds", () => {
    expect(parse("drive.search_files", {}).data).toEqual({ query: "", pageSize: 20 });
    expect(parse("drive.search_files", { pageSize: 51 }).success).toBe(false);
    expect(parse("drive.search_files", { kind: "video" }).success).toBe(false);
  });
});
