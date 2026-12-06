// gridConditionSchema: the condition rows of a permission-grid cell. Negative cases: unknown fields,
// paths that are not args.* or derived.*, regex, and values of the wrong shape are refused.
import { describe, expect, it } from "vitest";

import { evaluatePolicies, toLoadedPolicies } from "./engine.js";
import {
  gridConditionFormatProblem,
  gridConditionKindProblem,
  gridConditionSchema,
  gridConditionsSchema,
  isRepositoryName,
  normalizeRepositoryName,
  type GridFieldKind,
} from "./grid.js";

const external = { field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" };

describe("gridConditionSchema", () => {
  it.each([
    ["a derived boolean", external],
    ["an argument prefix", { field: "args.subject", operator: "prefix", value: "[internal]", effect: "ALLOW" }],
    ["a domain list", { field: "args.to", operator: "any_domain_not_in", value: ["acme.com"], effect: "BLOCK" }],
    ["a number", { field: "derived.recipient_count", operator: "greater_than", value: 10, effect: "ASK" }],
    ["a presence check", { field: "args.note", operator: "exists", effect: "ASK" }],
  ])("accepts %s", (_label, condition) => {
    expect(gridConditionSchema.safeParse(condition).success).toBe(true);
  });

  it.each([
    ["a jsonpath instead of a field", { ...external, field: "$.derived.external_recipients" }],
    ["a field outside args and derived", { ...external, field: "meta.stage" }],
    ["a nested field", { ...external, field: "args.to.0" }],
    ["the regex operator", { ...external, operator: "regex", value: ".*" }],
    ["an unknown effect", { ...external, effect: "REDACT" }],
    ["an unknown property", { ...external, jsonpath: "$.x" }],
    ["a list operator with one value", { ...external, operator: "in", value: "acme.com" }],
    ["an empty list", { ...external, operator: "in", value: [] }],
    ["a domain list with a non-domain", { ...external, operator: "any_domain_in", value: ["not a domain"] }],
    ["a number operator with a string", { ...external, operator: "greater_than", value: "10" }],
    ["a presence check with a value", { ...external, operator: "exists", value: true }],
    ["a missing value", { field: "args.subject", operator: "equals", effect: "ASK" }],
  ])("refuses %s", (_label, condition) => {
    expect(gridConditionSchema.safeParse(condition).success).toBe(false);
  });

  it("caps the number of rows in a cell", () => {
    expect(gridConditionsSchema.safeParse(Array.from({ length: 25 }, () => external)).success).toBe(true);
    expect(gridConditionsSchema.safeParse(Array.from({ length: 26 }, () => external)).success).toBe(false);
  });
});

describe("gridConditionKindProblem", () => {
  const row = (field: string, operator: string, value?: unknown) =>
    gridConditionSchema.parse({ field, operator, ...(value === undefined ? {} : { value }), effect: "ASK" });

  it.each([
    ["boolean", row("derived.external_recipients", "equals", true)],
    ["boolean", row("derived.external_recipients", "equals", false)],
    ["number", row("derived.recipient_count", "greater_than", 3)],
    ["number", row("derived.attachment_count", "equals", 0)],
    ["text", row("args.subject", "contains", "invoice")],
    ["text", row("args.subject", "contains_any", ["invoice", "payment"])],
    ["text", row("args.subject", "prefix", "[secret]")],
    ["text", row("derived.repo", "in", ["acme/web"])],
    ["text", row("derived.repo", "not_in", ["acme/web", "acme/docs"])],
    ["domains", row("derived.recipient_domains", "any_domain_not_in", ["acme.com"])],
    ["domains", row("derived.recipient_domains", "any_domain_in", ["evil.com"])],
  ] as const)("accepts a %s row the builder makes", (kind, condition) => {
    expect(gridConditionKindProblem(condition, kind as GridFieldKind)).toBeNull();
  });

  it.each([
    ["a presence check", "text", row("args.note", "exists")],
    ["a domain operator on text", "text", row("args.subject", "any_domain_not_in", ["acme.com"])],
    ["text compared as a boolean", "boolean", row("derived.external_recipients", "equals", "true")],
    ["a number written as text", "number", row("derived.recipient_count", "equals", "3")],
    ["a negative number", "number", row("derived.recipient_count", "greater_than", -1)],
    ["blank text", "text", row("args.subject", "contains", "  ")],
    ["a blank entry in a text list", "text", row("args.subject", "contains_any", ["a", ""])],
    ["a blank entry in a not_in list", "text", row("derived.repo", "not_in", ["acme/web", " "])],
    ["a number in a text list", "text", row("derived.repo", "in", [1])],
    ["a number compared with text operators", "number", row("derived.recipient_count", "prefix", "1")],
    ["a text operator on domains", "domains", row("derived.recipient_domains", "contains", "acme.com")],
  ] as const)("refuses %s", (_label, kind, condition) => {
    expect(gridConditionKindProblem(condition, kind as GridFieldKind)).toMatch(/./);
  });
});

describe("repository format", () => {
  const row = (operator: string, value: unknown) =>
    gridConditionSchema.parse({ field: "derived.repo", operator, value, effect: "BLOCK" });

  it.each([
    ["Acme/Web", "acme/web"],
    ["  acme/web  ", "acme/web"],
    ["acme/web/", "acme/web"],
    ["acme/web//", "acme/web"],
    ["acme/web.git", "acme/web"],
    ["https://github.com/Acme/Web", "acme/web"],
    ["acme/my.repo_name-2", "acme/my.repo_name-2"],
  ])("normalizes %j to %j", (typed, canonical) => {
    expect(normalizeRepositoryName(typed)).toBe(canonical);
    expect(isRepositoryName(canonical)).toBe(true);
  });

  it.each([
    "acme",
    "acme/",
    "/web",
    "acme/web/extra",
    "-acme/web",
    "acme--x/web",
    "acme/..",
    "acme/.",
    "acme/web evil",
  ])("is not a repository: %j", (value) => {
    expect(isRepositoryName(normalizeRepositoryName(value))).toBe(false);
  });

  it("accepts canonical repositories for whole-value operators", () => {
    expect(gridConditionFormatProblem(row("not_in", ["acme/web", "acme/docs"]), "repository")).toBeNull();
    expect(gridConditionFormatProblem(row("in", ["acme/web"]), "repository")).toBeNull();
    expect(gridConditionFormatProblem(row("equals", "acme/web"), "repository")).toBeNull();
  });

  // The fact is lowercase owner/name, so any other spelling would never match: a Block row on
  // "Acme/Web" or "acme/web/" would let every call through.
  it.each([
    ["different case", row("in", ["Acme/Web"])],
    ["a trailing slash", row("in", ["acme/web/"])],
    ["a .git suffix", row("equals", "acme/web.git")],
    ["no owner", row("not_in", ["web"])],
    ["one bad entry among good ones", row("not_in", ["acme/web", "ACME/DOCS"])],
  ])("refuses %s", (_label, condition) => {
    expect(gridConditionFormatProblem(condition, "repository")).toMatch(/lowercase owner\/name/);
  });

  it("says what to write instead", () => {
    expect(gridConditionFormatProblem(row("in", ["Acme/Web/"]), "repository")).toContain('write "acme/web"');
  });

  it("lets prefix rows hold part of a name, in lowercase", () => {
    expect(gridConditionFormatProblem(row("prefix", "acme/"), "repository")).toBeNull();
    expect(gridConditionFormatProblem(row("prefix", "Acme/"), "repository")).toMatch(/lowercase/);
  });
});

describe("upper_case and lower_case formats", () => {
  const row = (operator: string, value: unknown) =>
    gridConditionSchema.parse({ field: "derived.team_key", operator, value, effect: "BLOCK" });

  // A Linear team key is derived as "SEC": a Block row on "sec" would never match and let every call
  // through, so it is refused instead.
  it("refuses a value in the other case, in any entry of a list", () => {
    expect(gridConditionFormatProblem(row("in", ["ENG", "SEC"]), "upper_case")).toBeNull();
    expect(gridConditionFormatProblem(row("equals", "sec"), "upper_case")).toBe(
      'needs upper case text, as this field is compared in upper case ("SEC")',
    );
    expect(gridConditionFormatProblem(row("not_in", ["ENG", "Sec"]), "upper_case")).toMatch(/upper case/);
    expect(gridConditionFormatProblem(row("prefix", "se"), "upper_case")).toMatch(/upper case/);
  });

  it("lower_case is the same rule the other way", () => {
    expect(gridConditionFormatProblem(row("equals", "completed"), "lower_case")).toBeNull();
    expect(gridConditionFormatProblem(row("in", ["Completed"]), "lower_case")).toMatch(/lower case \("completed"\)/);
  });

  it("leaves booleans and numbers alone", () => {
    expect(gridConditionFormatProblem(row("equals", true), "upper_case")).toBeNull();
  });
});

describe("text in / not_in in the engine", () => {
  // "Only these repositories" compiles to a not_in Block row; a lookalike name must not pass as one
  // of the list, which contains_any would let it.
  const policyJson = {
    policy_id: "only-repos",
    schema_version: "1",
    name: "only repos",
    scope: { tenant_id: "tenant-1" },
    default_effect: "allow",
    rules: [
      {
        id: "only",
        phase: "request",
        match: [{ jsonpath: "$.derived.repo", operator: "not_in", values: ["acme/web"] }],
        effect: "deny",
      },
    ],
  };
  const policies = toLoadedPolicies([
    {
      id: "p",
      tenantId: "tenant-1",
      agentId: null,
      toolId: null,
      version: 1,
      policyIdentifier: "p",
      name: "p",
      policyJson,
    },
  ]);
  const decide = (repo: string | undefined) =>
    evaluatePolicies(policies, {
      tenantId: "tenant-1",
      agentId: "agent-1",
      toolId: "github.commit_file",
      phase: "request",
      payload: { derived: repo === undefined ? {} : { repo } },
    }).decision.effect;

  it.each([
    ["the listed repository", "acme/web", "allow"],
    ["a lookalike with a suffix", "acme/web-evil", "deny"],
    ["a lookalike prefix", "acme/we", "deny"],
    ["another owner", "evil/web", "deny"],
    ["no repository at all", undefined, "deny"],
  ])("%s -> %s", (_label, repo, effect) => {
    expect(decide(repo)).toBe(effect);
  });
});
