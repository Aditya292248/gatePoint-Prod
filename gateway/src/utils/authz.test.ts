import { MembershipRole } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { HttpError } from "../lib/errors";
import { assertCanDecideApprovals, assertCanEditPolicies } from "./authz";

const base = { tenantId: "tenant-1", userId: "user-1" };
const viewerSession = { ...base, kind: "session" as const, role: MembershipRole.VIEWER };
const reviewerSession = { ...base, kind: "session" as const, role: MembershipRole.REVIEWER };
const pat = { ...base, kind: "pat" as const, scopes: [], tokenId: "token-1" };

function expectForbidden(fn: () => void): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).status).toBe(403);
    expect((error as HttpError).code).toBe("insufficient_role");
    return;
  }
  throw new Error("expected the role check to throw");
}

describe("assertCanDecideApprovals", () => {
  it("rejects a VIEWER session", () => {
    expectForbidden(() => assertCanDecideApprovals(viewerSession));
  });

  it("rejects a VIEWER personal access token", () => {
    expectForbidden(() =>
      assertCanDecideApprovals({ ...pat, role: MembershipRole.VIEWER }),
    );
  });

  it("rejects a missing auth context", () => {
    expectForbidden(() => assertCanDecideApprovals(undefined));
  });

  it("allows a REVIEWER session", () => {
    expect(() => assertCanDecideApprovals(reviewerSession)).not.toThrow();
  });

  it("allows an ADMIN personal access token", () => {
    expect(() =>
      assertCanDecideApprovals({ ...pat, role: MembershipRole.ADMIN }),
    ).not.toThrow();
  });

  it("allows the root token", () => {
    expect(() => assertCanDecideApprovals({ kind: "root" })).not.toThrow();
  });
});

describe("assertCanEditPolicies", () => {
  it("rejects a VIEWER session", () => {
    expectForbidden(() => assertCanEditPolicies(viewerSession));
  });

  it("rejects a REVIEWER personal access token", () => {
    expectForbidden(() =>
      assertCanEditPolicies({ ...pat, role: MembershipRole.REVIEWER }),
    );
  });

  it("rejects a missing auth context", () => {
    expectForbidden(() => assertCanEditPolicies(undefined));
  });

  it("allows an ADMIN session", () => {
    expect(() =>
      assertCanEditPolicies({ ...base, kind: "session", role: MembershipRole.ADMIN }),
    ).not.toThrow();
  });

  it("allows an ADMIN personal access token", () => {
    expect(() =>
      assertCanEditPolicies({ ...pat, role: MembershipRole.ADMIN }),
    ).not.toThrow();
  });
});
