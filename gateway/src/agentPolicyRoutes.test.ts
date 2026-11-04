import type { Express } from "express";
import { beforeAll, describe, expect, it } from "vitest";

// index.ts validates env at import time; these placeholders only let the module load.
// Nothing here opens a database connection or starts the HTTP listener.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";
process.env.ELEVEN_LABS_API_KEY ??= "test-eleven-labs-key";

type RouteLayer = { route?: { path: string; methods: Record<string, boolean> } };

let routes: Array<{ method: string; path: string }>;

function hasRoute(method: string, path: string): boolean {
  return routes.some((route) => route.method === method && route.path === path);
}

beforeAll(async () => {
  const { app } = (await import("./index")) as { app: Express };
  const stack = (app as unknown as { _router: { stack: RouteLayer[] } })._router.stack;

  routes = stack.flatMap((layer) =>
    layer.route
      ? Object.keys(layer.route.methods).map((method) => ({ method, path: layer.route!.path }))
      : [],
  );
}, 30_000);

describe("agent policy routes", () => {
  it("does not let agents submit policies", () => {
    expect(hasRoute("post", "/v1/policies/submit")).toBe(false);
  });

  it("does not let agents enable or disable policies", () => {
    expect(hasRoute("patch", "/v1/policies/:policyId")).toBe(false);
    expect(routes.some((route) => route.method !== "get" && route.path.startsWith("/v1/policies"))).toBe(false);
  });

  it("still lets agents list policies", () => {
    expect(hasRoute("get", "/v1/policies")).toBe(true);
  });
});
