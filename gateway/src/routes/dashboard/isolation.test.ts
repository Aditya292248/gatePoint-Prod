// Tenant isolation for every dashboard and audit-log route, against a real Postgres.
//
// For each route in the app's route table, tenant B's credentials (an ADMIN session, an
// ADMIN personal access token and the root token scoped to B) call it with tenant A's
// resource IDs in the path, query and body. A route with a path parameter must answer 403
// or 404; any other route may succeed, but never with tenant A's data in the response.
// Afterwards tenant A's rows must be unchanged. New routes are picked up automatically:
// one with an unknown path parameter, or whose probe gets a 400, fails until it is added
// to PARAM_VALUES / PROBES below.
import { randomBytes } from "crypto";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../../test/db";
import { isDashboardRoute, listRoutes, pathParams, type RouteEntry } from "../../test/routeTable";

// The checkpoint routes answer 503 without a CA key.
const caSeed = randomBytes(32).toString("base64");
process.env.GW_CA_ED25519_PRIVATE_B64 = caSeed;
process.env.GW_CA_ED25519_PUBLIC_B64 = "";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../../app");
const { signCheckpoint } = await import("../../audit/checkpoint");
const { parseEd25519SigningKey } = await import("../../lib/ed25519");
const caKey = parseEd25519SigningKey(caSeed, undefined)!;
const app: Express = createApp();
const dashboardRoutes = listRoutes(app).filter(isDashboardRoute);

const routeKey = (route: Pick<RouteEntry, "method" | "path">) => `${route.method} ${route.path}`;

// Tenant A's resource for each path parameter name.
const PARAM_VALUES: Record<string, (a: SeededTenant) => string> = {
  agentId: (a) => a.agentId,
  callId: (a) => a.toolCallIds[0],
  // A Logs page row is a tool call (routes/dashboard/logs.ts).
  logId: (a) => a.toolCallIds[0],
  approvalId: (a) => a.approvalIds[0],
  policyId: (a) => a.policyIdentifier,
  tokenId: (a) => a.patId,
  connectionId: (a) => a.connectionId,
  grantId: (a) => a.grantId,
  agentKey: (a) => a.agentId,
  // Action ids are the same in every tenant; the agentKey is what belongs to tenant A.
  actionId: () => "gmail.forward",
  // A member of tenant A (their permissions, their membership).
  userId: (a) => a.userIds.viewer,
  inviteId: () => inviteIdA,
};

// Tenant A's open invitation (seeded below).
let inviteIdA = "";

// The run id tenant A's held call is labeled with (seeded below). Run ids are client-chosen, so
// this one is made unique only to tell a leak apart.
const RUN_A = `run-isolation-a-${randomBytes(4).toString("hex")}`;

type Probe = { query?: Record<string, string>; body?: unknown };

// A query and body per route that pass validation and point at tenant A's resources, so
// the request reaches the tenant check instead of stopping at a 400.
const PROBES: Record<string, (a: SeededTenant, b: SeededTenant) => Probe> = {
  "POST /v1/dashboard/agents": () => ({ body: { name: "isolation probe" } }),
  "GET /v1/dashboard/policies": (a) => ({ query: { agent_id: a.agentId } }),
  "PUT /v1/dashboard/rules/:agentKey/:actionId": () => ({ body: { effect: "ALLOW" } }),
  "POST /v1/dashboard/rules/:agentKey/:actionId/preview": () => ({ body: { effect: "ALLOW" } }),
  "PATCH /v1/dashboard/rules/:agentKey": () => ({
    body: {
      changes: [
        { action_id: "gmail.forward", effect: "ALLOW" },
        { action_id: "gmail.create_draft", reset: true },
      ],
    },
  }),
  "GET /v1/audit-logs": (a) => ({ query: { tenantId: a.tenantId } }),
  "GET /v1/dashboard/audit": (a) => ({
    query: { agent_id: a.agentId, tool_call_id: a.toolCallIds[0], kind: "call.requested,approval.decided" },
  }),
  "GET /v1/dashboard/logs": (a) => ({
    query: { agent_id: a.agentId, user_id: a.userIds.reviewer, execution_id: RUN_A },
  }),
  // Tenant A's run: B must get 404 and decide nothing.
  "POST /v1/dashboard/approvals/run/approve": (a) => ({ body: { approval_ids: [a.approvalIds[0]] } }),
  "POST /v1/dashboard/approvals/run/deny": (a) => ({ body: { approval_ids: [a.approvalIds[0]] } }),
  // A genuine, signed checkpoint of tenant A's chain: B's verify must answer wrong_tenant.
  "POST /v1/dashboard/audit/checkpoint/verify": (a) => ({
    body: signCheckpoint(caKey, { tenantId: a.tenantId, seq: 0n, hash: "0".repeat(64) }),
  }),
  "PUT /v1/dashboard/slack/channel": () => ({ body: { channel_id: SLACK_CHANNEL_A } }),
  "PATCH /v1/dashboard/members/:userId": () => ({ body: { role: "VIEWER" } }),
  // A fresh address each time: tenant B inviting someone is B's own business.
  "POST /v1/dashboard/invites": () => ({ body: { email: `isolation-${randomBytes(4).toString("hex")}@example.test` } }),
  "POST /v1/dashboard/invites/:inviteId/resend": () => ({ body: {} }),
  "PUT /v1/dashboard/people/:userId/rules/:actionId": () => ({ body: { effect: "ALLOW" } }),
  "PUT /v1/dashboard/people/:userId/self-rules/:actionId": () => ({ body: { effect: "BLOCK" } }),
};

// Routes allowed to answer 2xx to tenant B even with tenant A's IDs in the request:
// none of them read or change a tenant A row. Listed so a new route that answers 2xx to
// a cross-tenant request is a deliberate decision, not an accident.
const NO_TENANT_RESOURCE = new Set([
  // Tenant B's own tenant record; takes no resource ID.
  "GET /v1/dashboard/tenant",
  // Lists or creates tenant B's own PATs and agents; takes no resource ID.
  "GET /v1/dashboard/personal-access-tokens",
  "POST /v1/dashboard/personal-access-tokens",
  "GET /v1/dashboard/agents",
  "POST /v1/dashboard/agents",
  // Filters tenant B's rows by agent_id; tenant A's agent matches nothing.
  "GET /v1/dashboard/policies",
  // Lists tenant B's own connections; takes no resource ID.
  "GET /v1/dashboard/connections",
  // The caller's own unfinished connect attempts in tenant B; takes no resource ID.
  "GET /v1/dashboard/connect-attempts",
  // Tenant B's own Slack install status; takes no resource ID.
  "GET /v1/dashboard/slack",
  // Tenant B's own permission grid; takes no resource ID.
  "GET /v1/dashboard/rules",
  // Lists tenant B's own approvals; takes no resource ID.
  "GET /v1/dashboard/approvals",
  // Tenant B's own decision log, filtered by agent and tool call; tenant A's ids match nothing.
  "GET /v1/dashboard/audit",
  // Tenant B's own tool calls, filtered by agent, person and run; tenant A's ids match nothing.
  "GET /v1/dashboard/logs",
  // The agents, people and connectors of tenant B's own calls; takes no resource ID.
  "GET /v1/dashboard/logs/filters",
  // Verifies tenant B's own chain; takes no resource ID.
  "GET /v1/dashboard/audit/verify",
  // Checkpoint of tenant B's own chain, B's own verify (A's checkpoint is rejected as another
  // workspace's), and the gateway's public key; none takes a resource ID.
  "GET /v1/dashboard/audit/checkpoint",
  "POST /v1/dashboard/audit/checkpoint/verify",
  "GET /v1/dashboard/audit/checkpoint/key",
  // The caller's own onboarding state; takes no resource ID.
  "GET /v1/dashboard/onboarding",
  // Tenant B's own 24-hour counts and agents; takes no resource ID.
  // Tenant B's own members and invitations, and an invitation to B for a new address.
  "GET /v1/dashboard/members",
  "GET /v1/dashboard/invites",
  "POST /v1/dashboard/invites",
]);

// Browser navigations that answer 302 into tenant B's own flow (Slack's install screen, or the
// web app's Settings page with an error), never with tenant A's data in the Location.
const BROWSER_REDIRECTS = new Set(["GET /v1/dashboard/slack/install", "GET /v1/dashboard/slack/callback"]);

// Tenant A's Slack install (seeded below): B's ADMIN must not see or change it.
const SLACK_TEAM_A = "T0ISOLATEA";
const SLACK_CHANNEL_A = "C0ISOLATEA";

describe("dashboard route guard coverage", () => {
  it("finds the dashboard routes in the route table", () => {
    expect(dashboardRoutes.length).toBeGreaterThanOrEqual(27);
  });

  it.each(dashboardRoutes.map((route) => [routeKey(route), route] as const))(
    "%s runs authenticateRootAdmin then requireTenantRole",
    (_key, route) => {
      expect(route.handlers[0]).toBe("authenticateRootAdmin");
      expect(route.handlers[1]).toMatch(/^requireTenantRole\(/);
    },
  );
});

describe.skipIf(!databaseUrl)("tenant isolation (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;

  beforeAll(async () => {
    ({ prisma } = await import("../../prisma"));
    a = await seedTenant(prisma, "a");
    b = await seedTenant(prisma, "b");
    await prisma.toolCall.update({ where: { id: a.toolCallIds[0] }, data: { executionId: RUN_A } });
    await prisma.slackInstallation.create({
      data: {
        tenantId: a.tenantId,
        teamId: SLACK_TEAM_A,
        channelId: SLACK_CHANNEL_A,
        installedByUserId: a.userIds.admin,
      },
    });
    inviteIdA = (
      await prisma.workspaceInvite.create({
        data: {
          tenantId: a.tenantId,
          email: `invitee-${a.tenantId}@example.test`,
          role: "VIEWER",
          tokenHash: randomBytes(32).toString("hex"),
          invitedByUserId: a.userIds.admin,
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        },
      })
    ).id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  const credentials: Array<[string, (b: SeededTenant) => Record<string, string>]> = [
    ["tenant B ADMIN session", (b) => ({ "X-Root-Admin-Token": b.tokens.admin })],
    ["tenant B ADMIN personal access token", (b) => ({ "X-Root-Admin-Token": b.tokens.pat })],
    ["root token scoped to tenant B", (b) => ({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": b.tenantId })],
  ];

  function tenantAMarkers(): string[] {
    return [
      a.tenantId,
      a.tenantName,
      a.agentId,
      a.agentName,
      a.spareAgentId,
      a.policyIdentifier,
      a.patId,
      a.grantId,
      a.connectionId,
      a.connectionEmail,
      SLACK_TEAM_A,
      inviteIdA,
      RUN_A,
      ...Object.values(a.userIds),
      ...a.toolCallIds,
      ...a.approvalIds,
    ];
  }

  describe.each(credentials)("%s", (_label, headersFor) => {
    it.each(dashboardRoutes.map((route) => [routeKey(route), route] as const))(
      "%s never returns tenant A's data",
      async (key, route) => {
        const params = pathParams(route.path);
        let path = route.path;

        for (const param of params) {
          const valueFor = PARAM_VALUES[param];
          expect(valueFor, `add path parameter :${param} to PARAM_VALUES`).toBeDefined();
          path = path.replace(`:${param}`, encodeURIComponent(valueFor(a)));
        }

        const probe = PROBES[key]?.(a, b) ?? {};
        const method = route.method.toLowerCase() as "get" | "post" | "put" | "delete";
        let call = request(app)[method](path).set(headersFor(b));
        if (probe.query) {
          call = call.query(probe.query);
        }
        const response = probe.body === undefined ? await call : await call.send(probe.body as object);

        const status = response.status;
        const body = JSON.stringify(response.body);

        expect(status, `${key} answered ${status}: ${body}`).not.toBe(400);
        expect(status, `${key} answered ${status}: ${body}`).toBeLessThan(500);

        if (status >= 200 && status < 300) {
          expect(params, `${key} has a tenant A resource in its path but answered ${status}`).toEqual([]);
          expect(
            NO_TENANT_RESOURCE.has(key),
            `${key} answered ${status}; add it to NO_TENANT_RESOURCE only if it touches no tenant A row`,
          ).toBe(true);
          for (const marker of tenantAMarkers()) {
            expect(body, `${key} leaked tenant A value ${marker}`).not.toContain(marker);
          }
        } else if (status === 302 && BROWSER_REDIRECTS.has(key)) {
          for (const marker of tenantAMarkers()) {
            expect(response.headers.location, `${key} leaked tenant A value ${marker}`).not.toContain(marker);
          }
        } else {
          expect([403, 404], `${key} answered ${status}: ${body}`).toContain(status);
        }
      },
      30_000,
    );
  });

  // Runs after the sweeps above (vitest runs tests in a file in order).
  it("left every tenant A row unchanged", async () => {
    const [agents, calls, approvals, policies, pat, connection, grants] = await Promise.all([
      prisma.agent.findMany({ where: { tenantId: a.tenantId }, select: { id: true } }),
      prisma.toolCall.findMany({ where: { tenantId: a.tenantId } }),
      prisma.approval.findMany({ where: { tenantId: a.tenantId } }),
      prisma.policy.findMany({ where: { tenantId: a.tenantId } }),
      prisma.portalPersonalAccessToken.findUniqueOrThrow({ where: { id: a.patId } }),
      prisma.connection.findUniqueOrThrow({ where: { id: a.connectionId } }),
      prisma.agentUserGrant.findMany({ where: { tenantId: a.tenantId } }),
    ]);

    expect(agents.map((agent) => agent.id).sort()).toEqual([a.agentId, a.spareAgentId].sort());
    expect(calls.map((call) => [call.status, call.readAt])).toEqual([["APPROVAL_PENDING", null]]);
    expect(approvals.map((approval) => [approval.status, approval.decidedByUserId])).toEqual([["PENDING", null]]);
    expect(policies.map((policy) => [policy.policyIdentifier, policy.version, policy.isEnabled])).toEqual([
      [a.policyIdentifier, 1, true],
    ]);
    expect(pat.revokedAt).toBeNull();
    expect(connection.status).toBe("ACTIVE");
    expect(grants.map((grant) => [grant.id, grant.revokedAt])).toEqual([[a.grantId, null]]);
    expect(await prisma.slackInstallation.findUniqueOrThrow({ where: { tenantId: a.tenantId } })).toMatchObject({
      teamId: SLACK_TEAM_A,
      channelId: SLACK_CHANNEL_A,
    });
    expect(await prisma.agentUserGrant.count({ where: { agentId: a.agentId, NOT: { tenantId: a.tenantId } } })).toBe(0);
    expect(await prisma.policy.count({ where: { agentId: a.agentId, NOT: { tenantId: a.tenantId } } })).toBe(0);
    const memberships = await prisma.tenantMembership.findMany({ where: { tenantId: a.tenantId } });
    expect(memberships.map((membership) => [membership.userId, membership.role]).sort()).toEqual(
      [
        [a.userIds.admin, "ADMIN"],
        [a.userIds.reviewer, "REVIEWER"],
        [a.userIds.viewer, "VIEWER"],
      ].sort(),
    );
    expect(await prisma.workspaceInvite.findUniqueOrThrow({ where: { id: inviteIdA } })).toMatchObject({
      acceptedAt: null,
      revokedAt: null,
    });
    expect(await prisma.ruleGridCell.count({ where: { tenantId: a.tenantId, subjectType: "USER" } })).toBe(0);
  });
});
