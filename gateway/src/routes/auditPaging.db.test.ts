// Stable paging of both audit feeds against a real Postgres (audit item #20):
//   GET /v1/audit-logs        the ops AuditLog, keyset by (timestamp, id).
//   GET /v1/dashboard/audit   the hash-chained DecisionLog, keyset by seq.
//
// Entries written between page 1 and page 2 neither repeat nor hide an entry; reading a feed does
// not change its later pages; the read of /v1/audit-logs is recorded with the reader's own user,
// credential kind and role (a VIEWER too), never a made-up "admin".
//
// Negative cases: a cursor issued to tenant A, given to tenant B, answers 400 invalid_cursor and
// nothing of A's; so do a cursor for the other feed or for other filters, a truncated cursor, a
// cursor with offset, and a signed cursor holding a hostile id (NUL, non-cuid, overlong): a 400,
// never a 500 from Postgres. A refused cursor is recorded once per reader, feed and window.
// The keyset query is bounded by the (tenantId, timestamp, id) index (EXPLAIN).
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { appendDecisionNow } = await import("../audit/chain");
const { encodePageCursor } = await import("../lib/pageCursor");

interface LogRow {
  id: string;
  timestamp: string;
  eventType: string;
  userId: string | null;
  metadata: Record<string, unknown> | null;
}

interface Entry {
  seq: string;
}

describe.skipIf(!databaseUrl)("audit feed paging (real database)", () => {
  let prisma: PrismaClient;
  let a: SeededTenant;
  let b: SeededTenant;
  const app: Express = createApp({ logger: createLogger({ level: "silent" }) });

  const as = (token: string) => ({ "X-Root-Admin-Token": token });
  const logs = (token: string, query: Record<string, string> = {}) =>
    request(app).get("/v1/audit-logs").query(query).set(as(token));
  const decisions = (token: string, query: Record<string, string> = {}) =>
    request(app).get("/v1/dashboard/audit").query(query).set(as(token));

  /** Ops rows of tenant A as they are now, in feed order. */
  async function storedLogIds(tenantId: string): Promise<string[]> {
    const rows = await prisma.auditLog.findMany({
      where: { tenantId },
      orderBy: [{ timestamp: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Inserts `count` ops rows for the tenant. With `at`, they share that timestamp (a tie). */
  async function addLogs(tenantId: string, count: number, at?: Date) {
    for (let i = 0; i < count; i++) {
      await prisma.auditLog.create({
        data: {
          tenantId,
          eventType: "connection.connected",
          success: true,
          timestamp: at ?? new Date(),
          metadata: { index: i },
        },
      });
    }
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    a = await seedTenant(prisma, "paging-a");
    b = await seedTenant(prisma, "paging-b");

    // Twelve ops rows for A, five of them sharing one millisecond, so the order needs the id too.
    const tie = new Date(Date.now() - 60_000);
    await addLogs(a.tenantId, 4, new Date(Date.now() - 120_000));
    await addLogs(a.tenantId, 5, tie);
    await addLogs(a.tenantId, 3, new Date(Date.now() - 30_000));
    await addLogs(b.tenantId, 2);

    for (let i = 0; i < 6; i++) {
      await appendDecisionNow({ tenantId: a.tenantId, kind: "rule.changed", payload: { change: "created", index: i } });
    }
    await appendDecisionNow({ tenantId: b.tenantId, kind: "rule.changed", payload: { change: "created", index: 0 } });
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await cleanupTenants(prisma, [a?.tenantId, b?.tenantId].filter(Boolean));
      // DecisionLog rows stay: the chain's trigger rejects DELETE (as in chain.db.test.ts).
      await prisma.$disconnect();
    }
  });

  describe("GET /v1/audit-logs", () => {
    it("pages with nextCursor without repeating or skipping an entry when entries arrive between pages", async () => {
      const before = await storedLogIds(a.tenantId);

      const first = await logs(a.tokens.viewer, { limit: "4" });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(typeof first.body.nextCursor).toBe("string");
      const seen: string[] = first.body.logs.map((row: LogRow) => row.id);

      // New entries: with offset paging each would push an old row back onto page 2.
      await addLogs(a.tenantId, 3);

      let cursor: string | null = first.body.nextCursor;
      while (cursor) {
        const page = await logs(a.tokens.viewer, { limit: "4", cursor });
        expect(page.status, JSON.stringify(page.body)).toBe(200);
        seen.push(...page.body.logs.map((row: LogRow) => row.id));
        cursor = page.body.nextCursor;
      }

      expect(new Set(seen).size).toBe(seen.length);
      // Every row stored before page 1, in feed order: no gap.
      expect(seen.filter((id) => before.includes(id))).toEqual(before);
    });

    it("returns the same later pages however often the feed is read in between", async () => {
      const first = await logs(a.tokens.viewer, { limit: "3" });
      const cursor = first.body.nextCursor as string;
      const page2 = await logs(a.tokens.viewer, { limit: "3", cursor });
      expect(page2.status).toBe(200);

      // Each read records itself in this same table.
      for (let i = 0; i < 4; i++) expect((await logs(a.tokens.admin, { limit: "3" })).status).toBe(200);

      const again = await logs(a.tokens.viewer, { limit: "3", cursor });
      expect(again.body.logs.map((row: LogRow) => row.id)).toEqual(page2.body.logs.map((row: LogRow) => row.id));
      expect(again.body.nextCursor).toBe(page2.body.nextCursor);
    });

    it("records the reader's own user, credential and current role, a VIEWER included", async () => {
      const readers = [
        { token: a.tokens.viewer, headers: {}, userId: a.userIds.viewer, actorKind: "session", role: "VIEWER" },
        { token: a.tokens.reviewer, headers: {}, userId: a.userIds.reviewer, actorKind: "session", role: "REVIEWER" },
        { token: a.tokens.pat, headers: {}, userId: a.userIds.admin, actorKind: "pat", role: "ADMIN" },
        {
          token: ROOT_TOKEN,
          headers: { "X-Gatepoint-Tenant": a.tenantId },
          userId: null,
          actorKind: "root",
          role: "ADMIN",
        },
      ];

      const readsOf = () => prisma.auditLog.findMany({ where: { tenantId: a.tenantId, eventType: "audit_log.read" } });
      for (const reader of readers) {
        const earlier = new Set((await readsOf()).map((row) => row.id));
        const response = await logs(reader.token, { limit: "2" }).set(reader.headers);
        expect(response.status, JSON.stringify(response.body)).toBe(200);

        // Recorded before the response is sent, so it is there now.
        const recorded = (await readsOf()).filter((row) => !earlier.has(row.id));
        expect(recorded, reader.actorKind).toHaveLength(1);
        expect(recorded[0].userId).toBe(reader.userId);
        expect(recorded[0].metadata).toMatchObject({ actorKind: reader.actorKind, role: reader.role });
      }

      // The old read event, attributed to a made-up "admin", is gone.
      expect(await prisma.auditLog.count({ where: { tenantId: a.tenantId, userId: "admin" } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { tenantId: a.tenantId, eventType: "tenant.auth.success" } })).toBe(
        0,
      );
    });

    it("keeps the deprecated offset working for one release, and refuses it with a cursor", async () => {
      // Filtered to rows nothing else writes, so the reads in between do not shift the offset.
      const eventType = "connection.connected";
      const ids = (await logs(a.tokens.viewer, { limit: "6", eventType })).body.logs.map((row: LogRow) => row.id);
      const response = await logs(a.tokens.viewer, { limit: "2", offset: "2", eventType });
      expect(response.status).toBe(200);
      expect(response.headers.deprecation).toBe("true");
      expect(response.body.logs.map((row: LogRow) => row.id)).toEqual(ids.slice(2, 4));
      expect(typeof response.body.nextCursor).toBe("string");

      const cursor = (await logs(a.tokens.viewer, { limit: "2" })).body.nextCursor;
      const both = await logs(a.tokens.viewer, { limit: "2", offset: "2", cursor });
      expect(both.status).toBe(400);
    });

    it("rejects tenant A's cursor for tenant B, and leaks nothing of A", async () => {
      const first = await logs(a.tokens.viewer, { limit: "2" });
      const cursor = first.body.nextCursor as string;
      const aIds: string[] = first.body.logs.map((row: LogRow) => row.id);

      const response = await logs(b.tokens.admin, { limit: "2", cursor });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_cursor");
      const body = JSON.stringify(response.body);
      for (const marker of [a.tenantId, ...aIds]) expect(body).not.toContain(marker);
      expect(response.body.logs).toBeUndefined();
    });

    it("records the current role of a member whose role changed after sign-in", async () => {
      const membership = { tenantId_userId: { tenantId: a.tenantId, userId: a.userIds.reviewer } };
      await prisma.tenantMembership.update({ where: membership, data: { role: "VIEWER" } });
      try {
        const earlier = await prisma.auditLog.count({ where: { tenantId: a.tenantId, eventType: "audit_log.read" } });
        expect((await logs(a.tokens.reviewer, { limit: "1" })).status).toBe(200);
        expect(await prisma.auditLog.count({ where: { tenantId: a.tenantId, eventType: "audit_log.read" } })).toBe(
          earlier + 1,
        );
        const [latest] = await prisma.auditLog.findMany({
          where: { tenantId: a.tenantId, eventType: "audit_log.read", userId: a.userIds.reviewer },
          orderBy: [{ timestamp: "desc" }, { id: "desc" }],
          take: 1,
        });
        expect(latest.metadata).toMatchObject({ actorKind: "session", role: "VIEWER" });
      } finally {
        await prisma.tenantMembership.update({ where: membership, data: { role: "REVIEWER" } });
      }
    });

    it("rejects a cursor reused under other filters", async () => {
      const eventType = "connection.connected";
      const first = await logs(a.tokens.viewer, { limit: "2", eventType });
      const cursor = first.body.nextCursor as string;
      expect((await logs(a.tokens.viewer, { limit: "2", eventType, cursor })).status).toBe(200);
      for (const query of [{}, { eventType: "audit_log.read" }, { eventType, agentId: "someone" }]) {
        const response = await logs(a.tokens.viewer, { limit: "2", ...query, cursor });
        expect(response.status, JSON.stringify(query)).toBe(400);
        expect(response.body.error.code).toBe("invalid_cursor");
      }
    });

    it("answers 400, not 500, for a signed cursor holding a hostile id", async () => {
      const at = new Date().toISOString();
      for (const id of ["\u0000", "c\u0000x", "é", "a".repeat(129), "' OR 1=1 --"]) {
        const cursor = encodePageCursor("audit-log", { tenantId: a.tenantId, filters: {} }, { at, id });
        const response = await logs(a.tokens.viewer, { cursor });
        expect(response.status, JSON.stringify(id)).toBe(400);
        expect(response.body.error.code).toBe("invalid_cursor");
      }
    });

    it("skips the total on later pages and keeps it on the first", async () => {
      const first = await logs(a.tokens.viewer, { limit: "2" });
      expect(typeof first.body.total).toBe("number");
      const next = await logs(a.tokens.viewer, { limit: "2", cursor: first.body.nextCursor });
      expect(next.status).toBe(200);
      expect(next.body.total).toBeNull();
    });

    it("bounds the keyset query by the (tenantId, timestamp, id) index", async () => {
      const [row] = await prisma.auditLog.findMany({
        where: { tenantId: a.tenantId },
        orderBy: [{ timestamp: "desc" }, { id: "desc" }],
        skip: 3,
        take: 1,
      });
      // The shape routes/audit.ts asks Prisma for, with the planner kept off a sequential scan
      // (the table is small here, so it would pick one otherwise) and off an explicit sort: with
      // so few rows, sorting a tenantId-only index scan can look as cheap as the ordered index.
      const plan = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        await tx.$executeRawUnsafe("SET LOCAL enable_sort = off");
        return tx.$queryRaw<Array<{ "QUERY PLAN": unknown }>>`
          EXPLAIN (FORMAT JSON)
          SELECT "id" FROM "AuditLog"
          WHERE "tenantId" = ${a.tenantId}
            AND "timestamp" <= ${row.timestamp}
            AND ("timestamp" < ${row.timestamp} OR ("timestamp" = ${row.timestamp} AND "id" < ${row.id}))
          ORDER BY "timestamp" DESC, "id" DESC
          LIMIT 51`;
      });
      const nodes: Array<Record<string, unknown>> = [];
      const walk = (node: Record<string, unknown>) => {
        nodes.push(node);
        for (const child of (node.Plans as Array<Record<string, unknown>> | undefined) ?? []) walk(child);
      };
      walk((plan[0]["QUERY PLAN"] as Array<{ Plan: Record<string, unknown> }>)[0].Plan);
      const scan = nodes.find((node) => node["Index Name"] === "AuditLog_tenantId_timestamp_id_idx");
      expect(scan, JSON.stringify(plan)).toBeDefined();
      expect(String(scan?.["Index Cond"])).toMatch(/"timestamp" <=/);
    });

    it("rejects a decision-log cursor, a truncated cursor and garbage with 400", async () => {
      const decisionCursor = (await decisions(a.tokens.viewer, { limit: "1" })).body.nextCursor as string;
      const own = (await logs(a.tokens.viewer, { limit: "1" })).body.nextCursor as string;
      const tampered = own.slice(0, -4);
      for (const cursor of [decisionCursor, tampered, "abc", "", "x".repeat(600)]) {
        const response = await logs(a.tokens.viewer, { cursor });
        expect(response.status, cursor).toBe(400);
      }
    });
  });

  describe("GET /v1/dashboard/audit", () => {
    async function headSeq(tenantId: string) {
      const head = await prisma.decisionLog.findFirst({ where: { tenantId }, orderBy: { seq: "desc" } });
      return head?.seq ?? null;
    }

    it("pages with an opaque cursor without repeating or skipping an entry when entries arrive between pages", async () => {
      const before = (
        await prisma.decisionLog.findMany({ where: { tenantId: a.tenantId }, orderBy: { seq: "desc" } })
      ).map((row) => row.seq.toString());

      const first = await decisions(a.tokens.viewer, { limit: "3" });
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const seen: string[] = first.body.entries.map((entry: Entry) => entry.seq);
      // Opaque: not a bare seq the client could do arithmetic on.
      expect(first.body.nextCursor).not.toMatch(/^\d+$/);

      for (let i = 0; i < 3; i++) {
        await appendDecisionNow({
          tenantId: a.tenantId,
          kind: "rule.changed",
          payload: { change: "created", late: i },
        });
      }

      let cursor: string | null = first.body.nextCursor;
      while (cursor) {
        const page = await decisions(a.tokens.viewer, { limit: "3", cursor });
        expect(page.status, JSON.stringify(page.body)).toBe(200);
        seen.push(...page.body.entries.map((entry: Entry) => entry.seq));
        cursor = page.body.nextCursor;
      }

      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual(before);
    });

    it("pages with kind and agent_id filters, entries arriving between pages", async () => {
      const agentId = randomUUID();
      const kinds = ["connection.added", "rule.changed"];
      const add = (kind: string, payload: Record<string, unknown>) =>
        appendDecisionNow({ tenantId: a.tenantId, kind: kind as "rule.changed", payload });
      for (let i = 0; i < 4; i++) await add("rule.changed", { change: "created", agentId, index: i });
      await add("connection.added", { agentId, connectionId: "conn-1" });
      await add("rule.changed", { change: "created", agentId: randomUUID() });
      await add("connection.added", { agentId, connectionId: "conn-2" });

      const query = { kind: kinds.join(","), agent_id: agentId, limit: "2" };
      const before = (
        await prisma.decisionLog.findMany({
          where: { tenantId: a.tenantId, kind: { in: kinds }, payload: { path: ["agentId"], equals: agentId } },
          orderBy: { seq: "desc" },
        })
      ).map((row) => row.seq.toString());
      expect(before).toHaveLength(6);

      const first = await decisions(a.tokens.viewer, query);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      const seen: string[] = first.body.entries.map((entry: Entry) => entry.seq);
      await add("rule.changed", { change: "created", agentId, late: true });

      // The same kinds in another order are the same filters.
      let cursor: string | null = first.body.nextCursor;
      let reversed = true;
      while (cursor) {
        const kind = reversed ? [...kinds].reverse().join(",") : kinds.join(",");
        reversed = !reversed;
        const page = await decisions(a.tokens.viewer, { ...query, kind, cursor });
        expect(page.status, JSON.stringify(page.body)).toBe(200);
        seen.push(...page.body.entries.map((entry: Entry) => entry.seq));
        cursor = page.body.nextCursor;
      }
      expect(seen).toEqual(before);

      // That cursor under other filters is refused.
      for (const other of [
        { kind: "rule.changed", agent_id: agentId },
        { kind: kinds.join(",") },
        { kind: kinds.join(","), agent_id: randomUUID() },
      ]) {
        const response = await decisions(a.tokens.viewer, { ...other, cursor: first.body.nextCursor });
        expect(response.status, JSON.stringify(other)).toBe(400);
        expect(response.body.error.code).toBe("invalid_cursor");
      }
    });

    it("writes nothing when read, so later pages stay the same", async () => {
      const head = await headSeq(a.tenantId);
      const cursor = (await decisions(a.tokens.viewer, { limit: "2" })).body.nextCursor as string;
      const page2 = await decisions(a.tokens.viewer, { limit: "2", cursor });
      for (let i = 0; i < 3; i++) await decisions(a.tokens.admin, { limit: "2" });
      expect(await headSeq(a.tenantId)).toBe(head);
      const again = await decisions(a.tokens.viewer, { limit: "2", cursor });
      expect(again.body.entries.map((entry: Entry) => entry.seq)).toEqual(
        page2.body.entries.map((entry: Entry) => entry.seq),
      );
    });

    it("keeps the deprecated before working for one release, and refuses it with a cursor", async () => {
      const response = await decisions(a.tokens.viewer, { limit: "2", before: "3" });
      expect(response.status).toBe(200);
      expect(response.headers.deprecation).toBe("true");
      expect(response.body.entries.map((entry: Entry) => entry.seq)).toEqual(["2", "1"]);

      const cursor = (await decisions(a.tokens.viewer, { limit: "2" })).body.nextCursor;
      expect((await decisions(a.tokens.viewer, { before: "3", cursor })).status).toBe(400);

      // A page loaded before the upgrade sends the new nextCursor back as before: it still pages.
      const old = await decisions(a.tokens.viewer, { limit: "2", before: cursor });
      expect(old.status).toBe(200);
      expect(old.body.entries).toEqual((await decisions(a.tokens.viewer, { limit: "2", cursor })).body.entries);
    });

    it("rejects tenant A's cursor for tenant B, and leaks nothing of A", async () => {
      const first = await decisions(a.tokens.viewer, { limit: "2" });
      const cursor = first.body.nextCursor as string;

      const response = await decisions(b.tokens.viewer, { limit: "2", cursor });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("invalid_cursor");
      expect(response.body.entries).toBeUndefined();
      const body = JSON.stringify(response.body);
      for (const entry of first.body.entries as Array<Entry & { hash: string }>) expect(body).not.toContain(entry.hash);
      expect(body).not.toContain(a.tenantId);

      // Nor through the deprecated before.
      expect((await decisions(b.tokens.viewer, { limit: "2", before: cursor })).body.error.code).toBe("invalid_cursor");

      // An ops-log cursor is not a decision-log cursor either.
      const opsCursor = (await logs(a.tokens.viewer, { limit: "1" })).body.nextCursor as string;
      expect((await decisions(a.tokens.viewer, { cursor: opsCursor })).status).toBe(400);
    });
  });

  describe("refused cursors", () => {
    it("are recorded in the reader's own log once per reader, feed and window, without the cursor", async () => {
      const opsCursor = (await logs(a.tokens.viewer, { limit: "1" })).body.nextCursor as string;
      const decisionCursor = (await decisions(a.tokens.viewer, { limit: "1" })).body.nextCursor as string;

      for (let i = 0; i < 3; i++) {
        expect((await logs(b.tokens.reviewer, { cursor: opsCursor })).status).toBe(400);
        expect((await decisions(b.tokens.reviewer, { cursor: decisionCursor })).status).toBe(400);
      }

      const rows = await prisma.auditLog.findMany({
        where: { eventType: "audit_log.cursor_rejected", userId: b.userIds.reviewer },
        orderBy: { timestamp: "asc" },
      });
      expect(
        rows.map((row) => [row.tenantId, row.success, row.errorCode, (row.metadata as { feed: string }).feed]),
      ).toEqual([
        [b.tenantId, false, "invalid_cursor", "audit-log"],
        [b.tenantId, false, "invalid_cursor", "decision-log"],
      ]);
      expect(rows[0].metadata).toMatchObject({ actorKind: "session", role: "REVIEWER" });
      const stored = JSON.stringify(rows);
      expect(stored).not.toContain(opsCursor);
      expect(stored).not.toContain(a.tenantId);
    });
  });
});
