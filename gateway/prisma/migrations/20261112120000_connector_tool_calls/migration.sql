-- Connector actions (gateway/src/pipeline/executeAction.ts) record their ToolCall with the
-- acting user, the action, the connection used, the evaluated policy input and an args hash.
-- New statuses: APPROVAL_PENDING (waiting for a reviewer), EXECUTING (upstream call in
-- flight), DENIED (refused by policy). Legacy /v1/call rows keep PENDING/SUCCEEDED/FAILED.
-- Needs PostgreSQL 12+ (several enum values added in one migration).

-- AlterEnum
ALTER TYPE "ToolCallStatus" ADD VALUE 'APPROVAL_PENDING';
ALTER TYPE "ToolCallStatus" ADD VALUE 'EXECUTING';
ALTER TYPE "ToolCallStatus" ADD VALUE 'DENIED';

-- AlterTable: the tenant's own email domains, for the external_recipients fact.
ALTER TABLE "Tenant" ADD COLUMN     "verifiedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ToolCall" ADD COLUMN     "actionId" TEXT,
ADD COLUMN     "argsHash" TEXT,
ADD COLUMN     "connectionId" TEXT,
ADD COLUMN     "evaluatedPayload" JSONB,
ADD COLUMN     "userId" TEXT;

-- CreateIndex
CREATE INDEX "ToolCall_tenantId_actionId_createdAt_idx" ON "ToolCall"("tenantId", "actionId", "createdAt");
