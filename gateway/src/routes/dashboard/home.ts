// GET /v1/dashboard/home: the two things the web app's Home needs that no other dashboard route
// answers: how the gateway decided the last 24 hours of requests, and what each agent did. The rest
// of Home reads the approvals, decision log and onboarding routes.
//
// last24h counts the "policy.decided" entries of the decision log, one per request: allow is Allow,
// require_approval is Ask, deny is Block (a call its rule set to Ask but the approval cap denied is
// a Block). agents lists up to AGENT_LIMIT agents, most recently active first, with the time of
// their latest tool call and how many they made in the last 24 hours.
import express from "express";
import { Prisma } from "@prisma/client";

import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { prisma } from "../../prisma";

const WINDOW_MS = 24 * 60 * 60 * 1000;
const AGENT_LIMIT = 5;

const router = express.Router();

router.get(
  "/v1/dashboard/home",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenantId = tenantOf(req).id;
    const since = new Date(Date.now() - WINDOW_MS);

    const [decisions, agents, recentCounts] = await Promise.all([
      prisma.$queryRaw<Array<{ effect: string | null; n: bigint }>>(Prisma.sql`
        SELECT d."payload"->>'effect' AS effect, COUNT(*) AS n
        FROM "DecisionLog" d
        WHERE d."tenantId" = ${tenantId} AND d."kind" = 'policy.decided' AND d."at" >= ${since}
        GROUP BY 1
      `),
      prisma.agent.findMany({
        where: { tenantId },
        select: {
          id: true,
          name: true,
          toolCalls: { select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: 1 },
        },
      }),
      prisma.toolCall.groupBy({
        by: ["agentId"],
        where: { tenantId, createdAt: { gte: since } },
        _count: { _all: true },
      }),
    ]);

    const count = (effect: string) => Number(decisions.find((row) => row.effect === effect)?.n ?? 0);
    const requestsByAgent = new Map(recentCounts.map((row) => [row.agentId, row._count._all]));

    const rows = agents.map((agent) => ({
      id: agent.id,
      name: agent.name || "Unnamed agent",
      last_active_at: agent.toolCalls[0]?.createdAt ?? null,
      requests_24h: requestsByAgent.get(agent.id) ?? 0,
    }));
    // Most recently active first; agents that never made a call come last, by name.
    rows.sort((a, b) => {
      if (a.last_active_at && b.last_active_at) return b.last_active_at.getTime() - a.last_active_at.getTime();
      if (a.last_active_at || b.last_active_at) return a.last_active_at ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    res.json({
      last24h: { allowed: count("allow"), asked: count("require_approval"), blocked: count("deny") },
      agent_count: rows.length,
      agents: rows.slice(0, AGENT_LIMIT).map((row) => ({
        ...row,
        last_active_at: row.last_active_at?.toISOString() ?? null,
      })),
    });
  }),
);

export { router as dashboardHomeRoutes };
