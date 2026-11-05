import { beforeAll, describe, expect, it } from "vitest";

// The routes validate env at import time; these placeholders only let the modules load.
// Nothing here opens a database connection or starts the HTTP listener.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";

type RouteLayer = {
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: RouteLayer[] };
};

// Routes live on routers mounted by app.ts, so walk nested router stacks too.
function collectRoutes(stack: RouteLayer[]): Array<{ method: string; path: string }> {
  return stack.flatMap((layer) => {
    if (layer.route) {
      return Object.keys(layer.route.methods).map((method) => ({ method, path: layer.route!.path }));
    }
    return layer.handle?.stack ? collectRoutes(layer.handle.stack) : [];
  });
}

let routes: Array<{ method: string; path: string }>;

function hasRoute(method: string, path: string): boolean {
  return routes.some((route) => route.method === method && route.path === path);
}

beforeAll(async () => {
  const { createApp } = await import("./app");
  const app = createApp();
  const stack = (app as unknown as { _router: { stack: RouteLayer[] } })._router.stack;

  routes = collectRoutes(stack);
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
