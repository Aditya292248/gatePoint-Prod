-- Removes the advisory /v1/call path and the dashboard policy test runner.

-- Policies no longer carry a surface: every policy now governs connector actions. A policy
-- written for /v1/call (scope.surface "legacy" or missing) would start applying to Gmail
-- actions, so it is disabled instead. Its rows stay for history.
UPDATE "Policy"
SET "isEnabled" = false
WHERE "isEnabled"
  AND COALESCE("policyJson"->'scope'->>'surface', 'legacy') <> 'connector';

-- The policy test runner's scenarios. This permanently deletes all stored test scenarios.

-- DropForeignKey
ALTER TABLE "TestScenario" DROP CONSTRAINT "TestScenario_tenantId_fkey";

-- DropForeignKey
ALTER TABLE "TestScenario" DROP CONSTRAINT "TestScenario_agentId_fkey";

-- DropTable
DROP TABLE "TestScenario";
