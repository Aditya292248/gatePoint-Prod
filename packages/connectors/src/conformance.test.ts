// The shared conformance suite: every connector exported from index.ts runs it, with no test code of
// its own. A connector folder is found from its `export * from "./<folder>/index.js"` line, and its
// manifest from what that folder exports, so adding the line is enough to put it under these checks.
//
// What a connector must get right before any gateway can run it:
// - ids: unique connector, action and MCP tool names; every action id is "<connector>.<action>";
// - each action has a valid verb and risk tier, declares the scopes it needs, and its args become an
//   MCP inputSchema of type object;
// - facts: derive returns exactly the facts the action declares, each of its declared kind, and an
//   action with a lookup fails closed: derive throws when it is called without ctx.upstream;
// - the connector's fake runs every action's example end to end (lookup, derive, execute, result);
// - its folder's exports never clash with another connector's under `export *`.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  GRID_KIND_OPERATORS,
  GRID_LIST_OPERATORS,
  gridConditionFormatProblem,
  gridConditionKindProblem,
  gridConditionSchema,
} from "@gatepoint/policy";
import { describe, expect, it } from "vitest";

import { CONNECTORS } from "./connectors.js";
import { actionFlags, actionPreview, actionSummary } from "./wording.js";
import {
  actionInputSchema,
  actionOutputSchema,
  CONNECT_PROVIDERS,
  CONNECTOR_ICONS,
  conditionFields,
  mcpToolName,
  RISK_TIERS,
  runAction,
  VERBS,
  type AnyActionDefinition,
  type ConnectorManifest,
} from "./types.js";

// The tenant every example runs as: the demo seeds' own domain.
const TENANT_DOMAINS = ["acme.com"];

const indexSource = readFileSync(fileURLToPath(new URL("./index.ts", import.meta.url)), "utf8");
const FOLDERS = [...indexSource.matchAll(/^export \* from "\.\/([\w-]+)\/index\.js";$/gm)].map((match) => match[1]);

const isManifest = (value: unknown): value is ConnectorManifest =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as ConnectorManifest).id === "string" &&
  typeof (value as ConnectorManifest).name === "string" &&
  Array.isArray((value as ConnectorManifest).actions);

interface ConnectorFolder {
  folder: string;
  exports: Record<string, unknown>;
  manifest: ConnectorManifest;
}

const connectors: ConnectorFolder[] = await Promise.all(
  FOLDERS.map(async (folder) => {
    // Loaded by path, so a new folder needs no import here.
    const exports = (await import(/* @vite-ignore */ `./${folder}/index.js`)) as Record<string, unknown>;
    const manifests = Object.values(exports).filter(isManifest);
    if (manifests.length !== 1) {
      throw new Error(`./${folder}/index.js must export exactly one connector manifest, not ${manifests.length}`);
    }
    return { folder, exports, manifest: manifests[0] };
  }),
);
const manifests = connectors.map((connector) => connector.manifest);
const actions = manifests.flatMap((manifest) => manifest.actions.map((action) => [manifest, action] as const));
const byAction = (list: readonly (readonly [ConnectorManifest, AnyActionDefinition])[]) =>
  list.map(([manifest, action]) => [action.id, manifest, action] as const);

// Arguments that carry an email's text, a note or a file's contents: never part of a summary.
const BODY_LIKE_ARGS = ["body", "note", "content", "description", "html", "text"];

const FACT_TYPES = { boolean: ["boolean"], number: ["number"], text: ["string", "string[]"], domains: ["string[]"] };
const typeOf = (value: unknown) =>
  Array.isArray(value) ? (value.every((entry) => typeof entry === "string") ? "string[]" : "array") : typeof value;

describe("connector discovery", () => {
  it("finds every connector folder index.ts exports", () => {
    expect(FOLDERS.length).toBeGreaterThan(0);
    expect(FOLDERS).toEqual(expect.arrayContaining(["gmail", "github"]));
  });

  it("every connector the gateway runs (CONNECTORS) is an exported, conforming connector", () => {
    for (const manifest of CONNECTORS) expect(manifests).toContain(manifest);
  });
});

describe("ids", () => {
  it("connector ids are unique and lowercase", () => {
    const ids = manifests.map((manifest) => manifest.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("action ids and MCP tool names are unique across connectors", () => {
    const ids = actions.map(([, action]) => action.id);
    const toolNames = actions.map(([, action]) => mcpToolName(action));
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(toolNames).size).toBe(toolNames.length);
    for (const name of toolNames) expect(name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  });

  it("no two connector folders export the same name, so `export *` drops nothing", () => {
    const owner = new Map<string, string>();
    for (const { folder, exports } of connectors) {
      for (const name of Object.keys(exports)) {
        expect(owner.get(name), `${name} is exported by both ${owner.get(name)} and ${folder}`).toBeUndefined();
        owner.set(name, folder);
      }
    }
  });
});

describe.each(connectors.map(({ folder, manifest }) => [folder, manifest] as const))("%s manifest", (_, manifest) => {
  it("describes itself for the dashboard", () => {
    expect(manifest.name).not.toBe("");
    expect(manifest.description?.length ?? 1).toBeGreaterThan(0);
    const verbs = new Set(manifest.actions.map((action) => action.verb));
    for (const verb of Object.keys(manifest.verbLabels ?? {})) expect(verbs).toContain(verb);
    if (manifest.icon !== undefined) expect(CONNECTOR_ICONS).toContain(manifest.icon);
    expect(manifest.actions.length).toBeGreaterThan(0);
  });

  it("connects through a known provider and a gateway path", () => {
    if (!manifest.connect) return;
    expect(CONNECT_PROVIDERS as readonly string[]).toContain(manifest.connect.provider);
    expect(manifest.connect.path).toMatch(/^\/v1\/connections\/[a-z0-9_-]+\/start$/);
  });

  it("ships a fake and an example for every action", () => {
    expect(manifest.fake, `${manifest.id} has no fake()`).toBeTypeOf("function");
    for (const action of manifest.actions) expect(action.example, `${action.id} has no example`).toBeDefined();
  });
});

describe.each(byAction(actions))("%s", (id, manifest, action) => {
  it("is well formed", () => {
    expect(action.connectorId).toBe(manifest.id);
    expect(id.startsWith(`${manifest.id}.`)).toBe(true);
    expect(id.slice(manifest.id.length + 1)).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(VERBS).toContain(action.verb);
    expect(RISK_TIERS).toContain(action.riskTier);
    expect(action.title).not.toBe("");
    expect(action.description.length).toBeGreaterThan(20);
    expect(action.annotations.readOnlyHint).toBe(action.verb === "read");
    expect(action.annotations.destructiveHint).toBe(action.riskTier === "DESTRUCTIVE");
  });

  it("declares the scopes it needs", () => {
    expect(action.scopes.length).toBeGreaterThan(0);
    for (const scope of action.scopes) expect(scope).toMatch(/^\S+$/);
    expect(new Set(action.scopes).size).toBe(action.scopes.length);
  });

  it("exports an MCP inputSchema of type object, and an object output schema", () => {
    const input = actionInputSchema(action);
    // Strict: an argument the action does not know is refused, never passed on.
    expect(input).toMatchObject({ type: "object", additionalProperties: false });
    expect(typeof (input.properties ?? {})).toBe("object");
    expect(input).not.toHaveProperty("$schema");
    expect(JSON.stringify(input)).not.toContain("$ref");
    expect(actionOutputSchema(action)).toMatchObject({ type: "object" });
  });

  it("offers condition fields of known kinds, and presets that fit them", () => {
    const fields = conditionFields(action);
    for (const preset of action.presets ?? []) {
      const field = fields.find((candidate) => candidate.field === preset.field);
      expect(field, `${id} preset ${preset.id} tests ${preset.field}`).toBeDefined();
      expect(GRID_KIND_OPERATORS[field!.kind] as readonly string[]).toContain(preset.operator);
      if (GRID_LIST_OPERATORS.has(preset.operator)) {
        expect(preset.value).toBeUndefined();
        expect(preset.entryLabel).toBeTruthy();
        expect(Object.values(preset.sentences).every((sentence) => sentence.includes("{values}"))).toBe(true);
      } else {
        expect(field!.kind).toBe("boolean");
        expect(typeof preset.value).toBe("boolean");
      }
    }
    const presetIds = (action.presets ?? []).map((preset) => preset.id);
    expect(new Set(presetIds).size).toBe(presetIds.length);
  });

  it("starts from default rows the Permissions page could have saved", () => {
    const fields = conditionFields(action);
    for (const [index, condition] of (action.defaultCell?.conditions ?? []).entries()) {
      expect(gridConditionSchema.safeParse(condition).success, `${id} default row ${index + 1}`).toBe(true);
      const field = fields.find((candidate) => candidate.field === condition.field);
      expect(field, `${id} default row ${index + 1} tests ${condition.field}`).toBeDefined();
      expect(gridConditionKindProblem(condition, field!.kind)).toBeNull();
      if (field!.format) expect(gridConditionFormatProblem(condition, field!.format)).toBeNull();
    }
  });

  it("declares facts the gateway can explain and re-check", () => {
    for (const [name, fact] of Object.entries(action.facts)) {
      if (fact.askReason !== undefined) expect(fact.askReason, `${id} derived.${name}`).toMatch(/^(when|because) \S/);
      // Only a number can count down with time, by a positive step.
      if (fact.countsDownEveryMs !== undefined) {
        expect(fact.kind, `${id} derived.${name}`).toBe("number");
        expect(fact.countsDownEveryMs).toBeGreaterThan(0);
      }
      // "" stands for "not narrowed" only on a text fact.
      if (fact.emptyMeansAll) expect(fact.kind, `${id} derived.${name}`).toBe("text");
      // The twin is another fact of this action that a rule's values fit the same way.
      if (fact.alsoChecks !== undefined) {
        const twin = action.facts[fact.alsoChecks];
        expect(twin, `${id} derived.${name} alsoChecks ${fact.alsoChecks}`).toBeDefined();
        expect(fact.alsoChecks).not.toBe(name);
        expect([twin?.kind, twin?.format]).toEqual([fact.kind, fact.format]);
        expect(twin?.alsoChecks, `${id} derived.${fact.alsoChecks} must not chain`).toBeUndefined();
      }
    }
  });

  it("words its example for reviewers without message bodies or file contents", async () => {
    const args = action.args.parse(action.example) as Record<string, unknown>;
    const client = manifest.fake!();
    const { facts, target } = await runAction(
      action,
      { client, tenantVerifiedDomains: TENANT_DOMAINS },
      action.example,
    );
    const lines = [actionSummary(action, args, target ?? null), actionPreview(action, facts)];
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(0);
      for (const field of BODY_LIKE_ARGS) {
        const value = args[field];
        if (typeof value === "string" && value.length > 0)
          expect(line, `${id} shows args.${field}`).not.toContain(value);
      }
    }
    for (const flag of actionFlags(action, facts)) {
      expect(flag.code).toMatch(/^[a-z][a-z_]*$/);
      expect(flag.label.length).toBeGreaterThan(0);
    }
  });

  it("fails closed: with a lookup, derive throws when called without ctx.upstream", () => {
    if (!action.lookup) return;
    const args = action.args.parse(action.example);
    expect(() => action.derive(args, { tenantVerifiedDomains: TENANT_DOMAINS })).toThrow();
  });

  it("runs its example against the connector's fake, deriving exactly the facts it declares", async () => {
    const client = manifest.fake!();
    const { facts, result } = await runAction(
      action,
      { client, tenantVerifiedDomains: TENANT_DOMAINS },
      action.example,
    );
    expect(Object.keys(facts).sort()).toEqual(Object.keys(action.facts).sort());
    for (const [name, fact] of Object.entries(action.facts)) {
      expect(FACT_TYPES[fact.kind], `${id} derived.${name} is ${typeOf(facts[name])}`).toContain(typeOf(facts[name]));
    }
    expect(result).toBeDefined();
  });
});
