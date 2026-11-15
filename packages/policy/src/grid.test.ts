// gridConditionSchema: the condition rows of a permission-grid cell. Negative cases: unknown fields,
// paths that are not args.* or derived.*, regex, and values of the wrong shape are refused.
import { describe, expect, it } from "vitest";

import { gridConditionSchema, gridConditionsSchema } from "./grid.js";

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
