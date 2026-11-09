// GET /v1/dashboard/summary (activity metrics and an OpenAI-written summary)
import express from "express";
import { Prisma, ToolCallStatus } from "@prisma/client";
import { z } from "zod";
import { zodTextFormat } from "openai/helpers/zod";

import { prisma } from "../../prisma";
import { openai } from "../../services/openai";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

function pluralize(word: string, count: number): string {
  return count === 1 ? word : `${word}s`;
}

type DashboardSummaryCall = {
  id: string;
  tenant_id: string;
  agent_id: string;
  agent_name: string;
  tool_id: string;
  intent: string | null;
  status: ToolCallStatus;
  created_at: string;
  args_preview: string | null;
  result_preview: string | null;
  error_code: string | null;
  error_message: string | null;
  policy_identifier: string | null;
  policy_name: string | null;
  policy_version: number | null;
  policy_description: string | null;
};

type DashboardSummaryAgentMetrics = {
  agent_id: string;
  agent_name: string;
  total: number;
  tools: string[];
};

type DashboardSummaryAgentActivityMetrics = DashboardSummaryAgentMetrics & {
  succeeded: number;
  failed: number;
  pending: number;
};

type DashboardSummaryPayload = {
  unreadCalls: DashboardSummaryCall[];
  pendingCalls: DashboardSummaryCall[];
  unreadAgents: DashboardSummaryAgentActivityMetrics[];
  pendingAgents: DashboardSummaryAgentMetrics[];
  totals: {
    unread: number;
    pending: number;
  };
};

type PolicyLookupCandidate = {
  tenantId: string;
  policyIdentifier: string;
};

type PolicyDetails = {
  identifier: string;
  name: string;
  version: number;
  description: string | null;
};

const dashboardSummarySchema = z.object({
  activity_summary: z.string(),
  approval_summary: z.string(),
});

const dashboardSummaryResponseFormat = zodTextFormat(dashboardSummarySchema, "dashboard_summary");

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function serializeJsonValue(value: Prisma.JsonValue | null | undefined, maxLength = 400): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const candidate = value as unknown;
  if (candidate === Prisma.DbNull || candidate === Prisma.JsonNull) {
    return null;
  }

  try {
    const text = JSON.stringify(value);
    if (text.length > maxLength) {
      return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
    }

    return text;
  } catch {
    return null;
  }
}

function extractPolicyIdentifier(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }

  const policyMatch = reason.match(/Policy\s+([A-Za-z0-9_.:-]+)/i);
  if (policyMatch && policyMatch[1]) {
    return policyMatch[1];
  }

  const defaultMatch = reason.match(/Default policy effect \([^)]*\) for ([A-Za-z0-9_.:-]+)/i);
  if (defaultMatch && defaultMatch[1]) {
    return defaultMatch[1];
  }

  return null;
}

async function resolvePolicyDetailsForCalls(candidates: PolicyLookupCandidate[]): Promise<Map<string, PolicyDetails>> {
  const grouped = new Map<string, Set<string>>();

  for (const candidate of candidates) {
    const identifier = candidate.policyIdentifier.trim();
    if (!identifier) {
      continue;
    }

    const existing = grouped.get(candidate.tenantId) ?? new Set<string>();
    existing.add(identifier);
    grouped.set(candidate.tenantId, existing);
  }

  if (grouped.size === 0) {
    return new Map();
  }

  const results = new Map<string, PolicyDetails>();

  for (const [tenantId, identifiers] of grouped.entries()) {
    if (identifiers.size === 0) {
      continue;
    }

    const policies = await prisma.policy.findMany({
      where: {
        tenantId,
        policyIdentifier: { in: Array.from(identifiers) },
      },
      orderBy: [{ version: "desc" }],
    });

    for (const policy of policies) {
      const key = `${tenantId}:${policy.policyIdentifier}`;
      if (results.has(key)) {
        continue;
      }

      results.set(key, {
        identifier: policy.policyIdentifier,
        name: policy.name || policy.policyIdentifier,
        version: policy.version,
        description: policy.description ?? null,
      });
    }
  }

  return results;
}

async function generateDashboardSummary(
  payload: DashboardSummaryPayload,
): Promise<{ activitySummary: string; approvalSummary: string }> {
  const systemPrompt = [
    "You create admin-facing summaries of agent tool call activity.",
    "Write two clear paragraphs: one about unread activity and one about approvals.",
    "Highlight notable agents, tools, counts, statuses, and any policies blocking progress.",
    "Use only the provided data, keep each paragraph under 120 words, respond in JSON, and avoid markdown.",
  ].join("\n");

  try {
    const response = await openai.responses.parse({
      model: "gpt-4o-mini",
      max_output_tokens: 300,
      input: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: JSON.stringify(payload, null, 2),
        },
      ],
      text: {
        format: dashboardSummaryResponseFormat,
      },
    });

    const parsed = response.output_parsed;
    if (!parsed) {
      throw new Error("OpenAI response did not include required summary fields");
    }

    return {
      activitySummary: parsed.activity_summary.trim(),
      approvalSummary: parsed.approval_summary.trim(),
    };
  } catch (error) {
    // Handle OpenAI quota limits gracefully
    if (error instanceof Error && (error.message.includes("quota") || error.message.includes("429"))) {
      console.warn("OpenAI quota exceeded, using fallback summary");
      return {
        activitySummary: `Dashboard shows ${payload.unreadCalls.length} unread tool calls and ${payload.pendingCalls.length} pending approvals. Review the activity feed for details.`,
        approvalSummary: `There are ${payload.pendingCalls.length} pending approvals requiring attention. Check the approvals section for more information.`,
      };
    }

    // Re-throw other errors
    throw error;
  }
}

const router = express.Router();

router.get(
  "/v1/dashboard/summary",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenantScope = tenantOf(req).id;
    const tenantDetailsPromise = prisma.tenant.findUnique({
      where: { id: tenantScope },
      select: {
        id: true,
        name: true,
      },
    });

    const [unreadCalls, pendingCalls, tenantDetails] = await Promise.all([
      prisma.toolCall.findMany({
        where: {
          readAt: null,
          tenantId: tenantScope,
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      prisma.toolCall.findMany({
        where: {
          status: ToolCallStatus.PENDING,
          tenantId: tenantScope,
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      tenantDetailsPromise,
    ]);

    type UnreadStats = {
      agentName: string;
      total: number;
      succeeded: number;
      failed: number;
      pending: number;
      tools: Set<string>;
    };

    type PendingStats = {
      agentName: string;
      total: number;
      tools: Set<string>;
    };

    const unreadStats = new Map<string, UnreadStats>();
    const pendingStats = new Map<string, PendingStats>();
    const policyLookupCandidates: PolicyLookupCandidate[] = [];

    const unreadSummaryBase: DashboardSummaryCall[] = [];
    for (const call of unreadCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = unreadStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        succeeded: 0,
        failed: 0,
        pending: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);

      if (call.status === ToolCallStatus.SUCCEEDED) {
        stats.succeeded += 1;
      } else if (call.status === ToolCallStatus.FAILED) {
        stats.failed += 1;
      } else {
        stats.pending += 1;
      }

      unreadStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (policyIdentifier && (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      unreadSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const pendingSummaryBase: DashboardSummaryCall[] = [];
    for (const call of pendingCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = pendingStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);
      pendingStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (policyIdentifier && (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      pendingSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const policyDetails = await resolvePolicyDetailsForCalls(policyLookupCandidates);

    const unreadSummary = unreadSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const pendingSummary = pendingSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const agentSummaries = Array.from(unreadStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      const outcomeBits: string[] = [];
      if (stats.succeeded > 0) {
        outcomeBits.push(`${stats.succeeded} ${pluralize("success", stats.succeeded)}`);
      }
      if (stats.failed > 0) {
        outcomeBits.push(`${stats.failed} ${pluralize("failure", stats.failed)}`);
      }
      if (stats.pending > 0) {
        outcomeBits.push(`${stats.pending} pending`);
      }
      const outcomeSummary = outcomeBits.length > 0 ? ` (${outcomeBits.join(", ")})` : "";
      return `${stats.agentName} ran ${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)}${outcomeSummary}`;
    });

    const fallbackActivitySummary =
      unreadCalls.length === 0
        ? "No new agent activity since your last visit."
        : `While you were away, ${agentSummaries.join("; ")}.`;

    const pendingDetails = Array.from(pendingStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      return `${stats.agentName} (${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)})`;
    });

    const fallbackApprovalSummary =
      pendingCalls.length === 0
        ? "No actions require your approval right now."
        : `You have ${pendingCalls.length} pending ${pluralize("approval", pendingCalls.length)} across ${pendingStats.size} ${pluralize("agent", pendingStats.size)}. ${pendingDetails.join("; ")}.`;

    let activitySummary = fallbackActivitySummary;
    let approvalSummary = fallbackApprovalSummary;

    try {
      const llmSummary = await generateDashboardSummary({
        unreadCalls: unreadSummary,
        pendingCalls: pendingSummary,
        unreadAgents: Array.from(unreadStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          succeeded: stats.succeeded,
          failed: stats.failed,
          pending: stats.pending,
          tools: Array.from(stats.tools),
        })),
        pendingAgents: Array.from(pendingStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          tools: Array.from(stats.tools),
        })),
        totals: {
          unread: unreadCalls.length,
          pending: pendingCalls.length,
        },
      });

      activitySummary = llmSummary.activitySummary;
      approvalSummary = llmSummary.approvalSummary;
    } catch (error) {
      console.error("Failed to generate dashboard summary via OpenAI", error);
      // Fallback summaries are already set above, so we continue gracefully
    }

    res.json({
      activitySummary,
      approvalSummary,
      unreadCount: unreadCalls.length,
      pendingCount: pendingCalls.length,
      unreadAgents: unreadStats.size,
      pendingAgents: pendingStats.size,
      tenantId: tenantDetails?.id ?? tenantScope,
      tenantName: tenantDetails?.name ?? tenantScope,
    });
  }),
);

export { router as dashboardSummaryRoutes };
