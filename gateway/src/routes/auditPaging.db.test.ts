// Stable paging of both audit feeds against a real Postgres (audit item #20):
//   GET /v1/audit-logs        the ops AuditLog, keyset by (timestamp, id).
//   GET /v1/dashboard/audit   the hash-chained DecisionLog, keyset by seq.
//
// Entries written between page 1 and page 2 neither repeat nor hide an entry; reading a feed does
// not change its later pages; the read of /v1/audit-logs is recorded with the reader's own user,
// credential kind and role (a VIEWER too), never a made-up "admin".
//
// Negative cases: a cursor issued to tenant A, given to tenant B, answers 400 invalid_cursor and
// nothing of A's; so do a cursor for the other feed, a truncated cursor and a cursor with offset.
import type { Express } from "express";
import type { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ROOT_TOKEN, cleanupTenants, seedTenant, useTestDatabase, type SeededTenant } from "../test/db";

const databaseUrl = useTestDatabase();

const { createApp } = await import("../app");
const { createLogger } = await import("../lib/logger");
const { appendDecisionNow } = await import("../audit/chain");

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
});
