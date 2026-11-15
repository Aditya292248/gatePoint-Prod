// Role matrix for one representative route per role level, against a real Postgres:
// VIEWER (list agents), REVIEWER (approve and deny tool calls) and ADMIN (update and
// create policies, save and delete policy tests), plus connections (listed by any role,
// disconnected by their owner or an ADMIN). Negative cases: a VIEWER cannot approve, a
// REVIEWER cannot update a policy, a VIEWER cannot disconnect another user's Gmail, and a VIEWER
// can neither see nor revoke another user's agent grant.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ROOT_TOKEN,
  cleanupTenants,
  policyDocument,
  seedTenant,
  useTestDatabase,
  type SeededTenant,
} from "../../test/db";

const databaseUrl = useTestDatabase();

describe.skipIf(!databaseUrl)("dashboard role matrix (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    t = await seedTenant(prisma, "roles", 5);
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  describe("VIEWER route: GET /v1/dashboard/agents", () => {
    it.each(["viewer", "reviewer", "admin"] as const)("allows %s", async (role) => {
      const response = await request(app).get("/v1/dashboard/agents").set(as(t.tokens[role]));
      expect(response.status).toBe(200);
      expect(response.body.agents.map((agent: { id: string }) => agent.id)).toContain(t.agentId);
    });

    // There is no registration step any more, so an agent that never had one is not stuck
    // in "pending_setup".
    it("reports an agent without a registration date as active", async () => {
      const unregistered = await prisma.agent.create({
        data: { id: `${t.agentId}-unregistered`, tenantId: t.tenantId, name: "unregistered" },
      });
      const response = await request(app).get("/v1/dashboard/agents").set(as(t.tokens.viewer));
      const agent = response.body.agents.find((candidate: { id: string }) => candidate.id === unregistered.id);
      expect(agent).toMatchObject({ status: "active", registeredAt: null });
    });
  });

  describe("REVIEWER route: approve and deny", () => {
    it("rejects a VIEWER approving with 403 insufficient_role and leaves the call pending", async () => {
      const callId = t.toolCallIds[0];
      const response = await request(app).post(`/v1/dashboard/tool-calls/${callId}/approve`).set(as(t.tokens.viewer));

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect((await prisma.toolCall.findUniqueOrThrow({ where: { id: callId } })).status).toBe("APPROVAL_PENDING");
    });

    it("rejects a VIEWER denying with 403 insufficient_role", async () => {
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${t.toolCallIds[0]}/deny`)
        .set(as(t.tokens.viewer));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    });

    it("lets a REVIEWER approve and records the decider", async () => {
      const callId = t.toolCallIds[1];
      const response = await request(app).post(`/v1/dashboard/tool-calls/${callId}/approve`).set(as(t.tokens.reviewer));

      expect(response.status).toBe(200);
      expect(response.body.toolCall.status).toBe("APPROVED");
      const approval = await prisma.approval.findFirstOrThrow({ where: { toolCallId: callId } });
      expect(approval.status).toBe("APPROVED");
      expect(approval.decidedByUserId).not.toBeNull();
    });

    it("lets an ADMIN deny", async () => {
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${t.toolCallIds[2]}/deny`)
        .set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body.toolCall.status).toBe("DENIED");
    });

    it("lets the root token approve as ADMIN of its named tenant, with no decider", async () => {
      const callId = t.toolCallIds[3];
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${callId}/approve`)
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });

      expect(response.status).toBe(200);
      const approval = await prisma.approval.findFirstOrThrow({ where: { toolCallId: callId } });
      expect(approval.decidedByUserId).toBeNull();
    });
  });

  describe("ADMIN route: PUT /v1/dashboard/policies/:policyId", () => {
    const put = (token: Record<string, string>) =>
      request(app)
        .put(`/v1/dashboard/policies/${t.policyIdentifier}`)
        .set(token)
        .send({ policy: policyDocument(t.tenantId, t.policyIdentifier, t.agentId) });

    it.each(["viewer", "reviewer"] as const)("rejects a %s with 403 insufficient_role", async (role) => {
      const response = await put(as(t.tokens[role]));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    });

    it("rejects the root token, which has no user to record as the editor", async () => {
      const response = await put({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    });

    it("lets an ADMIN update the policy", async () => {
      const response = await put(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body.policy.version).toBe(2);
    });
  });

  // Intentional change: creating a policy used to be open to any role.
  describe("ADMIN routes that were open to every role", () => {
    it.each(["viewer", "reviewer"] as const)("rejects a %s creating a policy", async (role) => {
      const response = await request(app)
        .post("/v1/dashboard/policies")
        .set(as(t.tokens[role]))
        .send({ policy: policyDocument(t.tenantId, `new-${role}`, t.spareAgentId) });
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
    });

    it("lets an ADMIN create a policy", async () => {
      const response = await request(app)
        .post("/v1/dashboard/policies")
        .set(as(t.tokens.admin))
        .send({ policy: policyDocument(t.tenantId, "new-admin", t.spareAgentId) });
      expect(response.status).toBe(200);
    });

    // Every policy governs connector actions, so a tool_id from the old HTTP tools is refused.
    it("rejects a policy whose tool_id is not a connector action", async () => {
      const policy = {
        ...policyDocument(t.tenantId, "old-http-tool", t.spareAgentId),
        scope: {
          tenant_id: t.tenantId,
          agent_id: t.spareAgentId,
          tool_id: "http.fetch",
        },
      };
      const response = await request(app).post("/v1/dashboard/policies").set(as(t.tokens.admin)).send({ policy });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("unknown_tool");
      expect(await prisma.policy.count({ where: { tenantId: t.tenantId, policyIdentifier: "old-http-tool" } })).toBe(0);
    });
  });

  describe("connections: list (VIEWER+) and disconnect (owner or ADMIN)", () => {
    it.each(["viewer", "reviewer", "admin"] as const)("lists the tenant's connections for %s", async (role) => {
      const response = await request(app).get("/v1/dashboard/connections").set(as(t.tokens[role]));
      expect(response.status).toBe(200);
      const ids = response.body.connections.map((connection: { id: string }) => connection.id);
      expect(ids).toContain(t.connectionId);
    });

    it("rejects a VIEWER disconnecting the REVIEWER's connection and leaves it ACTIVE", async () => {
      const response = await request(app)
        .delete(`/v1/dashboard/connections/${t.connectionId}`)
        .set(as(t.tokens.viewer));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: t.connectionId } })).status).toBe("ACTIVE");
    });

    it("rejects a personal access token, even an ADMIN one", async () => {
      const response = await request(app).delete(`/v1/dashboard/connections/${t.connectionId}`).set(as(t.tokens.pat));
      expect(response.status).toBe(403);
    });

    it("lets the owner (a REVIEWER) disconnect it", async () => {
      const response = await request(app)
        .delete(`/v1/dashboard/connections/${t.connectionId}`)
        .set(as(t.tokens.reviewer));
      expect(response.status).toBe(200);
      expect(response.body.revoked).toBe(true);
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: t.connectionId } })).status).toBe("REVOKED");
    });

    it("lets an ADMIN disconnect another user's connection", async () => {
      const other = await prisma.connection.create({
        data: {
          tenantId: t.tenantId,
          userId: t.userIds.viewer,
          connectorId: "gmail",
          externalAccountId: `viewer-sub-${t.tenantId}`,
          externalEmail: "viewer-mailbox@gmail.example.test",
          grantedScopes: [],
        },
      });
      const response = await request(app).delete(`/v1/dashboard/connections/${other.id}`).set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect((await prisma.connection.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("REVOKED");
    });
  });

  describe("agent grants: create for yourself, list your own (ADMIN: all), revoke your own (ADMIN: any)", () => {
    const grantsPath = () => `/v1/dashboard/agents/${t.agentId}/grants`;

    it("lets a VIEWER create a grant for themselves and returns the token once", async () => {
      const response = await request(app).post(grantsPath()).set(as(t.tokens.viewer));
      expect(response.status).toBe(201);
      expect(response.body.token).toMatch(/^gp_agt_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
      expect(response.body.grant).toMatchObject({ agent_id: t.agentId, user_id: t.userIds.viewer, revoked_at: null });
      expect(response.body.claude_code_command).toContain(`Authorization: Bearer ${response.body.token}`);

      const stored = await prisma.agentUserGrant.findUniqueOrThrow({ where: { id: response.body.grant.id } });
      expect(stored.tokenHash).not.toContain(response.body.token);
      expect(JSON.stringify(stored)).not.toContain(response.body.token);

      const list = await request(app).get(grantsPath()).set(as(t.tokens.viewer));
      expect(JSON.stringify(list.body)).not.toContain(response.body.token);
    });

    it("rejects a personal access token and the root token creating a grant", async () => {
      const pat = await request(app).post(grantsPath()).set(as(t.tokens.pat));
      const root = await request(app)
        .post(grantsPath())
        .set({ "X-Root-Admin-Token": ROOT_TOKEN, "X-Gatepoint-Tenant": t.tenantId });
      expect([pat.status, root.status]).toEqual([403, 403]);
    });

    it("answers 404 for an agent that is not in the tenant", async () => {
      const response = await request(app).post("/v1/dashboard/agents/no-such-agent/grants").set(as(t.tokens.viewer));
      expect(response.status).toBe(404);
    });

    it("lists only the caller's own grants for a VIEWER, and every grant for an ADMIN", async () => {
      const viewer = await request(app).get(grantsPath()).set(as(t.tokens.viewer));
      const admin = await request(app).get(grantsPath()).set(as(t.tokens.admin));
      const ids = (body: { grants: { id: string; user_id: string }[] }) => body.grants.map((grant) => grant.id);

      expect(viewer.status).toBe(200);
      expect(viewer.body.grants.every((grant: { user_id: string }) => grant.user_id === t.userIds.viewer)).toBe(true);
      expect(ids(viewer.body)).not.toContain(t.grantId);
      expect(ids(admin.body)).toContain(t.grantId);
    });

    it("rejects a VIEWER revoking the REVIEWER's grant and leaves it active", async () => {
      const response = await request(app).delete(`${grantsPath()}/${t.grantId}`).set(as(t.tokens.viewer));
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect((await prisma.agentUserGrant.findUniqueOrThrow({ where: { id: t.grantId } })).revokedAt).toBeNull();
    });

    it("lets the owner revoke their grant, then reports it already revoked", async () => {
      const created = await request(app).post(grantsPath()).set(as(t.tokens.reviewer));
      const path = `${grantsPath()}/${created.body.grant.id}`;
      const first = await request(app).delete(path).set(as(t.tokens.reviewer));
      const second = await request(app).delete(path).set(as(t.tokens.reviewer));
      expect([first.status, first.body.revoked, second.status, second.body.revoked]).toEqual([200, true, 200, false]);
      expect(first.body.grant.revoked_at).not.toBeNull();
    });

    it("lets an ADMIN revoke another user's grant", async () => {
      const created = await request(app).post(grantsPath()).set(as(t.tokens.viewer));
      const response = await request(app).delete(`${grantsPath()}/${created.body.grant.id}`).set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body.revoked).toBe(true);
    });
  });
});
