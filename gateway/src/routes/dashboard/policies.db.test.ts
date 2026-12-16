// Hand-written policies after the JSON policy editor was removed, against a real Postgres with
// CONNECTOR_MODE=fake: the JSON create, update, read and generate routes are gone (404), policies
// written by hand before that keep deciding real connector calls, and an ADMIN can remove one with
// DELETE /v1/dashboard/policies/:policyId (rule.changed in the same transaction).
//
// Negative cases: every removed route answers 404 and writes nothing; an existing hand-written
// Block still denies a call the grid would allow; a VIEWER or REVIEWER removing a policy gets 403
// and the Block keeps denying; removing a custom grid policy leaves its cell at Block (never
// looser); a grid policy that is not custom is a 409; another tenant's policy is a 404.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import { GMAIL_SCOPES } from "@gatepoint/connectors";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  cleanupTenants,
  policyDocument,
  seedTenant,
  useTestDatabase,
  writeHandWrittenPolicy,
  type SeededTenant,
} from "../../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../../pipeline/executeAction");
const { resetFakeMailboxes } = await import("../../pipeline/connectors/gmail");

const SEARCH = "gmail.search_messages";

interface CellBody {
  agent_key: string;
  action_id: string;
  effect: string;
  custom: boolean;
  overridden_by: string | null;
}

describe.skipIf(!databaseUrl)("hand-written policies without the JSON editor (real database)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let other: SeededTenant;

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const remove = (policyId: string, token: string) =>
    request(app)
      .delete(`/v1/dashboard/policies/${encodeURIComponent(policyId)}`)
      .set(as(token));
  const search = (agentId: string) =>
    executeAction({ tenantId: t.tenantId, agentId, userId: t.userIds.admin, actionId: SEARCH, args: { query: "x" } });
  const cellOf = async (agentKey: string, actionId: string): Promise<CellBody | undefined> => {
    const grid = await request(app).get("/v1/dashboard/rules").set(as(t.tokens.viewer)).expect(200);
    return (grid.body.cells as CellBody[]).find((cell) => cell.agent_key === agentKey && cell.action_id === actionId);
  };
  const head = async () =>
    (await prisma.decisionLog.findFirst({ where: { tenantId: t.tenantId }, orderBy: { seq: "desc" } }))?.seq ?? -1n;
  const ruleChanges = async (since: bigint) =>
    (
      await prisma.decisionLog.findMany({
        where: { tenantId: t.tenantId, kind: "rule.changed", seq: { gt: since } },
        orderBy: { seq: "asc" },
      })
    ).map((row) => row.payload as Record<string, unknown>);
  const enabledVersions = (policyIdentifier: string) =>
    prisma.policy.findMany({
      where: { tenantId: t.tenantId, policyIdentifier, isEnabled: true },
      select: { id: true, version: true, policyJson: true },
    });

  async function newAgent(): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `hand-${id.slice(0, 8)}` } });
    return id;
  }

  /** A hand-written policy that blocks every action of `agentId`, as the JSON editor used to write it. */
  async function handWrittenBlock(agentId: string) {
    const identifier = `hand-block-${randomBytes(4).toString("hex")}`;
    const written = await writeHandWrittenPolicy(prisma, t.tenantId, {
      ...policyDocument(t.tenantId, identifier, agentId),
      default_effect: "deny",
    });
    return { identifier, written };
  }

  /** A grid:<agentId>:<action> policy edited by hand: the grid shows its cell custom (read-only). */
  async function customGridBlock(agentId: string) {
    const save = await request(app)
      .put(`/v1/dashboard/rules/${agentId}/${SEARCH}`)
      .set(as(t.tokens.admin))
      .send({ effect: "ALLOW" });
    expect(save.status, JSON.stringify(save.body)).toBe(200);
    const identifier = `grid:${agentId}:${SEARCH}`;
    const [compiled] = await enabledVersions(identifier);
    const written = await writeHandWrittenPolicy(prisma, t.tenantId, {
      ...(compiled.policyJson as Record<string, unknown>),
      default_effect: "deny",
    });
    return { identifier, written };
  }

  beforeAll(async () => {
    const { createApp } = await import("../../app");
    app = createApp();
    ({ prisma } = await import("../../prisma"));
    const { seedGridDefaults } = await import("../../policies/gridCells");

    t = await seedTenant(prisma, "hand");
    other = await seedTenant(prisma, "hand-other");
    // Only the grid defaults (search is ALLOW for every agent) and the policies each test writes apply.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "google",
        externalAccountId: `sub-${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: [GMAIL_SCOPES.readonly, GMAIL_SCOPES.compose, GMAIL_SCOPES.send],
      },
    });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId, other?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetFakeMailboxes();
  });

  describe("GET /v1/dashboard/policies", () => {
    it("answers 400 for a repeated agent_id", async () => {
      const response = await request(app)
        .get("/v1/dashboard/policies?agent_id=a-1&agent_id=b-2")
        .set(as(t.tokens.viewer));
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_request");
    });
  });

  describe("the JSON policy editor routes are gone", () => {
    it.each([
      ["POST", "/v1/dashboard/policies/generate"],
      ["POST", "/v1/dashboard/policies"],
      ["PUT", "/v1/dashboard/policies/:policyId"],
      ["GET", "/v1/dashboard/policies/:agentId"],
    ] as const)("%s %s answers 404 and writes nothing", async (method, path) => {
      const identifier = `json-${randomBytes(4).toString("hex")}`;
      const url = path.replace(":policyId", identifier).replace(":agentId", t.agentId);
      const document = policyDocument(t.tenantId, identifier, t.agentId);
      const before = await prisma.policy.count({ where: { tenantId: t.tenantId } });

      const call = request(app)[method.toLowerCase() as "get" | "post" | "put"](url).set(as(t.tokens.admin));
      const response = await (method === "GET"
        ? call
        : call.send({
            policy: document,
            description: "Block every request.",
            scope: { tenant_id: t.tenantId, agent_id: t.agentId },
          }));

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
      expect(await prisma.policy.count({ where: { tenantId: t.tenantId } })).toBe(before);
    });
  });

  describe("existing hand-written policies stay enforced", () => {
    it("a hand-written Block still denies a call the grid allows", async () => {
      const agentId = await newAgent();
      const { identifier } = await handWrittenBlock(agentId);

      const denied = await search(agentId);
      expect(denied).toMatchObject({ status: "denied", phase: "request" });
      expect(await cellOf(agentId, SEARCH)).toMatchObject({ effect: "BLOCK", overridden_by: identifier });
      // The grid's own default for every other agent is unchanged.
      expect(await search(await newAgent())).toMatchObject({ status: "succeeded" });
    });

    it("a hand-edited grid policy still denies and shows read-only (custom)", async () => {
      const agentId = await newAgent();
      await customGridBlock(agentId);

      expect(await search(agentId)).toMatchObject({ status: "denied" });
      expect(await cellOf(agentId, SEARCH)).toMatchObject({ effect: "BLOCK", custom: true });
    });
  });

  describe("DELETE /v1/dashboard/policies/:policyId", () => {
    it.each(["viewer", "reviewer"] as const)("rejects a %s with 403, logs nothing and keeps denying", async (role) => {
      const agentId = await newAgent();
      const { identifier, written } = await customGridBlock(agentId);
      const since = await head();

      const response = await remove(identifier, t.tokens[role]);
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("insufficient_role");

      expect(await enabledVersions(identifier)).toMatchObject([{ id: written.id }]);
      expect(await ruleChanges(since)).toEqual([]);
      expect(await search(agentId)).toMatchObject({ status: "denied" });
    });

    it("lets an ADMIN replace a custom grid policy with a grid Block, logged, and the cell is editable again", async () => {
      const agentId = await newAgent();
      const { identifier, written } = await customGridBlock(agentId);
      const since = await head();

      const response = await remove(identifier, t.tokens.admin);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toEqual({
        removed: { policy_id: identifier, disabled_version: written.version },
        replaced_by: {
          policy_id: identifier,
          version: written.version + 1,
          agent_key: agentId,
          action_id: SEARCH,
          effect: "BLOCK",
        },
      });

      // Nothing loosened: the cell is a grid Block now, no longer custom.
      expect(await search(agentId)).toMatchObject({ status: "denied" });
      expect(await cellOf(agentId, SEARCH)).toMatchObject({ effect: "BLOCK", custom: false, overridden_by: null });
      expect(await ruleChanges(since)).toEqual([
        expect.objectContaining({
          change: "updated",
          reason: "custom_removed",
          policyIdentifier: identifier,
          previousPolicyRowId: written.id,
          oldVersion: written.version,
          newVersion: written.version + 1,
          changedByUserId: t.userIds.admin,
        }),
      ]);

      const save = await request(app)
        .put(`/v1/dashboard/rules/${agentId}/${SEARCH}`)
        .set(as(t.tokens.admin))
        .send({ effect: "ALLOW" });
      expect(save.status, JSON.stringify(save.body)).toBe(200);
      expect(await search(agentId)).toMatchObject({ status: "succeeded" });
    });

    it("lets an ADMIN disable a hand-written policy outside the grid, logged", async () => {
      const agentId = await newAgent();
      const { identifier, written } = await handWrittenBlock(agentId);
      const since = await head();

      const response = await remove(identifier, t.tokens.admin);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toEqual({
        removed: { policy_id: identifier, disabled_version: 1 },
        replaced_by: null,
      });

      expect(await enabledVersions(identifier)).toEqual([]);
      expect(await ruleChanges(since)).toEqual([
        expect.objectContaining({
          change: "disabled",
          reason: "custom_removed",
          policyIdentifier: identifier,
          previousPolicyRowId: written.id,
          newVersion: null,
          changedByUserId: t.userIds.admin,
        }),
      ]);
      // The grid decides again: the "*" default for search is Allow.
      expect(await cellOf(agentId, SEARCH)).toMatchObject({ effect: "ALLOW", overridden_by: null });
    });

    it("replaces a custom grid policy that has no cell row, creating the cell at Block", async () => {
      const agentId = await newAgent();
      const identifier = `grid:${agentId}:${SEARCH}`;
      await writeHandWrittenPolicy(prisma, t.tenantId, {
        policy_id: identifier,
        schema_version: "2024-05-01",
        name: "hand-written",
        scope: { tenant_id: t.tenantId, agent_id: agentId, tool_id: SEARCH },
        default_effect: "allow",
      });
      expect(await cellOf(agentId, SEARCH)).toMatchObject({ custom: true });

      const response = await remove(identifier, t.tokens.admin);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.replaced_by).toMatchObject({ agent_key: agentId, action_id: SEARCH, effect: "BLOCK" });

      const cell = await prisma.ruleGridCell.findUniqueOrThrow({
        where: {
          cellKey: {
            layer: "ADMIN",
            subjectType: "ORG",
            subjectId: "*",
            tenantId: t.tenantId,
            agentKey: agentId,
            actionId: SEARCH,
          },
        },
      });
      expect(cell).toMatchObject({ effect: "BLOCK", custom: false, compiledPolicyIdentifier: identifier });
      // The hand-written Allow is gone and nothing allows more than before: the call is blocked now.
      expect(await search(agentId)).toMatchObject({ status: "denied" });
    });

    it("replaces a custom All agents rule with a Block that every agent without its own rule follows", async () => {
      const action = "gmail.get_message";
      const identifier = `grid:*:${action}`;
      const [compiled] = await enabledVersions(identifier);
      await writeHandWrittenPolicy(prisma, t.tenantId, {
        ...(compiled.policyJson as Record<string, unknown>),
        default_effect: "allow",
        description: "hand-edited",
      });
      expect(await cellOf("*", action)).toMatchObject({ custom: true, effect: "ALLOW" });

      try {
        const response = await remove(identifier, t.tokens.admin);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        expect(await cellOf("*", action)).toMatchObject({ custom: false, effect: "BLOCK" });
        expect(await cellOf(await newAgent(), action)).toMatchObject({ effect: "BLOCK" });
      } finally {
        // Give the other tests their default back.
        await request(app).put(`/v1/dashboard/rules/*/${action}`).set(as(t.tokens.admin)).send({ effect: "ALLOW" });
      }
    });

    it("answers 409 and logs once when another removal commits while this one is running", async () => {
      const { CHAIN_TX_OPTIONS } = await import("../../audit/chain");
      const { removeCustomPolicy } = await import("../../policies/gridCells");
      const agentId = await newAgent();
      const { identifier } = await handWrittenBlock(agentId);
      const since = await head();

      // The first policy read lets another admin's removal commit on its own connection, before
      // this transaction has locked or written anything.
      let interleaved = false;
      const racing = prisma.$transaction(async (tx) => {
        const policy = new Proxy(tx.policy, {
          get(target, prop, receiver) {
            if (prop !== "findFirst") return Reflect.get(target, prop, receiver);
            return async (args: Parameters<typeof tx.policy.findFirst>[0]) => {
              const row = await target.findFirst(args);
              if (!interleaved) {
                interleaved = true;
                await remove(identifier, t.tokens.admin).expect(200);
              }
              return row;
            };
          },
        });
        const db = new Proxy(tx, { get: (target, prop) => (prop === "policy" ? policy : Reflect.get(target, prop)) });
        return removeCustomPolicy(db, t.tenantId, identifier, t.userIds.admin);
      }, CHAIN_TX_OPTIONS);

      await expect(racing).rejects.toMatchObject({ status: 409, code: "conflict" });
      expect(interleaved).toBe(true);
      expect(await enabledVersions(identifier)).toEqual([]);
      expect(await ruleChanges(since)).toHaveLength(1);
    });

    it("refuses a grid policy that is not custom with 409 not_custom", async () => {
      const identifier = `grid:*:${SEARCH}`;
      const before = await enabledVersions(identifier);

      const response = await remove(identifier, t.tokens.admin);
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe("not_custom");
      expect(await enabledVersions(identifier)).toEqual(before);
    });

    it("answers 404 for an unknown policy and for another tenant's policy", async () => {
      const unknown = await remove(`missing-${randomBytes(4).toString("hex")}`, t.tokens.admin);
      expect(unknown.status).toBe(404);
      expect(unknown.body.error.code).toBe("policy_not_found");

      const foreign = await remove(other.policyIdentifier, t.tokens.admin);
      expect(foreign.status).toBe(404);
      expect(
        await prisma.policy.count({
          where: { tenantId: other.tenantId, policyIdentifier: other.policyIdentifier, isEnabled: true },
        }),
      ).toBe(1);
    });
  });
});
