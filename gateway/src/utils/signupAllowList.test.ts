// SIGNUP_ALLOWED_EMAILS parsing and matching. Negative cases: an address outside the list, a
// lookalike domain (acme.com.evil.test, notacme.com), a subdomain of a listed domain, and an
// address that only shares the local part are not allowed; malformed entries are reported.
import { describe, expect, it } from "vitest";

import { isEmailAllowedBy, parseSignupAllowList, type SignupAllowList } from "./signupAllowList";

function parse(raw: string | undefined): { list: SignupAllowList | null; issues: string[] } {
  const issues: string[] = [];
  return { list: parseSignupAllowList(raw, issues), issues };
}

function listOf(raw: string): SignupAllowList {
  const { list, issues } = parse(raw);
  expect(issues).toEqual([]);
  expect(list).not.toBeNull();
  return list!;
}

describe("parseSignupAllowList", () => {
  it("returns no list for unset, empty or blank values", () => {
    for (const raw of [undefined, "", "  \t "]) {
      expect(parse(raw)).toEqual({ list: null, issues: [] });
    }
  });

  it("trims and lowercases entries and skips empty pieces", () => {
    const list = listOf("  Priya@Acme.COM ,, @Example.org ,");
    expect([...list.emails]).toEqual(["priya@acme.com"]);
    expect([...list.domains]).toEqual(["example.org"]);
  });

  it("stores Unicode domains in punycode", () => {
    const list = listOf("@Bücher.de, hans@ÉCOLE.fr");
    expect([...list.domains]).toEqual(["xn--bcher-kva.de"]);
    expect([...list.emails]).toEqual(["hans@xn--cole-9oa.fr"]);
  });

  it.each([
    ["a bare domain", "acme.com"],
    ["a wildcard", "*@acme.com"],
    ["two @", "a@b@acme.com"],
    ["no domain", "priya@"],
    ["a lone @", "@"],
    ["a single-label domain", "@localhost"],
    ["a space in the local part", "pri ya@acme.com"],
    ["a display name", "Priya <priya@acme.com>"],
    ["a semicolon list", "a@x.com; b@y.com"],
    ["a domain with a path", "@acme.com/x"],
  ])("reports %s", (_name, entry) => {
    const { list, issues } = parse(`ok@fine.com, ${entry}`);
    expect(list).toBeNull();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain(`SIGNUP_ALLOWED_EMAILS entry "${entry}"`);
  });

  it("reports a value that is only commas", () => {
    const { list, issues } = parse(" , ");
    expect(list).toBeNull();
    expect(issues[0]).toContain("has no entries");
  });
});

describe("isEmailAllowedBy", () => {
  const list = listOf("priya@acme.com, @example.org, @bücher.de");

  it("allows anyone when there is no list", () => {
    expect(isEmailAllowedBy(null, "anyone@anywhere.test")).toBe(true);
  });

  it("allows listed addresses and any address in a listed domain, whatever the case or spacing", () => {
    expect(isEmailAllowedBy(list, "priya@acme.com")).toBe(true);
    expect(isEmailAllowedBy(list, "  PRIYA@Acme.Com ")).toBe(true);
    expect(isEmailAllowedBy(list, "someone@example.org")).toBe(true);
    expect(isEmailAllowedBy(list, "Someone@EXAMPLE.ORG")).toBe(true);
    expect(isEmailAllowedBy(list, "hans@xn--bcher-kva.de")).toBe(true);
    expect(isEmailAllowedBy(list, "hans@BÜCHER.de")).toBe(true);
  });

  it.each([
    ["another address at a listed address's domain", "omar@acme.com"],
    ["the listed local part at another domain", "priya@evil.test"],
    ["a lookalike suffix", "priya@acme.com.evil.test"],
    ["a lookalike prefix", "someone@notexample.org"],
    ["a subdomain of a listed domain", "someone@mail.example.org"],
    ["no domain", "priya"],
    ["an empty local part", "@example.org"],
  ])("refuses %s", (_name, email) => {
    expect(isEmailAllowedBy(list, email)).toBe(false);
  });
});
