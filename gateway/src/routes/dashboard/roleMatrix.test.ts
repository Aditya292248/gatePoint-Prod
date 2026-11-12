// Role matrix for one representative route per role level, against a real Postgres:
// VIEWER (list agents), REVIEWER (approve and deny tool calls) and ADMIN (update and
// create policies, save and delete policy tests), plus connections (listed by any role,
// disconnected by their owner or an ADMIN). Negative cases: a VIEWER cannot approve, a
// REVIEWER cannot update a policy, and a VIEWER cannot disconnect another user's Gmail.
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
  });

  describe("REVIEWER route: approve and deny", () => {
    it("rejects a VIEWER approving with 403 insufficient_role and leaves the call pending", async () => {
      const callId = t.toolCallIds[0];
      const response = await request(app).post(`/v1/dashboard/tool-calls/${callId}/approve`).set(as(t.tokens.viewer));

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");
      expect((await prisma.toolCall.findUniqueOrThrow({ where: { id: callId } })).status).toBe("PENDING");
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
      expect(response.body.toolCall.status).toBe("SUCCEEDED");
      const approval = await prisma.approval.findFirstOrThrow({ where: { toolCallId: callId } });
      expect(approval.status).toBe("APPROVED");
      expect(approval.decidedByUserId).not.toBeNull();
    });

    it("lets an ADMIN deny", async () => {
      const response = await request(app)
        .post(`/v1/dashboard/tool-calls/${t.toolCallIds[2]}/deny`)
        .set(as(t.tokens.admin));
      expect(response.status).toBe(200);
      expect(response.body.toolCall.status).toBe("FAILED");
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

  // Intentional change: creating a policy and saving or deleting policy tests used to be
  // open to any role.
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

    it.each(["viewer", "reviewer"] as const)("rejects a %s saving or deleting a policy test", async (role) => {
      const save = await request(app)
        .post("/v1/dashboard/tests")
        .set(as(t.tokens[role]))
        .send({
          agent_id: t.agentId,
          test_scenario: { name: "x", description: "x", phase: "request", mock_data: {}, expected_effect: "allow" },
        });
      const remove = await request(app).delete(`/v1/dashboard/tests/${t.testId}`).set(as(t.tokens[role]));

      expect([save.status, remove.status]).toEqual([403, 403]);
      expect(await prisma.testScenario.count({ where: { id: t.testId } })).toBe(1);
    });

    it("lets an ADMIN delete a policy test, then answers 404 for it", async () => {
      const first = await request(app).delete(`/v1/dashboard/tests/${t.testId}`).set(as(t.tokens.admin));
      const second = await request(app).delete(`/v1/dashboard/tests/${t.testId}`).set(as(t.tokens.admin));
      expect([first.status, second.status]).toEqual([200, 404]);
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
});
