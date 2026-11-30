// /v1/dashboard/audit: the tenant's decision log (audit/chain.ts) for the Activity page, newest
// first, with a plain-language line per entry; /v1/dashboard/audit/verify recomputes the chain.
//
// GET /v1/dashboard/audit?limit=&cursor=&kind=&agent_id=&tool_call_id=&approval_id=
//   cursor       the previous page's nextCursor: opaque, signed, and only for this tenant and these
//                filters (lib/pageCursor.ts); a refused one is recorded (services/cursorRejections.ts).
//                Pages are keyset by seq, so entries appended between loads never shift a page.
//   before       deprecated, for one release: a bare seq, as nextCursor used to be (answers with a
//                Deprecation header), or a cursor, so a page loaded before an upgrade can still
//                page. cursor and before together are refused.
//   kind         one or more kinds, repeated or comma-separated.
//   agent_id     entries naming the agent, and every entry of its tool calls.
//   tool_call_id entries of one tool call.
//   approval_id  entries naming the approval, and every entry of the call it belongs to.
// Each entry carries its seq (a decimal string: it is a bigint), hash, prevHash and the stored
// payload, so the page can show exactly what was hashed.
//
// Signed checkpoints (audit/checkpoint.ts), all VIEWER+ and 503 without GW_CA_ED25519_PRIVATE_B64:
// GET  /v1/dashboard/audit/checkpoint         the chain head, signed, as a JSON file to keep elsewhere.
// POST /v1/dashboard/audit/checkpoint/verify  checks a kept checkpoint against the chain as it is now.
// GET  /v1/dashboard/audit/checkpoint/key     the public key, to check a checkpoint offline.
import express from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { DECISION_KINDS, GENESIS_KIND, verifyChain, type ChainVerification } from "../../audit/chain";
import { checkpointSchema, exportCheckpoint, verifyCheckpoint } from "../../audit/checkpoint";
import { callArgsSummary, describeEntry, type CallContext } from "../../audit/describe";
import { getConfig } from "../../config";
import { asyncHandler } from "../../lib/asyncHandler";
import { ed25519PublicKeyPem, type Ed25519SigningKey } from "../../lib/ed25519";
import { HttpError } from "../../lib/errors";
import { logger } from "../../lib/logger";
import { encodePageCursor } from "../../lib/pageCursor";
import { agentIdValidator } from "../../lib/schemas";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";
import { AUDIT_EVENTS, extractAuditContext, logAuditEventAsync } from "../../services/auditLog";
import { readPageCursor } from "../../services/cursorRejections";

const KNOWN_KINDS = new Set<string>([GENESIS_KIND, ...DECISION_KINDS]);

const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, "Expected an id");

const kindSchema = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (Array.isArray(value) ? value : [value]).flatMap((item) => item.split(",")).filter(Boolean))
  .refine((kinds) => kinds.length <= KNOWN_KINDS.size && kinds.every((kind) => KNOWN_KINDS.has(kind)), {
    message: `kind must be one of: ${[...KNOWN_KINDS].join(", ")}`,
  });

const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().max(1024).optional(),
    /** Deprecated: a bare seq, or a cursor. Use cursor. */
    before: z.string().max(1024).optional(),
    kind: kindSchema.optional(),
    agent_id: agentIdValidator.optional(),
    tool_call_id: idSchema.optional(),
    approval_id: idSchema.optional(),
  })
  .strict("Unknown fields are not allowed")
  .refine((query) => !(query.cursor !== undefined && query.before !== undefined), {
    message: "Pass cursor or before, not both",
    path: ["before"],
  });

type ListQuery = z.infer<typeof listQuerySchema>;

/** The deprecated before=<seq>. */
const BARE_SEQ = /^[1-9]\d{0,17}$/;

interface Row {
  seq: bigint;
  at: Date;
  kind: string;
  payload: Prisma.JsonValue;
  prevHash: string;
  hash: string;
}

type Payload = Record<string, unknown>;

const asPayload = (value: Prisma.JsonValue): Payload =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Payload) : {};

const idOf = (payload: Payload, key: string): string | null =>
  typeof payload[key] === "string" && payload[key] !== "" ? (payload[key] as string) : null;

const USER_KEYS = ["userId", "decidedByUserId", "changedByUserId", "ownerUserId", "revokedByUserId"] as const;

/** The agent a grid policy identifier (grid:<agentKey>:<actionId>) names, if it is not "*". */
function gridAgent(payload: Payload): string | null {
  const policy = idOf(payload, "policyIdentifier");
  const agentKey = policy?.startsWith("grid:") ? policy.split(":")[1] : null;
  return agentKey && agentKey !== "*" ? agentKey : null;
}

function filterSql(tenantId: string, query: ListQuery, beforeSeq: bigint | null): Prisma.Sql {
  const conditions: Prisma.Sql[] = [Prisma.sql`d."tenantId" = ${tenantId}`];
  if (beforeSeq !== null) conditions.push(Prisma.sql`d."seq" < ${beforeSeq}`);
  if (query.kind && query.kind.length > 0) conditions.push(Prisma.sql`d."kind" IN (${Prisma.join(query.kind)})`);
  if (query.tool_call_id) conditions.push(Prisma.sql`d."payload"->>'toolCallId' = ${query.tool_call_id}`);
  if (query.approval_id) {
    conditions.push(Prisma.sql`(
      d."payload"->>'approvalId' = ${query.approval_id}
      OR d."payload"->>'toolCallId' IN (
        SELECT a."toolCallId" FROM "Approval" a WHERE a."tenantId" = ${tenantId} AND a."id" = ${query.approval_id}
      )
    )`);
  }
  if (query.agent_id) {
    conditions.push(Prisma.sql`(
      d."payload"->>'agentId' = ${query.agent_id}
      OR d."payload"->>'toolCallId' IN (
        SELECT c."id" FROM "ToolCall" c WHERE c."tenantId" = ${tenantId} AND c."agentId" = ${query.agent_id}
      )
    )`);
  }
  return Prisma.join(conditions, " AND ");
}

/** Agent names, member names and call summaries for the lines of one page, all from this tenant. */
async function loadContext(tenantId: string, payloads: Payload[]) {
  const callIds = [...new Set(payloads.map((p) => idOf(p, "toolCallId")).filter((id): id is string => !!id))];
  const calls = callIds.length
    ? await prisma.toolCall.findMany({
        where: { tenantId, id: { in: callIds } },
        select: { id: true, agentId: true, userId: true, actionId: true, args: true },
      })
    : [];
  const callById = new Map<string, CallContext>(
    calls.map((call) => [
      call.id,
      {
        agentId: call.agentId,
        userId: call.userId,
        actionId: call.actionId,
        ...callArgsSummary(call.actionId, call.args),
      },
    ]),
  );

  const agentIds = new Set<string>(calls.map((call) => call.agentId));
  const userIds = new Set<string>(calls.flatMap((call) => (call.userId ? [call.userId] : [])));
  for (const payload of payloads) {
    for (const id of [idOf(payload, "agentId"), gridAgent(payload)]) if (id) agentIds.add(id);
    for (const key of USER_KEYS) {
      const id = idOf(payload, key);
      if (id) userIds.add(id);
    }
  }

  const [agents, members] = await Promise.all([
    agentIds.size
      ? prisma.agent.findMany({ where: { tenantId, id: { in: [...agentIds] } }, select: { id: true, name: true } })
      : [],
    // Only members of this tenant: a user id in the log never resolves to someone outside it.
    userIds.size
      ? prisma.tenantMembership.findMany({
          where: { tenantId, userId: { in: [...userIds] } },
          select: { user: { select: { id: true, displayName: true, email: true } } },
        })
      : [],
  ]);
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name || "Unnamed agent"]));
  const userNames = new Map(members.map(({ user }) => [user.id, user.displayName || user.email]));

  return {
    callById,
    agentName: (id: string | null | undefined) => (id ? (agentNames.get(id) ?? null) : null),
    userName: (id: string | null | undefined) => (id ? (userNames.get(id) ?? null) : null),
  };
}

// One verification per tenant at a time: concurrent requests share the run in progress.
const verifying = new Map<string, Promise<ChainVerification>>();

function verifyOnce(tenantId: string): Promise<ChainVerification> {
  let run = verifying.get(tenantId);
  if (!run) {
    run = verifyChain(tenantId).finally(() => verifying.delete(tenantId));
    verifying.set(tenantId, run);
  }
  return run;
}

const router = express.Router();

router.get(
  "/v1/dashboard/audit",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const tenant = tenantOf(req);
    const tenantId = tenant.id;
    // A cursor only pages the filters it was issued for (the kinds in any order).
    const cursorFilters = {
      kind: query.kind,
      agent_id: query.agent_id,
      tool_call_id: query.tool_call_id,
      approval_id: query.approval_id,
    };
    let beforeSeq: bigint | null = null;
    const cursor = query.cursor ?? query.before;
    if (query.before !== undefined && BARE_SEQ.test(query.before)) {
      beforeSeq = BigInt(query.before);
      res.setHeader("Deprecation", "true");
    } else if (cursor !== undefined) {
      beforeSeq = BigInt((await readPageCursor(req, tenant, "decision-log", cursorFilters, cursor)).seq);
    }

    const rows = await prisma.$queryRaw<Row[]>`
      SELECT d."seq", d."at", d."kind", d."payload", d."prevHash", d."hash"
      FROM "DecisionLog" d
      WHERE ${filterSql(tenantId, query, beforeSeq)}
      ORDER BY d."seq" DESC
      LIMIT ${query.limit + 1}
    `;
    const page = rows.slice(0, query.limit);
    const payloads = page.map((row) => asPayload(row.payload));
    const ctx = await loadContext(tenantId, payloads);

    const entries = page.map((row, index) => {
      const payload = payloads[index];
      const toolCallId = idOf(payload, "toolCallId");
      const call = toolCallId ? ctx.callById.get(toolCallId) : undefined;
      const agentId = idOf(payload, "agentId") ?? call?.agentId ?? null;
      const { line, tone } = describeEntry(row.kind, payload, { ...ctx, call });
      return {
        seq: row.seq.toString(),
        at: row.at.toISOString(),
        kind: row.kind,
        hash: row.hash,
        prevHash: row.prevHash,
        payload: row.payload,
        toolCallId,
        approvalId: idOf(payload, "approvalId"),
        actionId: idOf(payload, "actionId") ?? call?.actionId ?? null,
        agent: agentId ? { id: agentId, name: ctx.agentName(agentId) } : null,
        line,
        tone,
      };
    });

    res.json({
      entries,
      nextCursor:
        rows.length > query.limit
          ? encodePageCursor(
              "decision-log",
              { tenantId, filters: cursorFilters },
              { seq: page[page.length - 1].seq.toString() },
            )
          : null,
    });
  }),
);

router.get(
  "/v1/dashboard/audit/verify",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenantId = tenantOf(req).id;
    const result = await verifyOnce(tenantId);
    if (!result.ok) {
      logger.warn(
        { component: "decision-log", tenantId, firstBadSeq: result.firstBadSeq.toString(), checked: result.checked },
        "Decision log chain verification failed",
      );
    }
    res.json({
      ok: result.ok,
      checked: result.checked,
      ...(result.ok ? {} : { firstBadSeq: result.firstBadSeq.toString() }),
      verifiedAt: new Date().toISOString(),
    });
  }),
);

function signingKey(): Ed25519SigningKey {
  const key = getConfig().caSigningKey;
  if (!key) {
    throw new HttpError(
      503,
      "checkpoints_not_configured",
      "Signed checkpoints are not set up on this gateway: GW_CA_ED25519_PRIVATE_B64 is not set.",
    );
  }
  return key;
}

router.get(
  "/v1/dashboard/audit/checkpoint",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const key = signingKey();
    const tenant = tenantOf(req);
    const result = await exportCheckpoint(tenant.id, key);
    if (result.status === "empty") {
      throw new HttpError(404, "chain_empty", "Nothing has been recorded yet, so there is nothing to checkpoint.");
    }
    if (result.status === "broken") {
      throw new HttpError(
        409,
        "chain_broken",
        `The chain is broken at entry #${result.firstBadSeq}, so it cannot be checkpointed.`,
        { firstBadSeq: result.firstBadSeq.toString() },
      );
    }

    const { statement } = result.checkpoint;
    logAuditEventAsync(
      AUDIT_EVENTS.DECISION_LOG_CHECKPOINT_EXPORTED,
      {
        tenantId: tenant.id,
        userId: tenant.actor.kind === "root" ? undefined : tenant.actor.userId,
        success: true,
        metadata: { seq: statement.seq, keyId: statement.keyId },
      },
      extractAuditContext(req),
    );
    res.setHeader("Content-Disposition", `attachment; filename="gatepoint-checkpoint-${statement.seq}.json"`);
    res.json(result.checkpoint);
  }),
);

router.post(
  "/v1/dashboard/audit/checkpoint/verify",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const checkpoint = checkpointSchema.parse(req.body);
    const key = signingKey();
    const tenantId = tenantOf(req).id;
    const result = await verifyCheckpoint(checkpoint, tenantId, key);
    if (!result.ok && "seq" in result) {
      logger.warn(
        { component: "decision-log", tenantId, reason: result.reason, seq: result.seq },
        "Decision log no longer matches a signed checkpoint",
      );
    }
    res.json({ ...result, verifiedAt: new Date().toISOString() });
  }),
);

router.get(
  "/v1/dashboard/audit/checkpoint/key",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (_req, res) => {
    const key = signingKey();
    res.json({
      algorithm: "Ed25519",
      keyId: key.keyId,
      publicKey: Buffer.from(key.publicKey).toString("base64"),
      publicKeyPem: ed25519PublicKeyPem(key.publicKey),
    });
  }),
);

export { router as dashboardAuditRoutes };
