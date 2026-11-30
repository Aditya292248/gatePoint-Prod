import { describe, expect, it } from "vitest";

import { decodePageCursor, encodePageCursor, type PageCursorScope } from "./pageCursor";

process.env.ROOT_ADMIN_TOKEN ??= "page-cursor-test-root-token";

const invalid = expect.objectContaining({ status: 400, code: "invalid_cursor" });
const scopeA: PageCursorScope = { tenantId: "tenant-a", filters: { kind: ["call.requested", "rule.changed"] } };
const at = "2026-11-29T00:00:00.000Z";

/** The cursor with its position replaced, keeping the original signature. */
function forge(cursor: string, position: unknown): string {
  const [, signature] = cursor.split(".");
  return `${Buffer.from(JSON.stringify({ v: 1, p: position })).toString("base64url")}.${signature}`;
}

describe("page cursors", () => {
  it("round-trips a position for the tenant, feed and filters it was issued for", () => {
    const cursor = encodePageCursor("decision-log", scopeA, { seq: "41" });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(decodePageCursor("decision-log", scopeA, cursor)).toEqual({ seq: "41" });
  });

  it("does not carry the tenant id or the filters", () => {
    const cursor = encodePageCursor(
      "audit-log",
      { tenantId: "tenant-secret-id", filters: { eventType: "x.y" } },
      {
        at,
        id: "c1",
      },
    );
    const text = Buffer.from(cursor.split(".")[0], "base64url").toString("utf8");
    expect(text).not.toContain("tenant-secret-id");
    expect(text).not.toContain("x.y");
  });

  it("refuses another tenant's cursor with the same error as garbage", () => {
    const cursor = encodePageCursor("decision-log", scopeA, { seq: "41" });
    const messageOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (error) {
        return (error as Error).message;
      }
      return "did not throw";
    };
    const other = { ...scopeA, tenantId: "tenant-b" };
    expect(() => decodePageCursor("decision-log", other, cursor)).toThrow(invalid);
    expect(messageOf(() => decodePageCursor("decision-log", other, cursor))).toBe(
      messageOf(() => decodePageCursor("decision-log", other, "garbage")),
    );
  });

  it("refuses a cursor issued for the other feed", () => {
    const cursor = encodePageCursor("audit-log", scopeA, { at, id: "c1" });
    expect(() => decodePageCursor("decision-log", scopeA, cursor)).toThrow(invalid);
  });

  it("refuses a cursor reused under other filters, but not the same filters written differently", () => {
    const cursor = encodePageCursor("decision-log", scopeA, { seq: "41" });
    for (const filters of [
      {},
      { kind: ["call.requested"] },
      { kind: ["call.requested", "rule.changed"], agent_id: "x" },
    ]) {
      expect(() => decodePageCursor("decision-log", { tenantId: "tenant-a", filters }, cursor)).toThrow(invalid);
    }
    const reordered = {
      tenantId: "tenant-a",
      filters: { agent_id: undefined, kind: ["rule.changed", "call.requested"] },
    };
    expect(decodePageCursor("decision-log", reordered, cursor)).toEqual({ seq: "41" });
  });

  it("refuses a position changed without the server key", () => {
    const cursor = encodePageCursor("decision-log", scopeA, { seq: "41" });
    expect(() => decodePageCursor("decision-log", scopeA, forge(cursor, { seq: "40" }))).toThrow(invalid);
  });

  it("refuses malformed, truncated, non-canonical and oversized cursors", () => {
    const cursor = encodePageCursor("decision-log", scopeA, { seq: "41" });
    for (const raw of ["", "!!!", "abc", cursor.slice(0, -4), `${cursor}=`, `${cursor}.x`, "x".repeat(600)]) {
      expect(() => decodePageCursor("decision-log", scopeA, raw), raw).toThrow(invalid);
    }
  });

  it("refuses a signed cursor whose position is out of range, so it never reaches the query", () => {
    // 19 digits would overflow Postgres bigint; NUL, non-cuid and overlong ids would fail in Postgres.
    for (const position of [{ seq: "9999999999999999999" }, { seq: "-1" }, { seq: "1", extra: true }]) {
      const signed = encodePageCursor("decision-log", scopeA, position as { seq: string });
      expect(() => decodePageCursor("decision-log", scopeA, signed), JSON.stringify(position)).toThrow(invalid);
    }
    for (const position of [
      { at: "yesterday", id: "c1" },
      { at, id: "\u0000" },
      { at, id: "cl\u0000x" },
      { at, id: "é" },
      { at, id: "C1" },
      { at, id: "a".repeat(65) },
    ]) {
      const signed = encodePageCursor("audit-log", scopeA, position);
      expect(() => decodePageCursor("audit-log", scopeA, signed), JSON.stringify(position)).toThrow(invalid);
    }
  });
});
