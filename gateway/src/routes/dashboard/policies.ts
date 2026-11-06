// /v1/dashboard/policies: list, generate, create, read and update
import express from "express";
import { Prisma } from "@prisma/client";
import { z, ZodError } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { policyDocumentSchema } from "../../policies/types";
import { openai } from "../../services/openai";
import { assertCanEditPolicies } from "../../utils/authz";
import { latestEnabledPolicyQuery } from "../../utils/policyUpdate";
import { asyncHandler } from "../../lib/asyncHandler";
import { type PortalRequest, getTenantScope, authenticateRootAdmin } from "../../middleware/portalAuth";

const generatePolicySchema = z
  .object({
    description: z.string().min(10, "Description must be at least 10 characters").max(5000, "Description too long"),
    scope: z.object({
      tenant_id: z.string().min(1),
      agent_id: z.string().optional(),
      tool_id: z.string().optional(),
    }),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

// Dashboard policy listing endpoint
router.get(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required to list policies");
    }

    const tenantId = auth.tenantId;
    const agentId = req.query.agent_id as string | undefined;

    const where: Prisma.PolicyWhereInput = {
      tenantId,
      isEnabled: true,
    };

    // Filter by agent_id if provided
    if (agentId) {
      where.agentId = agentId;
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

// Helper function to check if user has access to a tenant
async function userHasTenantAccess(userId: string, tenantId: string): Promise<boolean> {
  const membership = await prisma.tenantMembership.findUnique({
    where: {
      tenantId_userId: {
        tenantId,
        userId,
      },
    },
  });
  return Boolean(membership);
}

// Policy generation endpoint
router.post(
  "/v1/dashboard/policies/generate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth) {
      throw new HttpError(401, "unauthorized", "Missing authentication");
    }

    const payload = generatePolicySchema.parse(req.body);
    const requestedTenantId = payload.scope.tenant_id;

    let tenantId: string;

    if (auth.kind === "session") {
      // Portal session - use authenticated tenant
      tenantId = auth.tenantId;

      // Ensure tenant_id matches authenticated tenant
      if (requestedTenantId !== tenantId) {
        throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
      }
    } else if (auth.kind === "pat") {
      // Personal Access Token - validate user has access to requested tenant
      if (!requestedTenantId) {
        throw new HttpError(400, "bad_request", "tenant_id required when using Personal Access Token");
      }

      const hasAccess = await userHasTenantAccess(auth.userId, requestedTenantId);
      if (!hasAccess) {
        throw new HttpError(403, "forbidden", "User not authorized for tenant");
      }

      tenantId = requestedTenantId;
    } else if (auth.kind === "root") {
      // Root admin token - scoped to the tenant named in X-Gatepoint-Tenant
      tenantId = getTenantScope(req);

      if (requestedTenantId !== tenantId) {
        throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
      }
    } else {
      throw new HttpError(401, "unauthorized", "Unsupported auth type");
    }

    const systemPrompt = `You are a policy generator for an AI agent gateway system. Generate a complete policy document in JSON format based on the user's description.

POLICY SCHEMA:
{
  "policy_id": "unique-kebab-case-identifier",
  "schema_version": "2024-05-01",
  "name": "Human-readable policy name",
  "description": "Detailed description of what this policy does",
  "scope": {
    "tenant_id": "provided-by-system",
    "agent_id": "*" or "specific-agent-id",
    "tool_id": "*" or "specific-tool-id"
  },
  "default_effect": "allow" | "deny" | "require_approval",
  "rules": [/* array of rule objects */]
}

RULE SCHEMA:
{
  "id": "unique-rule-identifier",
  "description": "What this rule does",
  "phase": "request" | "response" | "both",
  "match": [
    {
      "jsonpath": "$.path.to.field",
      "operator": "operator_name",
      "value": "comparison_value" // or "values": [...] for in/not_in/contains_any
    }
  ],
  "effect": "allow" | "deny" | "require_approval" | "redact",
  "reason": "Human-readable explanation shown to users",
  "redactions": [/* only for effect="redact" */
    {
      "jsonpath": "$.path.to.redact",
      "replacement": "[filtered]"
    }
  ]
}

AVAILABLE OPERATORS:
- equals, not_equals: Exact value match
- in, not_in: Value in/not in array (use "values": [...])
- contains, contains_any: String/array contains (contains_any uses "values": [...])
- prefix, suffix: String starts/ends with
- regex: Regular expression match (value is pattern string)
- exists, not_exists: Field existence check
- greater_than, greater_than_or_equal, less_than, less_than_or_equal: Numeric comparisons
- length_greater_than, length_less_than: String/array length
- hostname_in: URL hostname in list (use "value": ["host1.com", "host2.com"])

JSONPATH EXAMPLES:
- $.args.url - The URL being called
- $.args.method - HTTP method (GET, POST, etc)
- $.args.headers - Request headers object
- $.args.headers['user-agent'] - Specific header
- $.args.payload - Request body
- $.args.payload.amount - Nested field in payload
- $.meta.* - Custom metadata fields (e.g., $.meta.stage, $.meta.total_amount_usd)
- $.http_response.status - Response status code
- $.http_response.body - Response body
- $.http_response.body[*].field - Array element fields

JSONPATH RULES:
- Use simple paths only: dot names ($.a.b), wildcards ($.a.*, $.a[*]), array indexes ($.a[0]) and quoted keys ($['key'])
- Filter expressions ([?(...)]), script expressions ([(...)]) and deep scan ($..) are rejected

IMPORTANT GUIDELINES:
1. Rules are evaluated in order - FIRST MATCH WINS
2. If no rule matches, default_effect is applied
3. Use "phase": "request" for pre-execution checks
4. Use "phase": "response" for post-execution checks (e.g., redactions)
5. effect="redact" can ONLY be used with phase="response"
6. Match conditions within a rule are ANDed together (all must match)
7. Use descriptive rule IDs (kebab-case) like "allow-stripe-payments" or "deny-excessive-refunds"
8. Provide clear "reason" text - it's shown to users when rules trigger
9. For default deny policies, explicitly allow safe operations
10. For default allow policies, explicitly deny/require approval for risky operations

COMMON PATTERNS:
- Payment limits: Check $.meta.total_amount_usd with greater_than operator
- URL restrictions: Use hostname_in to whitelist/blacklist domains
- Quantity limits: Check $.args.payload.quantity with numeric operators
- Time-based rules: Check $.meta.days_since_delivery for refund windows
- Stage-based routing: Use $.meta.stage with equals to identify workflow steps
- User agent blocking: Use $.args.headers['user-agent'] with regex

Return ONLY valid JSON. Do not include markdown code blocks or explanations.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4-turbo-preview",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: payload.description },
        ],
        temperature: 0.3,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;

      if (!generatedContent) {
        throw new HttpError(500, "generation_failed", "OpenAI returned empty response");
      }

      // Strip markdown code blocks if present
      generatedContent = generatedContent
        .replace(/^```json\n?/i, "")
        .replace(/\n?```$/i, "")
        .trim();

      // Parse the generated JSON
      let policyDocument: unknown;
      try {
        policyDocument = JSON.parse(generatedContent);
      } catch (parseError) {
        console.error("Failed to parse generated policy JSON:", parseError);
        throw new HttpError(500, "invalid_json", "Generated policy is not valid JSON");
      }

      // Validate against schema
      const validatedPolicy = policyDocumentSchema.parse(policyDocument);

      // Override scope to ensure it matches the request
      validatedPolicy.scope.tenant_id = tenantId;
      if (payload.scope.agent_id) {
        validatedPolicy.scope.agent_id = payload.scope.agent_id;
      }
      if (payload.scope.tool_id) {
        validatedPolicy.scope.tool_id = payload.scope.tool_id;
      }

      res.json({
        success: true,
        policy: validatedPolicy,
      });
    } catch (error) {
      if (error instanceof ZodError) {
        throw new HttpError(500, "validation_failed", `Generated policy failed validation: ${error.message}`);
      }
      if (error instanceof HttpError) {
        throw error;
      }
      console.error("Policy generation error:", error);
      throw new HttpError(500, "generation_error", "Failed to generate policy");
    }
  }),
);

/**
 * POST /v1/dashboard/policies
 * Create a new policy (when no policy exists for this agent)
 */
router.post(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { policy, is_enabled = true } = req.body;

    // Validate policy structure using existing schema
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, "forbidden", "Cannot create policy for different tenant");
    }

    // Check if policy already exists for this agent
    const existingPolicy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        isEnabled: true,
      },
    });

    if (existingPolicy) {
      throw new HttpError(409, "conflict", "Policy already exists for this agent. Use update endpoint instead.");
    }

    // Verify tenant exists
    const tenant = await prisma.tenant.findUnique({
      where: { id: auth.tenantId },
    });

    if (!tenant) {
      throw new HttpError(404, "not_found", "Tenant not found");
    }

    // If agent_id specified, verify it exists
    if (validatedPolicy.scope.agent_id && validatedPolicy.scope.agent_id !== "*") {
      const agent = await prisma.agent.findFirst({
        where: {
          id: validatedPolicy.scope.agent_id,
          tenantId: auth.tenantId,
        },
      });

      if (!agent) {
        throw new HttpError(404, "not_found", `Agent ${validatedPolicy.scope.agent_id} not found`);
      }
    }

    // Get the latest version for this policy identifier to increment it
    const latestVersion = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        policyIdentifier: validatedPolicy.policy_id,
      },
      orderBy: { version: "desc" },
      select: { version: true },
    });

    // Create new policy
    const newPolicy = await prisma.policy.create({
      data: {
        policyIdentifier: validatedPolicy.policy_id,
        version: (latestVersion?.version ?? 0) + 1,
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
        name: validatedPolicy.name,
        description: validatedPolicy.description,
        schemaVersion: validatedPolicy.schema_version,
        policyJson: validatedPolicy as any, // Store full policy
        isEnabled: is_enabled,
      },
    });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        eventType: "POLICY_CREATED",
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          version: newPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} created via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: newPolicy.id,
        policy_id: newPolicy.policyIdentifier,
        version: newPolicy.version,
        is_enabled: newPolicy.isEnabled,
        created_at: newPolicy.createdAt,
      },
      message: "Policy created successfully",
    });
  }),
);

/**
 * GET /v1/dashboard/policies/:agentId
 * Get the active policy for a specific agent
 */
router.get(
  "/v1/dashboard/policies/:agentId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agentId } = req.params;

    // Find the active policy for this agent
    const policy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agentId === "*" ? null : agentId,
        isEnabled: true,
      },
      orderBy: {
        version: "desc", // Get latest version
      },
    });

    if (!policy) {
      res.json({
        success: true,
        policy: null,
        message: "No policy found for this agent",
      });
      return;
    }

    res.json({
      success: true,
      policy: {
        id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        tenant_id: policy.tenantId,
        agent_id: policy.agentId || "*",
        name: policy.name,
        description: policy.description,
        policy_data: policy.policyJson, // Full PolicyDocument
        is_enabled: policy.isEnabled,
        created_at: policy.createdAt,
      },
    });
  }),
);

/**
 * PUT /v1/dashboard/policies/:policyId
 * Update an existing policy (overwrites with new version)
 */
router.put(
  "/v1/dashboard/policies/:policyId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    assertCanEditPolicies(auth);

    const { policyId } = req.params;
    const { policy } = req.body;

    // Validate policy structure
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, "forbidden", "Cannot update policy for different tenant");
    }

    // Verify policy_id matches
    if (validatedPolicy.policy_id !== policyId) {
      throw new HttpError(400, "bad_request", "Policy ID mismatch");
    }

    const agentId = validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id;

    const { existingPolicy, updatedPolicy } = await prisma
      .$transaction(async (tx) => {
        const existing = await tx.policy.findFirst(latestEnabledPolicyQuery(auth.tenantId, policyId));

        if (!existing) {
          throw new HttpError(
            404,
            "not_found",
            "Policy not found for this tenant. Use create endpoint for new policies.",
          );
        }

        // Disable old version
        await tx.policy.update({
          where: { id: existing.id },
          data: { isEnabled: false },
        });

        // Create new version
        const created = await tx.policy.create({
          data: {
            policyIdentifier: validatedPolicy.policy_id,
            version: existing.version + 1, // Increment version
            tenantId: auth.tenantId,
            agentId,
            toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
            name: validatedPolicy.name,
            description: validatedPolicy.description,
            schemaVersion: validatedPolicy.schema_version,
            policyJson: validatedPolicy as any,
            isEnabled: true,
          },
        });

        return { existingPolicy: existing, updatedPolicy: created };
      })
      .catch((error: unknown) => {
        // A concurrent update already wrote the next version (or the enabled row).
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
          throw new HttpError(409, "conflict", "Policy was updated concurrently. Reload and try again.");
        }
        throw error;
      });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId,
        eventType: "POLICY_UPDATED",
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          old_version: existingPolicy.version,
          new_version: updatedPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} updated via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: updatedPolicy.id,
        policy_id: updatedPolicy.policyIdentifier,
        version: updatedPolicy.version,
        is_enabled: updatedPolicy.isEnabled,
        updated_at: updatedPolicy.createdAt,
      },
      message: "Policy updated successfully",
    });
  }),
);

export { router as dashboardPolicyRoutes };
