// Which of a user's connections for a connector Gatepoint means: the one a tool call would run
// through (executeAction picks the newest ACTIVE connection with every scope the action needs).
// The consent screen and onboarding show the same one. Negative case: a newer connection in ERROR
// or REVOKED never hides an older ACTIVE one, and an ACTIVE one missing a needed scope is passed over.
import { ConnectionStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { preferredConnection } from "./usable";

const day = (n: number) => new Date(Date.UTC(2026, 10, n));
const conn = (id: string, status: ConnectionStatus, createdAt: Date, grantedScopes: string[] = ["read", "send"]) => ({
  id,
  status,
  createdAt,
  grantedScopes,
});

describe("preferredConnection", () => {
  it("prefers an older ACTIVE connection over a newer one in ERROR or REVOKED", () => {
    const picked = preferredConnection([
      conn("old-active", ConnectionStatus.ACTIVE, day(1)),
      conn("new-error", ConnectionStatus.ERROR, day(5)),
      conn("newer-revoked", ConnectionStatus.REVOKED, day(6)),
    ]);
    expect(picked?.id).toBe("old-active");
  });

  it("takes the newest ACTIVE connection when there are several", () => {
    const picked = preferredConnection([
      conn("a", ConnectionStatus.ACTIVE, day(1)),
      conn("b", ConnectionStatus.ACTIVE, day(3)),
    ]);
    expect(picked?.id).toBe("b");
  });

  it("passes over an ACTIVE connection without the needed scopes", () => {
    const picked = preferredConnection(
      [conn("full", ConnectionStatus.ACTIVE, day(1)), conn("partial", ConnectionStatus.ACTIVE, day(4), ["read"])],
      ["read", "send"],
    );
    expect(picked?.id).toBe("full");
  });

  it("falls back to the newest connection, whatever its state, when none is usable", () => {
    const picked = preferredConnection([
      conn("old-revoked", ConnectionStatus.REVOKED, day(1)),
      conn("new-error", ConnectionStatus.ERROR, day(5)),
    ]);
    expect(picked?.id).toBe("new-error");
  });

  it("is undefined with no connections", () => {
    expect(preferredConnection([])).toBeUndefined();
  });
});
