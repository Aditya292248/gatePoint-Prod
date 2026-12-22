import type { Express } from "express";
import { beforeAll, describe, expect, it } from "vitest";

import { appLayerNames, listRoutes } from "../test/routeTable";

// The routes validate env at import time; these placeholders only let the modules load.
// Nothing here opens a database connection or starts the HTTP listener.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.ROOT_ADMIN_TOKEN ??= "test-root-admin-token";

// One line per route, in the order Express matches them: method, path and the names of
// the route's handlers ("<anonymous>" for asyncHandler-wrapped functions). The
// requireTenantRole guard is named after its arguments, so this also pins the role and
// accepted credential kinds of every dashboard route.
function describeRoutes(app: Express): string[] {
  return listRoutes(app).map((route) => `${route.method} ${route.path} [${route.handlers.join(", ")}]`);
}

let app: Express;

beforeAll(async () => {
  const { createApp } = await import("../app");
  app = createApp();
}, 30_000);

describe("route table", () => {
  it("keeps the app-level middleware order", () => {
    expect(appLayerNames(app)).toMatchInlineSnapshot(`
      [
        "query",
        "expressInit",
        "result",
        "helmetMiddleware",
        "router",
        "corsMiddleware",
        "cookieParser",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "<anonymous>",
        "router",
        "slackRawBody",
        "jsonParser",
        "router",
        "router",
        "<anonymous>",
        "<anonymous>",
      ]
    `);
  });

  it("keeps every route, its order and its handlers", () => {
    expect(describeRoutes(app)).toMatchInlineSnapshot(`
      [
        "GET / [<anonymous>]",
        "GET / [<anonymous>]",
        "GET / [<anonymous>]",
        "_ALL / [<anonymous>]",
        "POST / [<anonymous>]",
        "POST / [<anonymous>]",
        "POST / [<anonymous>]",
        "POST /mcp [authenticateMcp, jsonParser, <anonymous>]",
        "GET /mcp [authenticateMcp, methodNotAllowed]",
        "DELETE /mcp [authenticateMcp, methodNotAllowed]",
        "GET /health [<anonymous>]",
        "GET /healthz [<anonymous>]",
        "GET /readyz [<anonymous>]",
        "POST /v1/portal/signup [<anonymous>]",
        "POST /v1/portal/login [<anonymous>]",
        "POST /v1/portal/logout [<anonymous>]",
        "GET /v1/portal/google/start [requireSignInConfigured, <anonymous>]",
        "GET /v1/portal/google/callback [requireSignInConfigured, <anonymous>]",
        "POST /v1/portal/invites/lookup [<anonymous>]",
        "POST /v1/portal/invites/accept [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "POST /v1/tenants [authenticateRootAdmin, <anonymous>]",
        "GET /v1/dashboard/tenant [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/dashboard/personal-access-tokens [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "POST /v1/dashboard/personal-access-tokens [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "POST /v1/dashboard/personal-access-tokens/:tokenId/revoke [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "POST /v1/dashboard/agents [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "DELETE /v1/dashboard/agents/:agentId [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "GET /v1/dashboard/agents [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/agents/:agentId/grants [authenticateRootAdmin, requireTenantRole(VIEWER, root|session), <anonymous>]",
        "POST /v1/dashboard/agents/:agentId/grants [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "DELETE /v1/dashboard/agents/:agentId/grants/:grantId [authenticateRootAdmin, requireTenantRole(VIEWER, root|session), <anonymous>]",
        "POST /v1/dashboard/tool-calls/:callId/approve [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "POST /v1/dashboard/tool-calls/:callId/deny [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/approvals [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/approvals/:approvalId [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/policies [authenticateRootAdmin, requireTenantRole(VIEWER, session|pat), <anonymous>]",
        "DELETE /v1/dashboard/policies/:policyId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "GET /v1/dashboard/rules [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "PUT /v1/dashboard/rules/:agentKey/:actionId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "PATCH /v1/dashboard/rules/:agentKey [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "POST /v1/dashboard/rules/:agentKey/:actionId/preview [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "DELETE /v1/dashboard/rules/:agentKey/:actionId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "GET /v1/dashboard/connections [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "DELETE /v1/dashboard/connections/:connectionId [authenticateRootAdmin, requireTenantRole(VIEWER, root|session), <anonymous>]",
        "GET /v1/dashboard/connect-attempts [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/dashboard/slack [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/slack/install [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "GET /v1/dashboard/slack/callback [authenticateRootAdmin, requireTenantRole(ADMIN, session), <anonymous>]",
        "GET /v1/dashboard/slack/channels [authenticateRootAdmin, requireTenantRole(ADMIN, root|session), <anonymous>]",
        "PUT /v1/dashboard/slack/channel [authenticateRootAdmin, requireTenantRole(ADMIN, root|session), <anonymous>]",
        "DELETE /v1/dashboard/slack [authenticateRootAdmin, requireTenantRole(ADMIN, root|session), <anonymous>]",
        "GET /v1/dashboard/audit [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/audit/verify [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/audit/checkpoint [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "POST /v1/dashboard/audit/checkpoint/verify [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/audit/checkpoint/key [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/logs [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/logs/filters [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/logs/:logId [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/dashboard/onboarding [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/dashboard/members [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "PATCH /v1/dashboard/members/:userId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "DELETE /v1/dashboard/members/:userId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "GET /v1/dashboard/invites [authenticateRootAdmin, requireTenantRole(ADMIN), <anonymous>]",
        "POST /v1/dashboard/invites [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "POST /v1/dashboard/invites/:inviteId/resend [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "DELETE /v1/dashboard/invites/:inviteId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "GET /v1/dashboard/people/:userId/permissions [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "PUT /v1/dashboard/people/:userId/rules/:actionId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "DELETE /v1/dashboard/people/:userId/rules/:actionId [authenticateRootAdmin, requireTenantRole(ADMIN, session|pat), <anonymous>]",
        "PUT /v1/dashboard/people/:userId/self-rules/:actionId [authenticateRootAdmin, requireTenantRole(VIEWER, session|pat), <anonymous>]",
        "DELETE /v1/dashboard/people/:userId/self-rules/:actionId [authenticateRootAdmin, requireTenantRole(VIEWER, session|pat), <anonymous>]",
        "GET /v1/connections/google/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/google/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/slack/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/slack/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/atlassian/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/atlassian/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/dropbox/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/dropbox/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/hubspot/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/hubspot/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/microsoft/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/microsoft/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/notion/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/notion/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/linear/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/linear/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/supabase/start [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/supabase/callback [requireOAuthClient, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/github/start [requireGitHubApp, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/connections/github/callback [requireGitHubApp, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/oauth/consent/:requestId [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "POST /v1/oauth/consent/:requestId [authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/audit-logs [authenticateRootAdmin, requireTenantRole(VIEWER), <anonymous>]",
        "GET /v1/demo/mode [requireDemoMode, <anonymous>]",
        "POST /v1/demo/invitations/status [requireDemoMode, <anonymous>]",
        "POST /v1/demo/redeem [requireDemoMode, <anonymous>]",
        "GET /v1/demo/current [requireDemoMode, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/demo/progress [requireDemoMode, authenticateRootAdmin, requireTenantRole(VIEWER, session), <anonymous>]",
        "GET /v1/admin/providers [authenticateRootAdmin, requireTenantRole(ADMIN, session), requireInstanceAdmin, <anonymous>]",
        "PUT /v1/admin/providers/:providerId [authenticateRootAdmin, requireTenantRole(ADMIN, session), requireInstanceAdmin, <anonymous>]",
        "DELETE /v1/admin/providers/:providerId [authenticateRootAdmin, requireTenantRole(ADMIN, session), requireInstanceAdmin, <anonymous>]",
      ]
    `);
  });
});
