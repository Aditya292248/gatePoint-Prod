import { describe, expect, it, vi } from "vitest";

import { HttpError } from "../lib/errors";
import {
  isCrossTenantRootRoute,
  normalizeIp,
  parseAllowedIps,
  resolveRootScope,
  type ResolveRootScopeInput,
} from "./rootScope";

const knownTenants = new Set(["tenant-a"]);

function input(overrides: Partial<ResolveRootScopeInput> = {}): ResolveRootScopeInput {
  return {
    headerTenant: "tenant-a",
    ip: "10.0.0.1",
    allowedIps: [],
    method: "GET",
    path: "/v1/dashboard/agents",
    tenantExists: async (tenantId) => knownTenants.has(tenantId),
    ...overrides,
  };
}

async function expectHttpError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HttpError);
  expect((error as HttpError).status).toBe(status);
  expect((error as HttpError).code).toBe(code);
}

describe("resolveRootScope", () => {
  it("rejects a root request without the tenant header with 400 tenant_required", async () => {
    await expectHttpError(resolveRootScope(input({ headerTenant: undefined })), 400, "tenant_required");
    await expectHttpError(resolveRootScope(input({ headerTenant: "   " })), 400, "tenant_required");
  });

  it("rejects a root request from an IP outside the allowlist with 403", async () => {
    await expectHttpError(resolveRootScope(input({ allowedIps: ["192.168.1.5"] })), 403, "forbidden");
    await expectHttpError(resolveRootScope(input({ allowedIps: ["192.168.1.5"], ip: undefined })), 403, "forbidden");
  });

  it("checks the allowlist even on the cross-tenant route", async () => {
    await expectHttpError(
      resolveRootScope(
        input({ allowedIps: ["192.168.1.5"], method: "POST", path: "/v1/tenants", headerTenant: undefined }),
      ),
      403,
      "forbidden",
    );
  });

  it("rejects an over-long tenant header with 400 before looking it up", async () => {
    const tenantExists = vi.fn(async () => true);
    await expectHttpError(
      resolveRootScope(input({ headerTenant: "t".repeat(129), tenantExists })),
      400,
      "invalid_tenant",
    );
    expect(tenantExists).not.toHaveBeenCalled();
  });

  it("rejects an unknown tenant with 404", async () => {
    await expectHttpError(resolveRootScope(input({ headerTenant: "tenant-missing" })), 404, "tenant_not_found");
  });

  it("scopes a root request with the header to that tenant", async () => {
    await expect(resolveRootScope(input())).resolves.toEqual({ tenantId: "tenant-a" });
    await expect(resolveRootScope(input({ headerTenant: " tenant-a " }))).resolves.toEqual({ tenantId: "tenant-a" });
  });

  it("allows an IP on the allowlist, including IPv4-mapped IPv6 addresses", async () => {
    await expect(resolveRootScope(input({ allowedIps: ["10.0.0.1"] }))).resolves.toEqual({ tenantId: "tenant-a" });
    await expect(resolveRootScope(input({ allowedIps: ["10.0.0.1"], ip: "::ffff:10.0.0.1" }))).resolves.toEqual({
      tenantId: "tenant-a",
    });
  });

  it("allows POST /v1/tenants without the header and without a tenant lookup", async () => {
    const tenantExists = vi.fn(async () => false);
    await expect(
      resolveRootScope(input({ method: "POST", path: "/v1/tenants", headerTenant: undefined, tenantExists })),
    ).resolves.toEqual({ tenantId: null });
    expect(tenantExists).not.toHaveBeenCalled();
  });

  it("still requires the header for other methods on /v1/tenants", async () => {
    await expectHttpError(
      resolveRootScope(input({ method: "GET", path: "/v1/tenants", headerTenant: undefined })),
      400,
      "tenant_required",
    );
  });
});

describe("isCrossTenantRootRoute", () => {
  it("matches only tenant creation", () => {
    expect(isCrossTenantRootRoute("POST", "/v1/tenants")).toBe(true);
    expect(isCrossTenantRootRoute("post", "/v1/tenants/")).toBe(true);
    expect(isCrossTenantRootRoute("POST", "/v1/dashboard/agents")).toBe(false);
    expect(isCrossTenantRootRoute("GET", "/v1/audit-logs")).toBe(false);
  });
});

describe("parseAllowedIps", () => {
  it("treats unset or empty as no restriction", () => {
    expect(parseAllowedIps(undefined)).toEqual([]);
    expect(parseAllowedIps("")).toEqual([]);
    expect(parseAllowedIps(" , ")).toEqual([]);
  });

  it("splits, trims and normalizes entries", () => {
    expect(parseAllowedIps("10.0.0.1, ::ffff:10.0.0.2,::1")).toEqual(["10.0.0.1", "10.0.0.2", "::1"]);
  });
});

describe("normalizeIp", () => {
  it("lowercases IPv6 and strips the IPv4-mapped prefix", () => {
    expect(normalizeIp("::1")).toBe("::1");
    expect(normalizeIp("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(normalizeIp("FE80::1")).toBe("fe80::1");
    expect(normalizeIp("::FFFF:10.0.0.1")).toBe("10.0.0.1");
  });
});
