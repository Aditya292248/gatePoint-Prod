// /v1/dashboard/logs: the Logs page, a table of every tool call with redacted previews of its input
// and output (logs/toolCallLogs.ts, logs/preview.ts). Read-only, VIEWER+ like Activity, and scoped
// by the caller's tenant: another tenant's call id answers 404, as an unknown one does.
//
// GET /v1/dashboard/logs?limit=&cursor=&sort=&order=&agent_id=&user_id=&connector_id=&status=&type=&from=&to=
//   sort, order   time (default) or duration; desc (default) or asc. Calls without a duration come last.
//   cursor        the previous page's nextCursor: opaque, signed, and only for this tenant, these
//                 filters and this order (lib/pageCursor.ts). Keyset paging, so new calls never shift a page.
//   status        one or more of logs/types.ts LOG_STATUSES, repeated or comma-separated.
//   type          one or more log types; only tool_call rows exist yet.
//   from, to      ISO times: calls made at or after `from` and before `to`.
// GET /v1/dashboard/logs/filters  the agents, people and connectors the filters can name.
// GET /v1/dashboard/logs/:logId   one row with its full redacted input and output, derived facts,
//                                 the rule in words, the approval, timing and decision log lines.
import express from "express";
import { z } from "zod";

import { asyncHandler } from "../../lib/asyncHandler";
import { HttpError } from "../../lib/errors";
import { encodePageCursor } from "../../lib/pageCursor";
import { agentIdValidator } from "../../lib/schemas";
import { LOGS_CONFIG } from "../../logs/config";
import { getToolCallLog, listToolCallLogs, logFilterOptions } from "../../logs/toolCallLogs";
import { LOG_STATUSES, type LogStatus, type LogType } from "../../logs/types";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { connectorRegistry } from "../../pipeline/connectors";
import { readPageCursor } from "../../services/cursorRejections";

const LOG_TYPES: readonly LogType[] = ["tool_call", "prompt", "tool_result", "local_tool"];

const idSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/, "Expected an id");

/** A list of known values, repeated or comma-separated. */
function listOf<T extends string>(known: readonly T[], name: string) {
  return z
    .union([z.string(), z.array(z.string())])
    .transform((value) => (Array.isArray(value) ? value : [value]).flatMap((item) => item.split(",")).filter(Boolean))
    .refine((items) => items.length <= known.length && items.every((item) => known.includes(item as T)), {
      message: `${name} must be one of: ${known.join(", ")}`,
    })
    .transform((items) => [...new Set(items)].sort() as T[]);
}

const listQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(LOGS_CONFIG.page.maxSize).default(LOGS_CONFIG.page.defaultSize),
    cursor: z.string().max(1024).optional(),
    sort: z.enum(["time", "duration"]).default("time"),
    order: z.enum(["desc", "asc"]).default("desc"),
    agent_id: agentIdValidator.optional(),
    user_id: idSchema.optional(),
    connector_id: z
      .string()
      .max(64)
      .refine((id) => connectorRegistry.connector(id) !== undefined, { message: "connector_id is not a connector" })
      .optional(),
    status: listOf<LogStatus>(LOG_STATUSES, "status").optional(),
    type: listOf<LogType>(LOG_TYPES, "type").optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict("Unknown fields are not allowed")
  .refine((query) => !(query.from && query.to && Date.parse(query.from) >= Date.parse(query.to)), {
    message: "from must be before to",
    path: ["from"],
  });

const router = express.Router();

router.get(
  "/v1/dashboard/logs",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const tenant = tenantOf(req);
    // A cursor only pages the filters and order it was issued for.
    const cursorFilters = {
      sort: query.sort,
      order: query.order,
      agent_id: query.agent_id,
      user_id: query.user_id,
      connector_id: query.connector_id,
      status: query.status,
      type: query.type,
      from: query.from ? new Date(query.from).toISOString() : undefined,
      to: query.to ? new Date(query.to).toISOString() : undefined,
    };
    const after = query.cursor ? await readPageCursor(req, tenant, "logs", cursorFilters, query.cursor) : null;

    // Only tool calls exist yet: asking for other types alone is an empty page.
    if (query.type && !query.type.includes("tool_call")) {
      res.json({ entries: [], nextCursor: null });
      return;
    }

    const page = await listToolCallLogs({
      tenantId: tenant.id,
      filters: {
        agentId: query.agent_id,
        userId: query.user_id,
        connectorId: query.connector_id,
        statuses: query.status,
        from: query.from ? new Date(query.from) : undefined,
        to: query.to ? new Date(query.to) : undefined,
      },
      sort: query.sort,
      order: query.order,
      limit: query.limit,
      after,
    });

    res.json({
      entries: page.entries,
      nextCursor: page.next
        ? encodePageCursor("logs", { tenantId: tenant.id, filters: cursorFilters }, page.next)
        : null,
    });
  }),
);

// Before /:logId, so "filters" is not read as an id.
router.get(
  "/v1/dashboard/logs/filters",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    res.json(await logFilterOptions(tenantOf(req).id));
  }),
);

router.get(
  "/v1/dashboard/logs/:logId",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const parsed = idSchema.safeParse(req.params.logId);
    const entry = parsed.success ? await getToolCallLog(tenantOf(req).id, parsed.data) : null;
    if (!entry) {
      throw new HttpError(404, "log_not_found", "No log entry with this id in this workspace.");
    }
    res.json({ entry });
  }),
);

export { router as dashboardLogRoutes };
