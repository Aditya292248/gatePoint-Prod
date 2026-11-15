import { describe, expect, it } from "vitest";

import { decidedByUserId } from "./decision";

describe("decidedByUserId", () => {
  it("is null for root-token requests", () => {
    expect(decidedByUserId({ kind: "root" })).toBeNull();
    expect(decidedByUserId(undefined)).toBeNull();
  });

  it("is the user id for sessions and personal access tokens", () => {
    expect(decidedByUserId({ kind: "session", userId: "user-1" })).toBe("user-1");
    expect(decidedByUserId({ kind: "pat", userId: "user-2" })).toBe("user-2");
  });
});
