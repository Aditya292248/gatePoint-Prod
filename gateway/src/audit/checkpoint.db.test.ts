// Signed decision log checkpoints against a real Postgres, through the dashboard routes:
// GET /v1/dashboard/audit/checkpoint, POST .../checkpoint/verify and GET .../checkpoint/key.
//
// Negative cases: a checkpoint of tenant A is rejected for tenant B ("wrong_tenant") and reads
// nothing of A's chain; a checkpoint signed by another key is "unknown_key", and one whose
// statement was edited after signing is "bad_signature"; with the append-only trigger disabled
// inside one transaction, an earlier entry rewritten with every later hash recomputed (a chain
// that still passes verifyChain) fails verification of a checkpoint taken before the rewrite, as
// does a chain truncated below the checkpoint's seq.
import { createPublicKey, randomBytes, verify as nodeVerify } from "crypto";
import { getPublicKey } from "@noble/ed25519";
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import { canonicalize } from "json-canonicalize";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const caSeed = randomBytes(32);
process.env.GW_CA_ED25519_PRIVATE_B64 = caSeed.toString("base64");
process.env.GW_CA_ED25519_PUBLIC_B64 = "";
const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { appendDecisionNow, hashEntry, verifyChain } = await import("./chain");
const { signCheckpoint } = await import("./checkpoint");
const { ed25519KeyId, parseEd25519SigningKey } = await import("../lib/ed25519");

interface Checkpoint {
  statement: { tenantId: string; seq: string; hash: string; keyId: string; at: string; version: number; type: string };
  signature: string;
  publicKey: string;
}

describe.skipIf(!databaseUrl)("signed decision log checkpoints (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const exportCheckpoint = (token: string) => request(app).get("/v1/dashboard/audit/checkpoint").set(as(token));
  const verify = (token: string, body: unknown) =>
    request(app)
      .post("/v1/dashboard/audit/checkpoint/verify")
      .set(as(token))
      .send(body as object);

  async function appendMany(tenantId: string, count: number) {
    for (let i = 0; i < count; i++) {
      await appendDecisionNow({ tenantId, kind: "rule.changed", payload: { index: i } }, prisma);
    }
  }

  async function checkpointOf(tenant: SeededTenant): Promise<Checkpoint> {
    const response = await exportCheckpoint(tenant.tokens.viewer);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response.body as Checkpoint;
  }

  /** Runs SQL with the append-only row trigger off, inside one transaction: no other session sees it off. */
  async function tamper(run: (sql: (query: string, ...values: unknown[]) => Promise<unknown>) => Promise<void>) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" DISABLE TRIGGER "DecisionLog_append_only"`);
      await run((query, ...values) => tx.$executeRawUnsafe(query, ...values));
      await tx.$executeRawUnsafe(`ALTER TABLE "DecisionLog" ENABLE TRIGGER "DecisionLog_append_only"`);
    });
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    a = await seedTenant(prisma, "ckpt-a");
    b = await seedTenant(prisma, "ckpt-b");
    await appendMany(a.tenantId, 5);
    await appendMany(b.tenantId, 2);
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      await prisma.$disconnect();
    }
  });

  it("exports a signed checkpoint of the chain head as a JSON download", async () => {
    const head = await prisma.decisionLog.findFirstOrThrow({
      where: { tenantId: a.tenantId },
      orderBy: { seq: "desc" },
    });
    const response = await exportCheckpoint(a.tokens.viewer);
    expect(response.status).toBe(200);
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="gatepoint-checkpoint-${head.seq}.json"`,
    );
    const checkpoint = response.body as Checkpoint;
    expect(checkpoint.statement).toEqual({
      type: "gatepoint.decision-log.checkpoint",
      version: 1,
      tenantId: a.tenantId,
      seq: head.seq.toString(),
      hash: head.hash,
      at: expect.any(String),
      keyId: ed25519KeyId(getPublicKey(caSeed)),
    });

    // An outsider can check it offline with nothing but the public key.
    const publicKey = createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(checkpoint.publicKey, "base64")]),
      format: "der",
      type: "spki",
    });
    expect(
      nodeVerify(
        null,
        Buffer.from(canonicalize(checkpoint.statement)),
        publicKey,
        Buffer.from(checkpoint.signature, "base64"),
      ),
    ).toBe(true);
  });

  it("serves the public key and its id, never the private key", async () => {
    const response = await request(app).get("/v1/dashboard/audit/checkpoint/key").set(as(a.tokens.viewer));
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      algorithm: "Ed25519",
      keyId: ed25519KeyId(getPublicKey(caSeed)),
      publicKey: Buffer.from(getPublicKey(caSeed)).toString("base64"),
    });
    expect(response.body.publicKeyPem).toMatch(/^-----BEGIN PUBLIC KEY-----\n/);
    expect(JSON.stringify(response.body)).not.toContain(caSeed.toString("base64"));
  });

  it("verifies an exported checkpoint, also after the chain has grown", async () => {
    const checkpoint = await checkpointOf(a);
    const first = await verify(a.tokens.viewer, checkpoint);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      ok: true,
      seq: checkpoint.statement.seq,
      checked: Number(checkpoint.statement.seq) + 1,
    });

    await appendMany(a.tenantId, 2);
    const later = await verify(a.tokens.viewer, checkpoint);
    expect(later.body).toMatchObject({ ok: true, seq: checkpoint.statement.seq });
  });

  it("rejects another tenant's checkpoint (wrong_tenant) without reading that chain", async () => {
    const checkpoint = await checkpointOf(a);
    const response = await verify(b.tokens.viewer, checkpoint);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: false, reason: "wrong_tenant" });
    const body = JSON.stringify(response.body);
    expect(body).not.toContain(checkpoint.statement.hash);
    expect(body).not.toContain(a.tenantId);
  });

  it("rejects a checkpoint signed by a different key", async () => {
    const other = parseEd25519SigningKey(randomBytes(32).toString("base64"), undefined)!;
    const head = await prisma.decisionLog.findFirstOrThrow({
      where: { tenantId: a.tenantId },
      orderBy: { seq: "desc" },
    });
    const forged = signCheckpoint(other, { tenantId: a.tenantId, seq: head.seq, hash: head.hash });
    const response = await verify(a.tokens.viewer, forged);
    expect(response.body).toMatchObject({ ok: false, reason: "unknown_key" });

    // Naming this gateway's keyId with the other key's signature does not help either.
    const spoofed = { ...forged, statement: { ...forged.statement, keyId: ed25519KeyId(getPublicKey(caSeed)) } };
    expect((await verify(a.tokens.viewer, spoofed)).body).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("rejects a statement edited after signing", async () => {
    const checkpoint = await checkpointOf(a);
    const edited = { ...checkpoint, statement: { ...checkpoint.statement, hash: "0".repeat(64) } };
    expect((await verify(a.tokens.viewer, edited)).body).toMatchObject({ ok: false, reason: "bad_signature" });
  });

  it("rejects malformed bodies with 400", async () => {
    const checkpoint = await checkpointOf(a);
    for (const body of [{}, { ...checkpoint, extra: 1 }, { ...checkpoint, signature: "not base64!" }]) {
      expect((await verify(a.tokens.viewer, body)).status).toBe(400);
    }
  });

  it("requires a signed-in member", async () => {
    expect((await request(app).get("/v1/dashboard/audit/checkpoint")).status).toBe(401);
    expect((await request(app).post("/v1/dashboard/audit/checkpoint/verify").send({})).status).toBe(401);
    expect((await request(app).get("/v1/dashboard/audit/checkpoint/key")).status).toBe(401);
  });

  it("answers 404 for an empty chain, and exporting appends nothing to the chain", async () => {
    const empty = await seedTenant(prisma, "ckpt-empty");
    try {
      expect((await exportCheckpoint(empty.tokens.viewer)).status).toBe(404);
      expect(await prisma.decisionLog.count({ where: { tenantId: empty.tenantId } })).toBe(0);

      const before = await prisma.decisionLog.count({ where: { tenantId: a.tenantId } });
      await checkpointOf(a);
      expect(await prisma.decisionLog.count({ where: { tenantId: a.tenantId } })).toBe(before);
    } finally {
      await cleanupTenants(prisma, [empty.tenantId]);
    }
  });

  it("refuses to checkpoint a chain that does not verify", async () => {
    const t = await seedTenant(prisma, "ckpt-broken");
    try {
      await appendMany(t.tenantId, 3);
      await tamper(async (sql) => {
        await sql(
          `UPDATE "DecisionLog" SET "payload" = '{"index": 9}' WHERE "tenantId" = $1 AND "seq" = 2`,
          t.tenantId,
        );
      });
      const response = await exportCheckpoint(t.tokens.viewer);
      expect(response.status).toBe(409);
      expect(response.body.error).toMatchObject({ code: "chain_broken", details: { firstBadSeq: "2" } });
    } finally {
      await cleanupTenants(prisma, [t.tenantId]);
    }
  });

  it("detects an earlier entry rewritten with every later hash recomputed", async () => {
    const t = await seedTenant(prisma, "ckpt-rewrite");
    try {
      await appendMany(t.tenantId, 5);
      const checkpoint = await checkpointOf(t);
      expect((await verify(t.tokens.viewer, checkpoint)).body).toMatchObject({ ok: true });

      // Someone with the table owner's role rewrites entry 2 and re-chains everything after it.
      const rows = await prisma.decisionLog.findMany({ where: { tenantId: t.tenantId }, orderBy: { seq: "asc" } });
      await tamper(async (sql) => {
        let prevHash = rows[1].hash;
        for (const row of rows.slice(2)) {
          const payload = row.seq === 2n ? { index: 999 } : row.payload;
          const hash = hashEntry({ ...row, payload, prevHash });
          await sql(
            `UPDATE "DecisionLog" SET "payload" = $2::jsonb, "prevHash" = $3, "hash" = $4 WHERE "id" = $1`,
            row.id,
            JSON.stringify(payload),
            prevHash,
            hash,
          );
          prevHash = hash;
        }
      });

      // The chain on its own looks fine: that is the gap checkpoints close.
      expect(await verifyChain(t.tenantId, prisma)).toMatchObject({ ok: true });
      const response = await verify(t.tokens.viewer, checkpoint);
      expect(response.body).toMatchObject({ ok: false, reason: "hash_mismatch", seq: checkpoint.statement.seq });
    } finally {
      await cleanupTenants(prisma, [t.tenantId]);
    }
  });

  it("detects a chain truncated below the checkpoint's seq", async () => {
    const t = await seedTenant(prisma, "ckpt-truncate");
    try {
      await appendMany(t.tenantId, 5);
      const checkpoint = await checkpointOf(t);
      await tamper(async (sql) => {
        await sql(`DELETE FROM "DecisionLog" WHERE "tenantId" = $1 AND "seq" > 3`, t.tenantId);
      });

      expect(await verifyChain(t.tenantId, prisma)).toMatchObject({ ok: true, checked: 4 });
      const response = await verify(t.tokens.viewer, checkpoint);
      expect(response.body).toMatchObject({
        ok: false,
        reason: "truncated",
        seq: checkpoint.statement.seq,
        lastSeq: "3",
      });
    } finally {
      await cleanupTenants(prisma, [t.tenantId]);
    }
  });
});
