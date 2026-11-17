// Without GW_CA_ED25519_PRIVATE_B64 the checkpoint routes answer 503 for a signed-in member and
// sign nothing (a separate file: the config is read once per process).
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

process.env.GW_CA_ED25519_PRIVATE_B64 = "";
process.env.GW_CA_ED25519_PUBLIC_B64 = "";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");

describe.skipIf(!databaseUrl)("checkpoints without a CA key (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });
  const as = { "X-Root-Admin-Token": "" };

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    a = await seedTenant(prisma, "ckpt-nokey");
    as["X-Root-Admin-Token"] = a.tokens.viewer;
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("answers 503 checkpoints_not_configured on all three routes", async () => {
    const responses = [
      await request(app).get("/v1/dashboard/audit/checkpoint").set(as),
      await request(app).get("/v1/dashboard/audit/checkpoint/key").set(as),
      await request(app)
        .post("/v1/dashboard/audit/checkpoint/verify")
        .set(as)
        .send({
          statement: {
            type: "gatepoint.decision-log.checkpoint",
            version: 1,
            tenantId: a.tenantId,
            seq: "0",
            hash: "0".repeat(64),
            at: new Date().toISOString(),
            keyId: "0".repeat(64),
          },
          signature: "AAAA",
        }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(response.body.error.code).toBe("checkpoints_not_configured");
    }
  });
});
