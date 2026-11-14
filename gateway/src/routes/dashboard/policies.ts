// /v1/dashboard/policies: list, generate, create, read and update
import express from "express";
import { Prisma } from "@prisma/client";
import { z, ZodError } from "zod";

import { appendDecision, CHAIN_TX_OPTIONS, hashJson } from "../../audit/chain";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { policyDocumentSchema } from "@gatepoint/policy";
import { openai } from "../../services/openai";
import { latestEnabledPolicyQuery } from "../../utils/policyUpdate";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";
import { CONNECTOR_MANIFESTS } from "../../pipeline/executeAction";

// Every policy governs connector actions, so a policy names one of them or "*".
const CONNECTOR_ACTIONS = CONNECTOR_MANIFESTS.flatMap((manifest) => manifest.actions);
const CONNECTOR_ACTION_IDS = new Set(CONNECTOR_ACTIONS.map((action) => action.id));

function assertKnownToolId(toolId: string): void {
  if (toolId !== "*" && !CONNECTOR_ACTION_IDS.has(toolId)) {
    throw new HttpError(
      400,
      "unknown_tool",
      `tool_id must be "*" or a connector action id (${[...CONNECTOR_ACTION_IDS].join(", ")})`,
    );
  }
}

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

// A policy may only target an agent of its own tenant.
async function assertAgentInTenant(agentId: string, tenantId: string): Promise<void> {
  const agent = await prisma.agent.findFirst({ where: { id: agentId, tenantId }, select: { id: true } });

  if (!agent) {
    throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
  }
}

const router = express.Router();

// Dashboard policy listing endpoint
router.get(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenantId = tenantOf(req).id;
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

// Policy generation endpoint
router.post(
  "/v1/dashboard/policies/generate",
  authenticateRootAdmin,
  requireTenantRole("VIEWER"),
  asyncHandler(async (req, res) => {
    const tenantId = tenantOf(req).id;
    const payload = generatePolicySchema.parse(req.body);

    if (payload.scope.tenant_id !== tenantId) {
      throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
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
    "tool_id": "*" or one of the connector action ids below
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
- any_domain_in, any_domain_not_in: Any recipient's domain is in / not in the list (use "values": ["acme.com"])

CONNECTOR ACTIONS (the only valid tool_id values besides "*"):
${CONNECTOR_ACTIONS.map((action) => `- ${action.id}: ${action.title} (${action.riskTier})`).join("\n")}

JSONPATH EXAMPLES (request phase):
- $.action_id - The action being called, e.g. "gmail.forward"
- $.args.to, $.args.cc, $.args.bcc - Recipient lists (gmail.create_draft, gmail.forward)
- $.args.subject, $.args.body, $.args.note - Message fields
- $.args.query - Gmail search query (gmail.search_messages)
- $.derived.external_recipients - true when any recipient is outside the tenant's verified domains
- $.derived.recipient_domains - Sorted recipient domains
- $.derived.recipient_count - Number of distinct recipients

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
- Ask before mail leaves the company: gmail.forward with $.derived.external_recipients equals true -> require_approval
- Limit recipients: $.derived.recipient_count greater_than 5 -> deny
- Allowlist domains: any_domain_not_in on $.args.to with "values": ["acme.com"] -> require_approval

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
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { policy, is_enabled = true } = req.body;

    // Validate policy structure using existing schema
    const validatedPolicy = policyDocumentSchema.parse(policy);
    assertKnownToolId(validatedPolicy.scope.tool_id);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== tenant.id) {
      throw new HttpError(403, "forbidden", "Cannot create policy for different tenant");
    }

    // Check if policy already exists for this agent
    const existingPolicy = await prisma.policy.findFirst({
      where: {
        tenantId: tenant.id,
        agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
        isEnabled: true,
      },
    });

    if (existingPolicy) {
      throw new HttpError(409, "conflict", "Policy already exists for this agent. Use update endpoint instead.");
    }

    // Verify tenant exists
    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenant.id },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "not_found", "Tenant not found");
    }

    // If agent_id specified, verify it exists
    if (validatedPolicy.scope.agent_id && validatedPolicy.scope.agent_id !== "*") {
      const agent = await prisma.agent.findFirst({
        where: {
          id: validatedPolicy.scope.agent_id,
          tenantId: tenant.id,
        },
      });

      if (!agent) {
        throw new HttpError(404, "not_found", `Agent ${validatedPolicy.scope.agent_id} not found`);
      }
    }

    // Get the latest version for this policy identifier to increment it
    const latestVersion = await prisma.policy.findFirst({
      where: {
        tenantId: tenant.id,
        policyIdentifier: validatedPolicy.policy_id,
      },
      orderBy: { version: "desc" },
      select: { version: true },
    });

    // Create new policy, recorded in the decision log in the same transaction
    const newPolicy = await prisma.$transaction(async (tx) => {
      const created = await tx.policy.create({
        data: {
          policyIdentifier: validatedPolicy.policy_id,
          version: (latestVersion?.version ?? 0) + 1,
          tenantId: tenant.id,
          agentId: validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id,
          toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
          name: validatedPolicy.name,
          description: validatedPolicy.description,
          schemaVersion: validatedPolicy.schema_version,
          policyJson: validatedPolicy as any, // Store full policy
          isEnabled: is_enabled,
        },
      });
      await appendDecision(tx, {
        tenantId: tenant.id,
        kind: "rule.changed",
        payload: {
          change: "created",
          policyIdentifier: created.policyIdentifier,
          policyRowId: created.id,
          previousPolicyRowId: null,
          oldVersion: null,
          newVersion: created.version,
          enabled: created.isEnabled,
          agentId: created.agentId,
          toolId: created.toolId,
          documentHash: hashJson(validatedPolicy),
          changedByUserId: tenant.actor.userId ?? null,
        },
      });
      return created;
    }, CHAIN_TX_OPTIONS);

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: tenant.id,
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
  requireTenantRole("VIEWER", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { agentId } = req.params;

    if (agentId !== "*") {
      await assertAgentInTenant(agentId, tenant.id);
    }

    // Find the active policy for this agent
    const policy = await prisma.policy.findFirst({
      where: {
        tenantId: tenant.id,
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
  requireTenantRole("ADMIN", { actors: ["session", "pat"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);
    const { policyId } = req.params;
    const { policy } = req.body;

    // Validate policy structure
    const validatedPolicy = policyDocumentSchema.parse(policy);
    assertKnownToolId(validatedPolicy.scope.tool_id);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== tenant.id) {
      throw new HttpError(403, "forbidden", "Cannot update policy for different tenant");
    }

    // Verify policy_id matches
    if (validatedPolicy.policy_id !== policyId) {
      throw new HttpError(400, "bad_request", "Policy ID mismatch");
    }

    const agentId = validatedPolicy.scope.agent_id === "*" ? null : validatedPolicy.scope.agent_id;

    if (agentId) {
      await assertAgentInTenant(agentId, tenant.id);
    }

    const { existingPolicy, updatedPolicy } = await prisma
      .$transaction(async (tx) => {
        const existing = await tx.policy.findFirst(latestEnabledPolicyQuery(tenant.id, policyId));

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
            tenantId: tenant.id,
            agentId,
            toolId: validatedPolicy.scope.tool_id === "*" ? null : validatedPolicy.scope.tool_id,
            name: validatedPolicy.name,
            description: validatedPolicy.description,
            schemaVersion: validatedPolicy.schema_version,
            policyJson: validatedPolicy as any,
            isEnabled: true,
          },
        });

        await appendDecision(tx, {
          tenantId: tenant.id,
          kind: "rule.changed",
          payload: {
            change: "updated",
            policyIdentifier: created.policyIdentifier,
            policyRowId: created.id,
            previousPolicyRowId: existing.id,
            oldVersion: existing.version,
            newVersion: created.version,
            agentId: created.agentId,
            toolId: created.toolId,
            documentHash: hashJson(validatedPolicy),
            changedByUserId: tenant.actor.userId ?? null,
          },
        });

        return { existingPolicy: existing, updatedPolicy: created };
      }, CHAIN_TX_OPTIONS)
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
        tenantId: tenant.id,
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
