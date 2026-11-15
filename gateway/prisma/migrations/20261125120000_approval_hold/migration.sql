-- Holding an MCP call while a reviewer decides, and executing an approved call exactly once.
--
-- ToolCall gains APPROVED (a reviewer said yes; not run yet) and OUTCOME_UNKNOWN (the gateway
-- stopped while EXECUTING). Approval records the args hash the reviewer approved, when the
-- request expires and where it was decided.
-- The new enum values are not used in this migration (PostgreSQL does not allow that in the
-- transaction that adds them).

-- CreateEnum
CREATE TYPE "ApprovalDecidedVia" AS ENUM ('DASHBOARD', 'SLACK', 'SYSTEM');

-- AlterEnum
ALTER TYPE "ToolCallStatus" ADD VALUE 'APPROVED';
ALTER TYPE "ToolCallStatus" ADD VALUE 'OUTCOME_UNKNOWN';

-- AlterTable
ALTER TABLE "Approval" ADD COLUMN     "argsHash" TEXT,
ADD COLUMN     "decidedVia" "ApprovalDecidedVia",
ADD COLUMN     "expiresAt" TIMESTAMP(3);

-- Connector approvals that are still waiting: bind them to their call's args and give them the
-- default 15 minute lifetime from when they were requested (most will already have expired).
UPDATE "Approval" AS a
SET "argsHash" = t."argsHash",
    "expiresAt" = a."createdAt" + INTERVAL '15 minutes'
FROM "ToolCall" AS t
WHERE a."toolCallId" = t."id"
  AND a."status" = 'PENDING'
  AND t."status" = 'APPROVAL_PENDING';

-- Until now only the dashboard could decide.
UPDATE "Approval" SET "decidedVia" = 'DASHBOARD' WHERE "decidedAt" IS NOT NULL;

-- CreateIndex
CREATE INDEX "Approval_toolCallId_idx" ON "Approval"("toolCallId");

-- CreateIndex
CREATE INDEX "Approval_status_expiresAt_idx" ON "Approval"("status", "expiresAt");
