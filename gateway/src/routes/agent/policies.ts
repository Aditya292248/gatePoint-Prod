// GET /v1/policies (read-only; agents cannot change policies)
import express from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateAgent, enforceSignedRequest } from "../../middleware/agentAuth";

const listPoliciesQuerySchema = z
  .object({
    policy_id: z.string().min(1).max(256).optional(),
    tool_id: z.string().min(1).max(128).optional(),
    agent_id: z.string().min(1).max(128).optional(),
    include_disabled: z.coerce.boolean().default(false),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

router.get(
  "/v1/policies",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const query = listPoliciesQuerySchema.parse(req.query);
    const where: Prisma.PolicyWhereInput = {
      tenantId: req.auth.tenantId,
    };

    if (!query.include_disabled) {
      where.isEnabled = true;
    }

    if (query.policy_id) {
      where.policyIdentifier = query.policy_id;
    }

    if (query.tool_id) {
      where.toolId = query.tool_id === "*" ? null : query.tool_id;
    }

    if (query.agent_id) {
      where.agentId = query.agent_id === "*" ? null : query.agent_id;
    }

    const policies = await prisma.policy.findMany({
      where,
      orderBy: [{ policyIdentifier: "asc" }, { version: "desc" }],
    });

    res.json({
      policies: policies.map((policy) => ({
        record_id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        is_enabled: policy.isEnabled,
        name: policy.name,
        description: policy.description,
        schema_version: policy.schemaVersion,
        policy_hash: policy.policyHash,
        scope: {
          tenant_id: policy.tenantId,
          agent_id: policy.agentId ?? "*",
          tool_id: policy.toolId ?? "*",
        },
        created_at: policy.createdAt.toISOString(),
        updated_at: policy.updatedAt.toISOString(),
        policy: policy.policyJson,
      })),
    });
  }),
);

export { router as agentPolicyRoutes };
