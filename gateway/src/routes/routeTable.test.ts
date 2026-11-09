import type { Express } from "express";
import { beforeAll, describe, expect, it } from "vitest";

// The routes validate env at import time; these placeholders only let the modules load.
// Nothing here opens a database connection or starts the HTTP listener.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.JWT_SECRET ??= "test-jwt-secret";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";
process.env.OPENAI_API_KEY ??= "test-openai-key";

type Layer = {
  name: string;
  route?: { path: string; methods: Record<string, boolean>; stack: Layer[] };
  handle?: { stack?: Layer[] };
};

function stackOf(app: Express): Layer[] {
  return (app as unknown as { _router: { stack: Layer[] } })._router.stack;
}

// One line per route, in the order Express matches them: method, path and the names of
// the route's handlers ("<anonymous>" for asyncHandler-wrapped functions). Routers
// mounted without a path are flattened, so how routes are grouped into router modules
// does not show up here; only what a request sees does.
function describeRoutes(stack: Layer[]): string[] {
  return stack.flatMap((layer) => {
    if (layer.route) {
      const handlers = layer.route.stack.map((handler) => handler.name).join(", ");
      return Object.keys(layer.route.methods).map(
        (method) => `${method.toUpperCase()} ${layer.route!.path} [${handlers}]`,
      );
    }
    return layer.handle?.stack ? describeRoutes(layer.handle.stack) : [];
  });
}

let app: Express;

beforeAll(async () => {
  const { createApp } = await import("../app");
  app = createApp();
}, 30_000);

describe("route table", () => {
  it("keeps the app-level middleware order", () => {
    expect(stackOf(app).map((layer) => layer.name)).toMatchInlineSnapshot(`
      [
        "query",
        "expressInit",
        "result",
        "corsMiddleware",
        "helmetMiddleware",
        "cookieParser",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "jsonParser",
        "router",
        "router",
        "<anonymous>",
        "<anonymous>",
      ]
    `);
  });

  it("keeps every route, its order and its handlers", () => {
    expect(describeRoutes(stackOf(app))).toMatchInlineSnapshot(`
      [
        "GET /health [<anonymous>]",
        "GET /healthz [<anonymous>]",
        "GET /readyz [<anonymous>]",
        "POST /v1/portal/signup [<anonymous>]",
        "POST /v1/portal/login [<anonymous>]",
        "POST /v1/portal/logout [<anonymous>]",
        "POST /v1/tenants [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/tenant [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tenant/api-key [authenticateRootAdmin, <anonymous>]",
        "DELETE /v1/dashboard/tenant/api-key [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/personal-access-tokens [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/personal-access-tokens [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/personal-access-tokens/:tokenId/revoke [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/agents [authenticateRootAdmin, <anonymous>]",
        "DELETE /v1/dashboard/agents/:agentId [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/agent-setup [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/agents [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/agents/:agentId/tool-calls [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/summary [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/agents/:agentId/read-status [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tool-calls/:callId/read-status [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tool-calls/:callId/approve [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tool-calls/:callId/deny [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/policies [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/policies/generate [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/policies [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/policies/:agentId [authenticateRootAdmin, <anonymous>]",
        "PUT /v1/dashboard/policies/:policyId [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tests/generate [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tests [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/tests [authenticateRootAdmin, <anonymous>]",
        "DELETE /v1/dashboard/tests/:test_id [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tests/evaluate [authenticateRootAdmin, <anonymous>]",
        "POST /v1/dashboard/tests/evaluate-single [authenticateRootAdmin, <anonymous>]",
        "POST /v1/agents/register [authenticateTenantApiKey, <anonymous>]",
        "POST /v1/auth/challenge [<anonymous>]",
        "POST /v1/auth/verify [<anonymous>]",
        "POST /v1/auth/certificate [authenticateAgent, <anonymous>, <anonymous>]",
        "GET /v1/policies [authenticateAgent, <anonymous>, <anonymous>]",
        "POST /v1/call [authenticateAgent, <anonymous>, <anonymous>]",
        "POST /v1/call/complete [authenticateAgent, <anonymous>, <anonymous>]",
        "POST /v1/agent/keys/:keyId/revoke [authenticateAgent, <anonymous>, <anonymous>]",
        "GET /v1/agent/keys [authenticateAgent, <anonymous>, <anonymous>]",
        "GET /v1/audit-logs [authenticateRootAdmin, <anonymous>]",
      ]
    `);
  });
});
