// /v1/dashboard/tests: policy test scenarios and their evaluation
import express from "express";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { openai } from "../../services/openai";
import { asyncHandler } from "../../lib/asyncHandler";
import { type PortalRequest, authenticateRootAdmin } from "../../middleware/portalAuth";

const router = express.Router();

/**
 * POST /v1/dashboard/tests/generate
 * Generate test scenarios for a policy using LLM
 */
router.post(
  "/v1/dashboard/tests/generate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, description, num_tests = 5 } = req.body;

    if (!agent_id || !description) {
      throw new HttpError(400, "bad_request", "agent_id and description are required");
    }

    // Validate num_tests range
    const testCount = Math.min(Math.max(parseInt(num_tests), 1), 10);

    // Load the agent's policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Create system prompt for test generation
    const systemPrompt = `You are a test scenario generator for AI agent policies. Generate exactly ${testCount} test scenarios to validate policy rules.

POLICY CONTEXT:
${JSON.stringify(policy, null, 2)}

Generate test scenarios as JSON array with this structure:
[
  {
    "name": "Test name describing what's being tested",
    "description": "Detailed description of the test scenario",
    "phase": "request" or "response",
    "mock_data": {
      "args": { /* request arguments like url, method, headers, payload */ },
      "meta": { /* metadata like amounts, counts, custom fields */ },
      "http_response": { /* only for response phase tests */ }
    },
    "expected_effect": "allow" | "deny" | "require_approval" | "redact",
    "expected_reason": "Why this effect should occur"
  }
]

IMPORTANT RULES:
1. Generate EXACTLY ${testCount} diverse test scenarios
2. Cover different policy rules - test each rule at least once if possible
3. Include both positive tests (rule matches) and negative tests (rule doesn't match)
4. Use realistic mock data that matches the policy's domain
5. Ensure mock_data contains fields that the policy rules check (JSONPath targets)
6. For numeric operators, use values that will trigger the condition
7. For URL checks, use realistic URLs that match the policy domain
8. For metadata fields, use appropriate field names from the policy rules
9. Make test names concise but descriptive (under 60 characters)
10. Vary the expected effects across tests (don't make all tests have the same effect)

Return ONLY the JSON array with exactly ${testCount} test scenarios, no markdown or explanations.`;

    const userPrompt = `Generate ${testCount} test scenarios for: ${description}

Create diverse test cases that validate the policy rules work correctly.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4-turbo-preview",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.4,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;
      if (!generatedContent) {
        throw new HttpError(500, "generation_failed", "OpenAI returned empty response");
      }

      // Clean up response
      generatedContent = generatedContent
        .replace(/^```json\n?/i, "")
        .replace(/^```\n?/i, "")
        .replace(/\n?```$/i, "")
        .trim();

      // Parse tests
      let testScenarios;
      try {
        testScenarios = JSON.parse(generatedContent);
      } catch (parseError) {
        throw new HttpError(500, "invalid_json", "Generated tests are not valid JSON");
      }

      // Validate structure
      if (!Array.isArray(testScenarios)) {
        throw new HttpError(500, "invalid_structure", "Generated tests must be an array");
      }

      // Validate we got the right number
      if (testScenarios.length !== testCount) {
        console.warn(`Expected ${testCount} tests, got ${testScenarios.length}`);
      }

      res.json({
        success: true,
        tests: testScenarios,
        policy_id: policy.policy_id,
        agent_id: agent_id,
        requested_count: testCount,
        generated_count: testScenarios.length,
      });
    } catch (error) {
      console.error("Error generating tests:", error);

      if (error instanceof Error && error.message.includes("OpenAI")) {
        throw new HttpError(502, "llm_error", error.message);
      }

      throw error;
    }
  }),
);

/**
 * POST /v1/dashboard/tests
 * Save a test scenario to database
 */
router.post(
  "/v1/dashboard/tests",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_scenario } = req.body;

    if (!agent_id || !test_scenario) {
      throw new HttpError(400, "bad_request", "agent_id and test_scenario are required");
    }

    // Save to database
    const savedTest = await prisma.testScenario.create({
      data: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        name: test_scenario.name,
        description: test_scenario.description,
        phase: test_scenario.phase,
        mockData: test_scenario.mock_data,
        expectedEffect: test_scenario.expected_effect,
        expectedReason: test_scenario.expected_reason,
      },
    });

    res.json({
      success: true,
      test_id: savedTest.id,
    });
  }),
);

/**
 * GET /v1/dashboard/tests
 * Get all test scenarios for an agent
 */
router.get(
  "/v1/dashboard/tests",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id } = req.query;

    if (!agent_id || typeof agent_id !== "string") {
      throw new HttpError(400, "bad_request", "agent_id is required");
    }

    const tests = await prisma.testScenario.findMany({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
      },
      orderBy: {
        createdAt: "desc",
      },
    });

    res.json({
      success: true,
      tests: tests.map((t) => ({
        id: t.id,
        name: t.name,
        description: t.description,
        phase: t.phase,
        mock_data: t.mockData,
        expected_effect: t.expectedEffect,
        expected_reason: t.expectedReason,
        created_at: t.createdAt,
      })),
      count: tests.length,
    });
  }),
);

/**
 * DELETE /v1/dashboard/tests/:test_id
 * Delete a test scenario
 */
router.delete(
  "/v1/dashboard/tests/:test_id",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { test_id } = req.params;

    await prisma.testScenario.delete({
      where: {
        id: test_id,
        tenantId: auth.tenantId, // Ensure user owns this test
      },
    });

    res.json({
      success: true,
    });
  }),
);

/**
 * POST /v1/dashboard/tests/evaluate
 * Evaluate test scenarios against agent's policy
 */
router.post(
  "/v1/dashboard/tests/evaluate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_ids } = req.body;

    if (!agent_id) {
      throw new HttpError(400, "bad_request", "agent_id is required");
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Load tests to evaluate
    let testsToEvaluate;
    if (test_ids && test_ids.length > 0) {
      // Evaluate specific tests
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          id: { in: test_ids },
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
      });
    } else {
      // Evaluate all tests for this agent
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
        orderBy: { createdAt: "desc" },
      });
    }

    if (testsToEvaluate.length === 0) {
      throw new HttpError(404, "not_found", "No tests found for this agent");
    }

    // Import policy evaluation engine
    const { evaluatePolicies } = await import("@gatepoint/policy");

    // Evaluate each test
    const results = await Promise.all(
      testsToEvaluate.map(async (test) => {
        try {
          // Create evaluation context
          const context = {
            tenantId: auth.tenantId,
            agentId: agent_id,
            toolId: "test-tool",
            phase: test.phase as "request" | "response",
            payload: test.mockData as unknown as Record<string, unknown>,
          };

          // Load active policies for evaluation
          const activePolicies = await import("../../policies/load").then((m) =>
            m.loadActivePolicies(auth.tenantId, agent_id, "test-tool"),
          );

          // Evaluate policy
          const evaluation = evaluatePolicies(activePolicies, context);

          // Determine if test passed
          const passed = evaluation.decision.effect === test.expectedEffect;

          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: evaluation.decision.effect,
            actual_reason: evaluation.decision.reason,
            matched_rule: evaluation.decision.rule,
            passed: passed,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
          };
        } catch (error) {
          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: "error",
            actual_reason: error instanceof Error ? error.message : "Evaluation failed",
            matched_rule: null,
            passed: false,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
            error: true,
          };
        }
      }),
    );

    // Calculate summary statistics
    const totalTests = results.length;
    const passedTests = results.filter((r) => r.passed).length;
    const failedTests = results.filter((r) => !r.passed && !r.error).length;
    const errorTests = results.filter((r) => r.error).length;

    res.json({
      success: true,
      agent_id: agent_id,
      policy_id: policy.policy_id,
      policy_name: policy.name,
      summary: {
        total: totalTests,
        passed: passedTests,
        failed: failedTests,
        errors: errorTests,
        pass_rate: totalTests > 0 ? ((passedTests / totalTests) * 100).toFixed(1) : "0",
      },
      results: results,
      evaluated_at: new Date().toISOString(),
    });
  }),
);

/**
 * POST /v1/dashboard/tests/evaluate-single
 * Evaluate a single test scenario or custom data
 */
router.post(
  "/v1/dashboard/tests/evaluate-single",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required");
    }

    const { agent_id, test_data } = req.body;

    if (!agent_id || !test_data) {
      throw new HttpError(400, "bad_request", "agent_id and test_data are required");
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: "desc" },
    });

    if (!policyRecord) {
      throw new HttpError(404, "not_found", "No policy found for this agent");
    }

    const policy = policyRecord.policyJson as any;

    // Import policy evaluation engine
    const { evaluatePolicies } = await import("@gatepoint/policy");
    const { loadActivePolicies } = await import("../../policies/load");

    try {
      // Create evaluation context
      const context = {
        tenantId: auth.tenantId,
        agentId: agent_id,
        toolId: test_data.tool_id || "test-tool",
        phase: test_data.phase || "request",
        payload: test_data.payload,
      };

      // Load active policies for evaluation
      const activePolicies = await loadActivePolicies(auth.tenantId, agent_id, test_data.tool_id || "test-tool");

      // Evaluate policy
      const evaluation = evaluatePolicies(activePolicies, context);

      res.json({
        success: true,
        agent_id: agent_id,
        policy_id: policy.policy_id,
        evaluation: {
          effect: evaluation.decision.effect,
          reason: evaluation.decision.reason,
          matched_rule: evaluation.decision.rule,
          evaluated_rules: evaluation.decision.policy?.ruleSet || [],
        },
        evaluated_at: new Date().toISOString(),
      });
    } catch (error) {
      throw new HttpError(500, "evaluation_failed", error instanceof Error ? error.message : "Evaluation failed");
    }
  }),
);

export { router as dashboardTestRoutes };
