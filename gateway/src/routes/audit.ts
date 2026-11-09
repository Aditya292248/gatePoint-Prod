// GET /v1/audit-logs
import express from "express";
import { z } from "zod";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../services/auditLog";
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
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

// Audit logs query endpoint
router.get(
  "/v1/audit-logs",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const query = auditLogsQuerySchema.parse(req.query);
    const auditContext = extractAuditContext(req);
    const tenantScope = tenantOf(req).id;

    if (query.tenantId && query.tenantId !== tenantScope) {
      throw new HttpError(403, "forbidden", "Cannot read audit logs for a different tenant");
    }

    // Build where clause for filtering
    const where: any = { tenantId: tenantScope };

    if (query.agentId) {
      where.agentId = query.agentId;
    }

    if (query.eventType) {
      where.eventType = query.eventType;
    }

    if (query.startDate || query.endDate) {
      where.timestamp = {};
      if (query.startDate) {
        where.timestamp.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.timestamp.lte = new Date(query.endDate);
      }
    }

    // Get total count for pagination
    const total = await prisma.auditLog.count({ where });

    // Get paginated results
    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { timestamp: "desc" },
      take: query.limit,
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
    });

    // Log audit query access
    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_AUTH_SUCCESS,
      {
        tenantId: tenantScope,
        userId: "admin",
        success: true,
        metadata: {
          queryFilters: {
            tenantId: query.tenantId,
            agentId: query.agentId,
            eventType: query.eventType,
            startDate: query.startDate,
            endDate: query.endDate,
          },
          resultCount: logs.length,
          totalCount: total,
          limit: query.limit,
          offset: query.offset,
        },
      },
      auditContext,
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
      total,
      page: {
        limit: query.limit,
        offset: query.offset,
        hasMore: query.offset + query.limit < total,
      },
    });
  }),
);

export { router as auditRoutes };
