import { describe, expect, it } from "vitest";

import { decodePageCursor, encodePageCursor } from "./pageCursor";

const invalid = expect.objectContaining({ status: 400, code: "invalid_cursor" });

describe("page cursors", () => {
  it("round-trips a position for the tenant and feed it was issued for", () => {
    const cursor = encodePageCursor("decision-log", "tenant-a", { seq: "41" });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodePageCursor("decision-log", "tenant-a", cursor)).toEqual({ seq: "41" });
  });

  it("does not carry the tenant id in readable form", () => {
    const cursor = encodePageCursor("audit-log", "tenant-secret-id", { at: "2026-11-29T00:00:00.000Z", id: "c1" });
    expect(Buffer.from(cursor, "base64url").toString("utf8")).not.toContain("tenant-secret-id");
  });

  it("refuses another tenant's cursor with the same error as garbage", () => {
    const cursor = encodePageCursor("decision-log", "tenant-a", { seq: "41" });
    expect(() => decodePageCursor("decision-log", "tenant-b", cursor)).toThrow(invalid);
    let message = "";
    try {
      decodePageCursor("decision-log", "tenant-b", cursor);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(() => decodePageCursor("decision-log", "tenant-b", "garbage")).toThrow(message);
  });

  it("refuses a cursor issued for the other feed", () => {
    const cursor = encodePageCursor("audit-log", "tenant-a", { at: "2026-11-29T00:00:00.000Z", id: "c1" });
    expect(() => decodePageCursor("decision-log", "tenant-a", cursor)).toThrow(invalid);
  });

  it("refuses malformed, truncated, non-canonical and oversized cursors", () => {
    const cursor = encodePageCursor("decision-log", "tenant-a", { seq: "41" });
    const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const raw of ["", "!!!", cursor.slice(0, -4), `${cursor}=`, json([1, 2]), json({ v: 2 }), "x".repeat(600)]) {
      expect(() => decodePageCursor("decision-log", "tenant-a", raw), raw).toThrow(invalid);
    }
  });

  it("refuses a well-formed cursor whose position is out of range, so it never reaches the query", () => {
    // 19 digits would overflow Postgres bigint; the cursor is not signed, so a client can write one.
    const forged = encodePageCursor("decision-log", "tenant-a", { seq: "9999999999999999999" });
    expect(() => decodePageCursor("decision-log", "tenant-a", forged)).toThrow(invalid);
    const badTime = encodePageCursor("audit-log", "tenant-a", { at: "yesterday", id: "c1" });
    expect(() => decodePageCursor("audit-log", "tenant-a", badTime)).toThrow(invalid);
  });
});
