import type { Request, Response } from "express";
import { MembershipRole } from "@prisma/client";
import { describe, expect, it } from "vitest";

import { HttpError } from "../lib/errors";
import type { PortalRequest } from "./portalAuth";
import { requireTenantRole, tenantOf, type RequireTenantRoleOptions, type TenantRole } from "./requireTenantRole";

type PortalAuth = NonNullable<PortalRequest["portalAuth"]>;

const session = (role: MembershipRole): PortalAuth => ({
  kind: "session",
  via: "cookie",
  tenantId: "tenant-a",
  userId: "user-1",
  role,
});

const pat = (role: MembershipRole, scopes: string[] = []): PortalAuth => ({
  kind: "pat",
  via: "header",
  tenantId: "tenant-a",
  userId: "user-1",
  role,
  scopes,
  tokenId: "token-1",
});

const root = (tenantId: string | null = "tenant-a"): PortalAuth => ({ kind: "root", via: "header", tenantId });

// Runs the guard and returns what it passed to next(): undefined on success, or the error.
function run(
  minRole: TenantRole,
  auth: PortalAuth | undefined,
  opts?: RequireTenantRoleOptions,
): { error: unknown; req: Request } {
  const req = { portalAuth: auth } as unknown as Request;
  let error: unknown = "next() was not called";
  requireTenantRole(minRole, opts)(req, {} as Response, (err?: unknown) => {
    error = err;
  });
  return { error, req };
}

function expectHttpError(error: unknown, status: number, code: string): void {
  expect(error).toBeInstanceOf(HttpError);
  expect((error as HttpError).status).toBe(status);
  expect((error as HttpError).code).toBe(code);
}

describe("requireTenantRole", () => {
  it("rejects a request without portal auth with 401 unauthorized", () => {
    expectHttpError(run("VIEWER", undefined).error, 401, "unauthorized");
  });

  it.each([
    ["VIEWER", MembershipRole.VIEWER, true],
    ["VIEWER", MembershipRole.REVIEWER, true],
    ["VIEWER", MembershipRole.ADMIN, true],
    ["REVIEWER", MembershipRole.VIEWER, false],
    ["REVIEWER", MembershipRole.REVIEWER, true],
    ["REVIEWER", MembershipRole.ADMIN, true],
    ["ADMIN", MembershipRole.VIEWER, false],
    ["ADMIN", MembershipRole.REVIEWER, false],
    ["ADMIN", MembershipRole.ADMIN, true],
  ] as const)("on a %s route, a %s session is allowed: %s", (minRole, role, allowed) => {
    const { error } = run(minRole, session(role));
    if (allowed) {
      expect(error).toBeUndefined();
    } else {
      expectHttpError(error, 403, "insufficient_role");
    }
  });

  it("applies the same role check to personal access tokens", () => {
    expectHttpError(run("REVIEWER", pat(MembershipRole.VIEWER)).error, 403, "insufficient_role");
    expectHttpError(run("ADMIN", pat(MembershipRole.REVIEWER)).error, 403, "insufficient_role");
    expect(run("ADMIN", pat(MembershipRole.ADMIN)).error).toBeUndefined();
  });

  it("treats the root token as ADMIN of the tenant it names", () => {
    const { error, req } = run("ADMIN", root("tenant-b"));
    expect(error).toBeUndefined();
    expect(tenantOf(req)).toEqual({ id: "tenant-b", role: MembershipRole.ADMIN, actor: { kind: "root" } });
  });

  it("keeps 400 tenant_required for a root request without a tenant", () => {
    expectHttpError(run("VIEWER", root(null)).error, 400, "tenant_required");
  });

  it("rejects a credential kind the route does not accept with 403 insufficient_role", () => {
    expectHttpError(run("VIEWER", root(), { actors: ["session"] }).error, 403, "insufficient_role");
    expectHttpError(run("VIEWER", pat(MembershipRole.ADMIN), { actors: ["session"] }).error, 403, "insufficient_role");
    expectHttpError(run("VIEWER", root(), { actors: ["session", "pat"] }).error, 403, "insufficient_role");
  });

  it("requires every listed scope from a PAT and returns 403 insufficient_scope otherwise", () => {
    const opts = { scopes: ["agents:create", "agents:keys:attach"] };
    expectHttpError(run("ADMIN", pat(MembershipRole.ADMIN, ["agents:create"]), opts).error, 403, "insufficient_scope");
    expect(
      run("ADMIN", pat(MembershipRole.ADMIN, ["agents:create", "agents:keys:attach"]), opts).error,
    ).toBeUndefined();
  });

  it("checks the role before the scopes", () => {
    const opts = { scopes: ["agents:create"] };
    expectHttpError(run("ADMIN", pat(MembershipRole.VIEWER, ["agents:create"]), opts).error, 403, "insufficient_role");
  });

  it("does not scope-check sessions", () => {
    expect(run("ADMIN", session(MembershipRole.ADMIN), { scopes: ["agents:create"] }).error).toBeUndefined();
  });

  it("sets req.tenant from the session", () => {
    const { req } = run("VIEWER", session(MembershipRole.REVIEWER));
    expect(tenantOf(req)).toEqual({
      id: "tenant-a",
      role: MembershipRole.REVIEWER,
      actor: { kind: "session", userId: "user-1" },
    });
  });

  it("does not set req.tenant when it rejects", () => {
    const { req } = run("ADMIN", session(MembershipRole.VIEWER));
    expect(req.tenant).toBeUndefined();
    expect(() => tenantOf(req)).toThrow("requireTenantRole must run before this handler.");
  });

  it("names the middleware after its arguments so the route table shows each route's role", () => {
    expect(requireTenantRole("VIEWER").name).toBe("requireTenantRole(VIEWER)");
    expect(requireTenantRole("ADMIN", { actors: ["session"] }).name).toBe("requireTenantRole(ADMIN, session)");
    expect(requireTenantRole("ADMIN", { actors: ["session", "pat"], scopes: ["a", "b"] }).name).toBe(
      "requireTenantRole(ADMIN, session|pat, scopes=a,b)",
    );
  });
});
