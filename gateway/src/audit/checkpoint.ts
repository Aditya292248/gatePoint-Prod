/**
 * Signed checkpoints of the decision log (audit/chain.ts). A checkpoint is the gateway CA's
 * Ed25519 signature over the RFC 8785 JSON of
 *   { type, version, tenantId, seq, hash, at, keyId }
 * where seq and hash name an entry of the tenant's chain (its head when exported), `at` is when
 * the checkpoint was signed and keyId is sha256 (hex) of the raw public key. The exported file is
 *   { statement, signature, publicKey }
 * with the signature and the public key in standard Base64. publicKey is there so the file can be
 * checked offline; whoever checks it should pin keyId (or the key) from a copy they trust.
 *
 * A checkpoint kept outside the database proves what the chain looked like at seq: verifying it
 * recomputes the chain from genesis through seq and compares the result with the signed hash, so
 * an entry rewritten at or before seq (even with every later hash recomputed) or entries cut off
 * below seq are detected. Entries after seq are covered only by a later checkpoint.
 *
 * Exporting is not itself a decision-log entry: it changes nothing, any VIEWER can do it, and an
 * entry per download would make the head move every time someone takes a checkpoint of it. The
 * ops AuditLog records who exported which seq.
 */
import { sign, verify } from "@noble/ed25519";
import type { PrismaClient } from "@prisma/client";
import { canonicalize } from "json-canonicalize";
import { z } from "zod";

// Installs the sha512 hook noble's sign and verify need.
import "../lib/ed25519";
import type { Ed25519SigningKey } from "../lib/ed25519";
import { prisma as defaultPrisma } from "../prisma";
import { verifyChainThrough } from "./chain";

export const CHECKPOINT_TYPE = "gatepoint.decision-log.checkpoint";
export const CHECKPOINT_VERSION = 1;

const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "Expected 64 lowercase hex characters");
const base64 = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, "Expected standard Base64");

export const checkpointStatementSchema = z
  .object({
    type: z.literal(CHECKPOINT_TYPE),
    version: z.literal(CHECKPOINT_VERSION),
    tenantId: z.string().min(1).max(128),
    seq: z.string().regex(/^(0|[1-9]\d{0,17})$/, "seq must be a decimal entry number"),
    hash: hex64,
    at: z.string().datetime(),
    keyId: hex64,
  })
  .strict();

export const checkpointSchema = z
  .object({
    statement: checkpointStatementSchema,
    signature: base64,
    publicKey: base64.optional(),
  })
  .strict();

export type CheckpointStatement = z.infer<typeof checkpointStatementSchema>;
export type Checkpoint = z.infer<typeof checkpointSchema>;

/** The bytes a checkpoint's signature covers. */
export function checkpointMessage(statement: CheckpointStatement): Uint8Array {
  return new TextEncoder().encode(canonicalize(statement));
}

/** Signs a statement for the entry `seq` of the tenant's chain, whose hash is `hash`. */
export function signCheckpoint(
  key: Ed25519SigningKey,
  head: { tenantId: string; seq: bigint; hash: string },
  at: Date = new Date(),
): Checkpoint {
  const statement: CheckpointStatement = {
    type: CHECKPOINT_TYPE,
    version: CHECKPOINT_VERSION,
    tenantId: head.tenantId,
    seq: head.seq.toString(),
    hash: head.hash,
    at: at.toISOString(),
    keyId: key.keyId,
  };
  return {
    statement,
    signature: Buffer.from(sign(checkpointMessage(statement), key.secretKey)).toString("base64"),
    publicKey: Buffer.from(key.publicKey).toString("base64"),
  };
}

export type CheckpointExport =
  { status: "ok"; checkpoint: Checkpoint } | { status: "empty" } | { status: "broken"; firstBadSeq: bigint };

/**
 * Signs a checkpoint of the tenant's current chain head, after recomputing the chain up to it:
 * a checkpoint never vouches for a chain that does not verify.
 */
export async function exportCheckpoint(
  tenantId: string,
  key: Ed25519SigningKey,
  client: PrismaClient = defaultPrisma,
): Promise<CheckpointExport> {
  const last = await client.decisionLog.findFirst({
    where: { tenantId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  if (!last) return { status: "empty" };

  const walk = await verifyChainThrough(tenantId, last.seq, client);
  if (!walk.ok) return { status: "broken", firstBadSeq: walk.firstBadSeq };
  // The walk ended before the head only if rows were removed while it ran.
  if (!walk.head || walk.head.seq !== last.seq) return { status: "broken", firstBadSeq: (walk.head?.seq ?? -1n) + 1n };
  return { status: "ok", checkpoint: signCheckpoint(key, { tenantId, ...walk.head }) };
}

export type CheckpointVerification =
  | { ok: true; seq: string; hash: string; checked: number }
  /** Not signed by this gateway's current key. */
  | { ok: false; reason: "unknown_key" }
  /** keyId is this gateway's, but the signature does not match the statement. */
  | { ok: false; reason: "bad_signature" }
  /** A genuine checkpoint of another workspace's chain. Nothing of that chain is read. */
  | { ok: false; reason: "wrong_tenant" }
  /** The chain no longer reaches seq: entries at or below it were removed. */
  | { ok: false; reason: "truncated"; seq: string; lastSeq: string | null }
  /** An entry at or below seq no longer matches its own stored hash or link. */
  | { ok: false; reason: "chain_broken"; seq: string; firstBadSeq: string }
  /** The chain verifies, but its entry at seq has a different hash: history up to seq was rewritten. */
  | { ok: false; reason: "hash_mismatch"; seq: string };

function signatureMatches(checkpoint: Checkpoint, key: Ed25519SigningKey): boolean {
  const signature = Buffer.from(checkpoint.signature, "base64");
  if (signature.length !== 64) return false;
  try {
    return verify(new Uint8Array(signature), checkpointMessage(checkpoint.statement), key.publicKey);
  } catch {
    return false;
  }
}

/**
 * Checks a checkpoint against the tenant's chain as it is now. The file's own publicKey is
 * ignored: only this gateway's key counts.
 */
export async function verifyCheckpoint(
  checkpoint: Checkpoint,
  tenantId: string,
  key: Ed25519SigningKey,
  client: PrismaClient = defaultPrisma,
): Promise<CheckpointVerification> {
  const { statement } = checkpoint;
  if (statement.keyId !== key.keyId) return { ok: false, reason: "unknown_key" };
  if (!signatureMatches(checkpoint, key)) return { ok: false, reason: "bad_signature" };
  if (statement.tenantId !== tenantId) return { ok: false, reason: "wrong_tenant" };

  const seq = BigInt(statement.seq);
  const walk = await verifyChainThrough(tenantId, seq, client);
  if (!walk.ok) {
    return { ok: false, reason: "chain_broken", seq: statement.seq, firstBadSeq: walk.firstBadSeq.toString() };
  }
  if (!walk.head || walk.head.seq !== seq) {
    return { ok: false, reason: "truncated", seq: statement.seq, lastSeq: walk.head?.seq.toString() ?? null };
  }
  if (walk.head.hash !== statement.hash) {
    return { ok: false, reason: "hash_mismatch", seq: statement.seq };
  }
  return { ok: true, seq: statement.seq, hash: statement.hash, checked: walk.checked };
}
