// Reads the route table of an app built by createApp(), in the order Express matches
// routes. Shared by routes/routeTable.test.ts (snapshot) and the dashboard isolation test.
import type { Express } from "express";

type Layer = {
  name: string;
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
  handle?: { stack?: Layer[] };
};

export interface RouteEntry {
  method: string;
  path: string;
  /** Handler names in order ("<anonymous>" for asyncHandler-wrapped functions). */
  handlers: string[];
}

function stackOf(app: Express): Layer[] {
  return (app as unknown as { _router: { stack: Layer[] } })._router.stack;
}

/** Names of the app-level middleware layers, in order. */
export function appLayerNames(app: Express): string[] {
  return stackOf(app).map((layer) => layer.name);
}

// Routers mounted without a path are flattened, so how routes are grouped into router
// modules does not show up here; only what a request sees does.
function collect(stack: Layer[]): RouteEntry[] {
  return stack.flatMap((layer) => {
    if (layer.route) {
      const handlers = layer.route.stack.map((handler) => handler.name);
      return Object.keys(layer.route.methods).map((method) => ({
        method: method.toUpperCase(),
        path: layer.route!.path,
        handlers,
      }));
    }
    return layer.handle?.stack ? collect(layer.handle.stack) : [];
  });
}

export function listRoutes(app: Express): RouteEntry[] {
  return collect(stackOf(app));
}

/** Dashboard and audit-log routes: the ones requireTenantRole must guard. */
export function isDashboardRoute(route: RouteEntry): boolean {
  return route.path.startsWith("/v1/dashboard/") || route.path === "/v1/audit-logs";
}

/** Path parameter names, e.g. ["agentId"] for /v1/dashboard/agents/:agentId/tool-calls. */
export function pathParams(path: string): string[] {
  return [...path.matchAll(/:([A-Za-z0-9_]+)/g)].map((match) => match[1]);
}
