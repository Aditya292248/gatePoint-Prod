import { describe, expect, it } from "vitest";

import { DEFAULT_CORS_ORIGINS, parseCorsOrigins, parsePositiveInt, parseTrustProxy } from "./httpConfig";

describe("parseCorsOrigins", () => {
  const withCredentials = { credentials: true };

  it("defaults to the local web-ui origin when unset", () => {
    expect(parseCorsOrigins(undefined, withCredentials)).toEqual(DEFAULT_CORS_ORIGINS);
  });

  it("parses a comma-separated list, trimming whitespace and trailing slashes", () => {
    expect(parseCorsOrigins(" https://app.example.com/ , http://localhost:5173", withCredentials)).toEqual([
      "https://app.example.com",
      "http://localhost:5173",
    ]);
  });

  it("normalizes to the serialized origin browsers send", () => {
    expect(parseCorsOrigins("https://App.Example.com,https://x.example.com:443", withCredentials)).toEqual([
      "https://app.example.com",
      "https://x.example.com",
    ]);
    expect(parseCorsOrigins("http://localhost:8080", withCredentials)).toEqual(["http://localhost:8080"]);
  });

  it("rejects '*' when credentials are enabled", () => {
    expect(() => parseCorsOrigins("*", withCredentials)).toThrow(/must not contain '\*'/);
    expect(() => parseCorsOrigins("https://app.example.com,*", withCredentials)).toThrow(/must not contain '\*'/);
  });

  it("allows '*' when credentials are disabled", () => {
    expect(parseCorsOrigins("*", { credentials: false })).toEqual(["*"]);
  });

  it("throws when set but empty instead of silently falling back", () => {
    expect(() => parseCorsOrigins("", withCredentials)).toThrow(/contains no origins/);
    expect(() => parseCorsOrigins(" , ", withCredentials)).toThrow(/contains no origins/);
  });

  it("rejects entries that are not bare origins", () => {
    expect(() => parseCorsOrigins("not a url", withCredentials)).toThrow(/not a valid origin/);
    expect(() => parseCorsOrigins("https://app.example.com/path", withCredentials)).toThrow(/without a path/);
    expect(() => parseCorsOrigins("https://app.example.com?a=1", withCredentials)).toThrow(/without a path/);
    expect(() => parseCorsOrigins("https://user:pw@app.example.com", withCredentials)).toThrow(/without a path/);
    expect(() => parseCorsOrigins("ftp://app.example.com", withCredentials)).toThrow(/http or https/);
  });
});

describe("parseTrustProxy", () => {
  it("is off by default", () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy("")).toBe(false);
    expect(parseTrustProxy("false")).toBe(false);
    expect(parseTrustProxy("0")).toBe(false);
  });

  it("parses true, hop counts and passes other values through", () => {
    expect(parseTrustProxy("true")).toBe(true);
    expect(parseTrustProxy("1")).toBe(1);
    expect(parseTrustProxy("loopback, 10.0.0.0/8")).toBe("loopback, 10.0.0.0/8");
  });
});

describe("parsePositiveInt", () => {
  it("uses the fallback when unset and parses valid values", () => {
    expect(parsePositiveInt(undefined, "X", 10)).toBe(10);
    expect(parsePositiveInt("25", "X", 10)).toBe(25);
  });

  it("rejects zero, negatives and non-integers", () => {
    expect(() => parsePositiveInt("0", "X", 10)).toThrow(/X must be a positive integer/);
    expect(() => parsePositiveInt("-1", "X", 10)).toThrow(/positive integer/);
    expect(() => parsePositiveInt("1.5", "X", 10)).toThrow(/positive integer/);
    expect(() => parsePositiveInt("ten", "X", 10)).toThrow(/positive integer/);
  });
});
