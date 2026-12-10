// The Dropbox presets decide real calls: rows built by presetCondition are saved through
// PUT /v1/dashboard/rules, compiled, and evaluated by executeAction against facts the fake Dropbox
// reports (its own lowercase path, the links a file already has). Real Postgres, CONNECTOR_MODE=fake.
//
// Negative cases:
// - "Never share publicly" denies a public link, a link that leaves the audience out (Dropbox's default
//   is public), and a team link on a file that already has a public link, and none of them creates a
//   link.
// - "Only these folders" denies a file outside /Work however the agent spells the path, and the rules
//   API refuses a folder entry in another case (it would never match the lowercase fact).
// - On a move, "Only these folders" denies moving a file out of /Work (to /Public) and moving one
//   into /Work from elsewhere, and neither move happens.
import { randomBytes, randomUUID } from "crypto";
import type { Express } from "express";
import {
  DROPBOX_DEMO_CONTRACT_PATH,
  DROPBOX_DEMO_PERSONAL_PATH,
  DROPBOX_DEMO_PLAN_PATH,
  DROPBOX_DEMO_PRESS_KIT_PATH,
  DROPBOX_SCOPES,
  dropboxGetFile,
  dropboxMoveFile,
  dropboxShareLink,
  FakeDropboxClient,
  presetCondition,
} from "@gatepoint/connectors";
import type { GridCondition } from "@gatepoint/policy";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.CONNECTOR_MODE = "fake";
const databaseUrl = useTestDatabase();

const { executeAction } = await import("../pipeline/executeAction");
const { existingKitFake, resetKitFakes } = await import("../pipeline/connectors/kit");

describe.skipIf(!databaseUrl)("Dropbox presets govern executeAction (real database, fake Dropbox)", () => {
  let app: Express;
  let prisma: PrismaClient;
  let t: SeededTenant;
  let connectionId: string;

  const admin = () => ({ "X-Root-Admin-Token": t.tokens.admin });

  beforeAll(async () => {
    const { createApp } = await import("../app");
    app = createApp();
    ({ prisma } = await import("../prisma"));
    const { seedGridDefaults } = await import("./gridCells");

    t = await seedTenant(prisma, "dropbox-presets");
    // seedTenant writes an allow-everything policy for its agent; the grid must be all that applies.
    await prisma.policy.deleteMany({ where: { tenantId: t.tenantId } });
    await prisma.$transaction((tx) => seedGridDefaults(tx, t.tenantId));
    const connection = await prisma.connection.create({
      data: {
        tenantId: t.tenantId,
        userId: t.userIds.admin,
        connectorId: "dropbox",
        externalAccountId: `dbid:${randomBytes(4).toString("hex")}`,
        externalEmail: "priya@acme.com",
        grantedScopes: Object.values(DROPBOX_SCOPES),
      },
    });
    connectionId = connection.id;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [t?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  beforeEach(() => {
    resetKitFakes();
  });

  /** An agent whose own cell for the action is Allow with these rows. */
  async function agentWith(actionId: string, conditions: GridCondition[]): Promise<string> {
    const id = randomUUID();
    await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `dropbox-presets-${id.slice(0, 8)}` } });
    const response = await request(app)
      .put(`/v1/dashboard/rules/${id}/${actionId}`)
      .set(admin())
      .send({ effect: "ALLOW", conditions });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return id;
  }

  const run = (agentId: string, actionId: string, args: Record<string, unknown>) =>
    executeAction({ tenantId: t.tenantId, agentId, userId: t.userIds.admin, actionId, args });

  const fake = () =>
    existingKitFake("dropbox", { tenantId: t.tenantId, connectionId }) as FakeDropboxClient | undefined;

  describe("Never share publicly", () => {
    let agentId: string;
    beforeAll(async () => {
      agentId = await agentWith("dropbox.share_link", [presetCondition(dropboxShareLink, "never_public_link")]);
    });

    it("lets a team link through", async () => {
      const result = await run(agentId, "dropbox.share_link", { path: DROPBOX_DEMO_PLAN_PATH, audience: "team" });
      expect(result).toMatchObject({ status: "succeeded" });
      expect(fake()!.linksOf(DROPBOX_DEMO_PLAN_PATH)).toMatchObject([{ visibility: "team_only" }]);
    });

    it.each([
      ["a public link", { path: DROPBOX_DEMO_PLAN_PATH, audience: "public" }],
      ["a link that leaves the audience out", { path: DROPBOX_DEMO_PLAN_PATH }],
      ["a team link on a file that already has a public link", { path: DROPBOX_DEMO_PRESS_KIT_PATH, audience: "team" }],
    ])("denies %s, and creates no link", async (_label, args) => {
      const result = await run(agentId, "dropbox.share_link", args);
      expect(result).toMatchObject({ status: "denied", phase: "request" });
      expect(fake()?.writes ?? []).toEqual([]);
    });
  });

  describe("Only these folders", () => {
    it("allows /Work in any case and denies a file outside it", async () => {
      const agentId = await agentWith("dropbox.get_file", [
        presetCondition(dropboxGetFile, "only_folders", { values: ["/Work"] }),
      ]);
      expect(await run(agentId, "dropbox.get_file", { path: "/WORK/q4 plan.md" })).toMatchObject({
        status: "succeeded",
      });
      expect(await run(agentId, "dropbox.get_file", { path: DROPBOX_DEMO_PERSONAL_PATH })).toMatchObject({
        status: "denied",
      });
    });

    it("on a move, denies leaving /Work and coming into it, and allows a move within it", async () => {
      const agentId = await agentWith("dropbox.move_file", [
        presetCondition(dropboxMoveFile, "only_folders", { values: ["/Work"] }),
      ]);
      expect(
        await run(agentId, "dropbox.move_file", {
          fromPath: DROPBOX_DEMO_CONTRACT_PATH,
          toPath: "/Public/contract.txt",
        }),
      ).toMatchObject({ status: "denied" });
      expect(
        await run(agentId, "dropbox.move_file", {
          fromPath: DROPBOX_DEMO_PERSONAL_PATH,
          toPath: "/Work/Taxes 2025.txt",
        }),
      ).toMatchObject({ status: "denied" });
      expect(fake()?.writes ?? []).toEqual([]);
      expect(
        await run(agentId, "dropbox.move_file", {
          fromPath: DROPBOX_DEMO_PLAN_PATH,
          toPath: "/Work/Archive/Q4 plan.md",
        }),
      ).toMatchObject({ status: "succeeded" });
    });

    it("refuses a folder entry in another case, which would never match", async () => {
      const id = randomUUID();
      await prisma.agent.create({ data: { id, tenantId: t.tenantId, name: `dropbox-presets-${id.slice(0, 8)}` } });
      const response = await request(app)
        .put(`/v1/dashboard/rules/${id}/dropbox.get_file`)
        .set(admin())
        .send({
          effect: "ALLOW",
          conditions: [{ field: "derived.top_folder", operator: "not_in", value: ["/Work"], effect: "BLOCK" }],
        });
      expect(response.status).toBe(400);
    });
  });
});
