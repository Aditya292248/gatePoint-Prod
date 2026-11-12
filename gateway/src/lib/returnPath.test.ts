import { describe, expect, it } from "vitest";

import { MAX_RETURN_PATH_LENGTH, safeReturnPath } from "./returnPath";

describe("safeReturnPath", () => {
  it.each([
    ["/connect/consent?request=abc", "/connect/consent?request=abc"],
    ["/home", "/home"],
    ["/", "/"],
    ["/permissions#grid", "/permissions#grid"],
    // Encoded slashes stay encoded in the path: still on the web app's origin.
    ["/%2F%2Fevil.example", "/%2F%2Fevil.example"],
    ["/a/../home", "/home"],
  ])("accepts %s as %s", (value, expected) => {
    expect(safeReturnPath(value)).toBe(expected);
  });

  it.each([
    ["an absolute https URL", "https://evil.example/x"],
    ["an absolute http URL", "http://evil.example"],
    ["a protocol-relative URL", "//evil.example"],
    ["a protocol-relative URL with a path", "//evil.example/connect/consent"],
    ["a backslash after the slash", "/\\evil.example"],
    ["two leading backslashes", "\\\\evil.example"],
    ["a backslash later in the path", "/connect\\..\\..\\evil"],
    ["a tab between the slashes", "/\t/evil.example"],
    ["a newline between the slashes", "/\n/evil.example"],
    ["a space", "/ /evil.example"],
    ["a NUL byte", "/home\u0000"],
    ["a javascript: URL", "javascript:alert(1)"],
    ["a data: URL", "data:text/html,hi"],
    ["no leading slash", "home"],
    ["a dot segment that collapses to //", "/.//evil.example"],
    ["dot segments that collapse to //", "/a/..//evil.example"],
    ["an empty string", ""],
  ])("rejects %s", (_name, value) => {
    expect(safeReturnPath(value)).toBeUndefined();
  });

  it("rejects non-strings and overlong paths", () => {
    expect(safeReturnPath(undefined)).toBeUndefined();
    expect(safeReturnPath(["/home"])).toBeUndefined();
    expect(safeReturnPath(42)).toBeUndefined();
    expect(safeReturnPath(`/${"a".repeat(MAX_RETURN_PATH_LENGTH)}`)).toBeUndefined();
  });
});
