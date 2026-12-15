-- The run a tool call came from, as the MCP client labeled it (request _meta
-- "dev.gatepoint/execution_id"). Client-chosen, for grouping in Logs and Approvals only. Existing
-- rows have none.
ALTER TABLE "ToolCall" ADD COLUMN "executionId" TEXT;

-- The Logs page's run filter and the approvals inbox's run groups read a tenant's calls by run.
CREATE INDEX "ToolCall_tenantId_executionId_idx" ON "ToolCall"("tenantId", "executionId");
