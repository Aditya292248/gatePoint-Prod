/**
 * The decision log: a tamper-evident, per-tenant hash chain of what the gateway decided and
 * what admins changed. It is separate from the ops AuditLog (services/auditLog.ts), which stays
 * unchained so pre-auth noise never contends for the chain lock.
 *
 * Each entry is
 *   hash = sha256_hex(prevHash || JCS({ seq, at, kind, payload, prevHash }))
 * where JCS is RFC 8785 canonical JSON, seq is a decimal string (it is a BigInt), at is an ISO
 * 8601 timestamp with milliseconds, and `||` is string concatenation. Entry 0 of every tenant
 * is a genesis entry whose prevHash is 64 zeros.
 *
 * What this does and does not protect against:
 * - A database trigger rejects UPDATE, DELETE and TRUNCATE, so ordinary application code and
 *   accidental writes cannot change history.
 * - verifyChain detects an edited, reordered or removed entry, as long as the entries after it
 *   were not rewritten as well.
 * - On its own the chain does NOT stop someone with the table owner's database role: they can
 *   disable the trigger, rewrite an entry and recompute every later hash (the hash is not
 *   keyed), or cut entries off the end.
 * - Signed checkpoints (checkpoint.ts) close that for the history they cover: a checkpoint is
 *   the gateway CA's Ed25519 signature over (tenant, seq, hash), exported from the dashboard
 *   and kept outside the database. A rewrite of any entry at or before its seq, or a truncation
 *   below it, no longer matches it, and whoever holds the table cannot forge a new one without
 *   the CA key (which is not in the database).
 * - Checkpoints do NOT cover what they were not taken of: history rewritten before the first
 *   checkpoint was kept is undetectable, and entries after the newest kept checkpoint (or a
 *   tail cut off beyond it) are covered only by a later one. They are only as good as how often
 *   they are taken and as the copy being kept somewhere the database's owner cannot reach.
 *   Whoever holds the CA key can sign a checkpoint for a rewritten chain.
 *
 * Payloads hold ids, derived facts (recipient domains, counts) and the args hash that binds
 * an approval to its call: never email bodies, arguments, addresses or tool results. The log
 * cannot be erased, so anything put in a payload is kept for good.
 */
import { createHash } from "crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { canonicalize } from "json-canonicalize";

import { logger as defaultLogger, type Logger } from "../lib/logger";
import { prisma as defaultPrisma } from "../prisma";

export const DECISION_KINDS = [
  "call.requested",
  "policy.decided",
  "approval.requested",
  "approval.decided",
  "call.executed",
  "call.outcome_unknown",
  "rule.changed",
  "connection.added",
  "connection.revoked",
] as const;

export type DecisionKind = (typeof DECISION_KINDS)[number];

/** The kind of every tenant's seq 0 entry. Not appendable. */
export const GENESIS_KIND = "chain.genesis";

export const GENESIS_PREV_HASH = "0".repeat(64);

export interface DecisionInput {
  tenantId: string;
  kind: DecisionKind;
  /** JSON-serializable facts. Stored as its canonical JSON round trip, so what is hashed is what is stored. */
  payload: Record<string, unknown>;
}

export interface AppendedDecision {
  id: string;
  seq: bigint;
  hash: string;
}

/** The hashed fields of an entry. */
export interface ChainEntry {
  seq: bigint;
  at: Date;
  kind: string;
  payload: unknown;
  prevHash: string;
}

/** sha256 (hex) of prevHash followed by the RFC 8785 JSON of the entry. */
export function hashEntry(entry: ChainEntry): string {
  const canonical = canonicalize({
    seq: entry.seq.toString(),
    at: entry.at.toISOString(),
    kind: entry.kind,
    payload: entry.payload,
    prevHash: entry.prevHash,
  });
  return createHash("sha256").update(entry.prevHash).update(canonical).digest("hex");
}

/** sha256 (hex) of the RFC 8785 JSON of a value: for putting a fingerprint of content in a payload. */
export function hashJson(value: unknown): string {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

/**
 * The payload as JSON parses it back: undefined fields dropped, dates as strings. Postgres
 * jsonb keeps exactly this, so the hash recomputed from the stored row matches.
 */
function normalizePayload(payload: unknown): Prisma.InputJsonObject {
  const normalized: unknown = JSON.parse(canonicalize(payload));
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    throw new TypeError("A decision payload must be a JSON object.");
  }
  return normalized as Prisma.InputJsonObject;
}

type ChainWriter = Pick<Prisma.TransactionClient, "$executeRaw" | "decisionLog">;

/**
 * Options for every interactive transaction that appends. Waiting for the tenant's chain
 * lock counts against `timeout`, so Prisma's defaults (maxWait 2s, timeout 5s) are too tight
 * for a busy tenant. Each waiting transaction holds a pooled connection, so size the pool
 * (DATABASE_URL `connection_limit`) for the expected concurrency per tenant.
 */
export const CHAIN_TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const;

/**
 * Takes the tenant's chain lock: a transaction-scoped advisory lock, released at commit or
 * rollback. appendDecision takes it; code that must decide something atomically with the
 * appends of its transaction (the approval cap) can take it first. A transaction that already
 * holds it gets it again at once, so appendDecision taking it again does not wait.
 */
export async function lockTenantChain(tx: Pick<Prisma.TransactionClient, "$executeRaw">, tenantId: string) {
  // hashtext() is int4; collisions between tenants only make them share a lock.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${tenantId}))`;
}

async function insertEntry(
  tx: ChainWriter,
  tenantId: string,
  entry: Omit<ChainEntry, "payload"> & { payload: Prisma.InputJsonObject },
): Promise<AppendedDecision> {
  const hash = hashEntry(entry);
  const row = await tx.decisionLog.create({
    data: { tenantId, ...entry, hash },
    select: { id: true, seq: true, hash: true },
  });
  return row;
}

/**
 * Appends one entry to the tenant's chain, inside the caller's transaction, so the entry
 * commits (or rolls back) with the decision it records. A per-tenant transaction-scoped
 * advisory lock serializes appends, so seq stays gapless and every prevHash is the hash of
 * the entry before it. The first append for a tenant writes the genesis entry too.
 *
 * Keep the surrounding transaction short (other appends for the tenant wait on the lock), and
 * open it with CHAIN_TX_OPTIONS. The transaction must use READ COMMITTED (Prisma's and
 * Postgres's default): under REPEATABLE READ or SERIALIZABLE the snapshot predates the lock,
 * the chain head read here is stale, and the insert fails on the (tenantId, seq) index.
 *
 * Use this when the entry must commit with the decision, and the decision must not happen
 * without it (nothing has run yet). For a fact that already happened outside the database,
 * use appendDecisionBestEffort.
 */
export async function appendDecision(tx: ChainWriter, input: DecisionInput): Promise<AppendedDecision> {
  if (!(DECISION_KINDS as readonly string[]).includes(input.kind)) {
    throw new TypeError(`Unknown decision kind: ${String(input.kind)}`);
  }
  const payload = normalizePayload(input.payload);

  await lockTenantChain(tx, input.tenantId);

  let last = await tx.decisionLog.findFirst({
    where: { tenantId: input.tenantId },
    orderBy: { seq: "desc" },
    select: { seq: true, hash: true },
  });
  if (!last) {
    last = await insertEntry(tx, input.tenantId, {
      seq: 0n,
      at: new Date(),
      kind: GENESIS_KIND,
      payload: { tenantId: input.tenantId },
      prevHash: GENESIS_PREV_HASH,
    });
  }

  return insertEntry(tx, input.tenantId, {
    seq: last.seq + 1n,
    at: new Date(),
    kind: input.kind,
    payload,
    prevHash: last.hash,
  });
}

/** appendDecision in a transaction of its own, for writes that are not already in one. */
export function appendDecisionNow(
  input: DecisionInput,
  client: Pick<PrismaClient, "$transaction"> = defaultPrisma,
): Promise<AppendedDecision> {
  return client.$transaction((tx) => appendDecision(tx, input), CHAIN_TX_OPTIONS);
}

const BEST_EFFORT_ATTEMPTS = 3;

/**
 * Records something that already happened (an email was sent, a token was revoked), where
 * failing the request would not undo it and would only hide the outcome from the caller.
 * Retries, then logs an error and returns null instead of throwing: the entry is missing
 * from the chain, which the error log (and later, reconciliation) has to account for.
 */
export async function appendDecisionBestEffort(
  input: DecisionInput,
  options: { client?: Pick<PrismaClient, "$transaction">; log?: Logger } = {},
): Promise<AppendedDecision | null> {
  const log = options.log ?? defaultLogger;
  for (let attempt = 1; ; attempt++) {
    try {
      return await appendDecisionNow(input, options.client ?? defaultPrisma);
    } catch (error) {
      if (attempt >= BEST_EFFORT_ATTEMPTS) {
        log.error(
          {
            component: "decision-log",
            tenantId: input.tenantId,
            kind: input.kind,
            attempts: attempt,
            err: error instanceof Error ? error.message : String(error),
          },
          "Could not append to the decision log; the action already happened and is not in the chain",
        );
        return null;
      }
    }
  }
}

export type ChainVerification =
  | { ok: true; checked: number }
  | {
      ok: false;
      checked: number;
      /** The first seq that is missing, out of order, unlinked or whose hash does not match. */
      firstBadSeq: bigint;
    };

const VERIFY_BATCH = 500;

/** The verification of a chain prefix, with the hash it recomputed for its last entry. */
export type ChainPrefixVerification = ChainVerification & {
  /** The last verified entry: the one at throughSeq when ok, or null for an empty chain. */
  head: { seq: bigint; hash: string } | null;
};

async function walkChain(
  tenantId: string,
  throughSeq: bigint | null,
  client: PrismaClient,
): Promise<ChainPrefixVerification> {
  let expectedSeq = 0n;
  let prevHash = GENESIS_PREV_HASH;
  let checked = 0;
  let head: ChainPrefixVerification["head"] = null;

  for (;;) {
    const rows = await client.decisionLog.findMany({
      where: { tenantId, seq: throughSeq === null ? { gte: expectedSeq } : { gte: expectedSeq, lte: throughSeq } },
      orderBy: { seq: "asc" },
      take: VERIFY_BATCH,
      select: { seq: true, at: true, kind: true, payload: true, prevHash: true, hash: true },
    });

    for (const row of rows) {
      const hash = hashEntry(row);
      const intact =
        row.seq === expectedSeq &&
        row.prevHash === prevHash &&
        (row.seq === 0n) === (row.kind === GENESIS_KIND) &&
        hash === row.hash;
      if (!intact) {
        return { ok: false, checked, firstBadSeq: expectedSeq, head };
      }
      prevHash = hash;
      head = { seq: row.seq, hash };
      expectedSeq += 1n;
      checked += 1;
    }

    if (rows.length < VERIFY_BATCH) {
      return { ok: true, checked, head };
    }
  }
}

/**
 * Recomputes the tenant's chain from genesis. `checked` counts the entries that verified
 * before the first bad one. An empty chain is ok. Entries removed from the end, and a chain
 * rewritten from some entry onwards with recomputed hashes, still verify: only a signed
 * checkpoint kept outside the database catches those (audit/checkpoint.ts).
 */
export async function verifyChain(tenantId: string, client: PrismaClient = defaultPrisma): Promise<ChainVerification> {
  const result = await walkChain(tenantId, null, client);
  return result.ok
    ? { ok: true, checked: result.checked }
    : { ok: false, checked: result.checked, firstBadSeq: result.firstBadSeq };
}

/**
 * Recomputes the tenant's chain from genesis through `throughSeq`, ignoring later entries.
 * When ok, `head` is the entry the walk ended on: compare its seq with throughSeq (a shorter
 * chain ends early) and its recomputed hash with the one a checkpoint signed.
 */
export function verifyChainThrough(
  tenantId: string,
  throughSeq: bigint,
  client: PrismaClient = defaultPrisma,
): Promise<ChainPrefixVerification> {
  return walkChain(tenantId, throughSeq, client);
}
