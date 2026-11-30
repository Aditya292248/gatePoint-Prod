// GET /v1/audit-logs: the tenant's ops audit log (services/auditLog.ts), newest first.
//
//   ?limit=&cursor=&agentId=&eventType=&startDate=&endDate=&tenantId=
//   cursor   the previous page's nextCursor: opaque, signed, and only for this tenant and these
//            filters (lib/pageCursor.ts); a refused one is recorded (services/cursorRejections.ts).
//            Pages are keyset by (timestamp, id), so rows written between loads, including the
//            row each read writes about itself, never shift a later page. The AuditLog index
//            (tenantId, timestamp, id) serves the order and the cursor bound.
//   offset   deprecated, for one release: offset paging, which such rows do shift. Answers with
//            a Deprecation header; offset and cursor together are refused. `page.offset` is kept
//            for it too.
//   total    the size of the filtered feed, counted on the first page and with offset only; null
//            on a page read with a cursor (counting the whole feed on every page is the slow part).
//
// Each read is recorded as audit_log.read with the reader's user id (none for the root token),
// credential kind and current role in the tenant.
import express from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../lib/errors";
import { encodePageCursor } from "../lib/pageCursor";
import { prisma } from "../prisma";
import { logAuditEvent, extractAuditContext, AUDIT_EVENTS } from "../services/auditLog";
import { readPageCursor } from "../services/cursorRejections";
import { asyncHandler } from "../lib/asyncHandler";
import { authenticateRootAdmin } from "../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../middleware/requireTenantRole";

const auditLogsQuerySchema = z
  .object({
    tenantId: z.string().min(1).max(128).optional(),
    agentId: z.string().min(1).max(128).optional(),
    eventType: z.string().min(1).max(128).optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(50),
    cursor: z.string().max(1024).optional(),
    /** Deprecated: use cursor. */
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict("Unknown fields are not allowed")
  .refine((query) => !(query.cursor !== undefined && query.offset !== undefined), {
    message: "Pass cursor or offset, not both",
    path: ["offset"],
  });

const router = express.Router();

router.get(
  "/v1/audit-logs",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const query = auditLogsQuerySchema.parse(req.query);
    const tenant = tenantOf(req);
    const tenantScope = tenant.id;

    if (query.tenantId && query.tenantId !== tenantScope) {
      throw new HttpError(403, "forbidden", "Cannot read audit logs for a different tenant");
    }

    const filters: Prisma.AuditLogWhereInput[] = [{ tenantId: tenantScope }];
    if (query.agentId) filters.push({ agentId: query.agentId });
    if (query.eventType) filters.push({ eventType: query.eventType });
    if (query.startDate) filters.push({ timestamp: { gte: new Date(query.startDate) } });
    if (query.endDate) filters.push({ timestamp: { lte: new Date(query.endDate) } });
    // A cursor only pages the filters it was issued for.
    const cursorFilters = {
      agentId: query.agentId,
      eventType: query.eventType,
      startDate: query.startDate,
      endDate: query.endDate,
    };

    const pageWhere: Prisma.AuditLogWhereInput[] = [...filters];
    if (query.cursor !== undefined) {
      const position = await readPageCursor(req, tenant, "audit-log", cursorFilters, query.cursor);
      const at = new Date(position.at);
      // `timestamp <= at` repeats what the OR implies, so Postgres can bound the index scan with it.
      pageWhere.push({ timestamp: { lte: at } });
      pageWhere.push({ OR: [{ timestamp: { lt: at } }, { timestamp: at, id: { lt: position.id } }] });
    }
    if (query.offset !== undefined) res.setHeader("Deprecation", "true");

    const [total, rows] = await Promise.all([
      query.cursor === undefined ? prisma.auditLog.count({ where: { AND: filters } }) : null,
      prisma.auditLog.findMany({
        where: { AND: pageWhere },
        // id breaks ties: rows written in the same millisecond still have one fixed order.
        orderBy: [{ timestamp: "desc" }, { id: "desc" }],
        take: query.limit + 1,
        skip: query.offset,
        select: {
          id: true,
          timestamp: true,
          eventType: true,
          tenantId: true,
          agentId: true,
          userId: true,
          ipAddress: true,
          userAgent: true,
          success: true,
          errorCode: true,
          metadata: true,
        },
      }),
    ]);
    const logs = rows.slice(0, query.limit);
    const hasMore = rows.length > query.limit;
    const last = logs[logs.length - 1];

    // Awaited, so the record exists once the reader has the page; it is newer than every row read,
    // so it lands before the first page and never on a page a cursor points to.
    await logAuditEvent(
      AUDIT_EVENTS.AUDIT_LOG_READ,
      {
        tenantId: tenantScope,
        userId: tenant.actor.userId,
        success: true,
        metadata: {
          actorKind: tenant.actor.kind,
          role: tenant.role,
          queryFilters: {
            agentId: query.agentId,
            eventType: query.eventType,
            startDate: query.startDate,
            endDate: query.endDate,
          },
          resultCount: logs.length,
          limit: query.limit,
          paged: query.cursor !== undefined || query.offset !== undefined,
        },
      },
      extractAuditContext(req),
    );

    res.json({
      logs: logs.map((log) => ({
        id: log.id,
        timestamp: log.timestamp.toISOString(),
        eventType: log.eventType,
        tenantId: log.tenantId,
        agentId: log.agentId,
        userId: log.userId,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        success: log.success,
        errorCode: log.errorCode,
        metadata: log.metadata,
      })),
      nextCursor:
        hasMore && last
          ? encodePageCursor(
              "audit-log",
              { tenantId: tenantScope, filters: cursorFilters },
              { at: last.timestamp.toISOString(), id: last.id },
            )
          : null,
      total,
      page: {
        limit: query.limit,
        offset: query.offset ?? 0,
        hasMore,
      },
    });
  }),
);

export { router as auditRoutes };
