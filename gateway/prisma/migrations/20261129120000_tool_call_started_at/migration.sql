-- AlterTable
ALTER TABLE "ToolCall" ADD COLUMN "startedAt" TIMESTAMP(3);

-- A call that is running now started no later than it was created: allowed calls are created
-- EXECUTING, and an approved call that is EXECUTING was claimed after its row was created.
UPDATE "ToolCall" SET "startedAt" = "createdAt" WHERE "status" = 'EXECUTING';

-- CreateIndex
CREATE INDEX "ToolCall_status_startedAt_idx" ON "ToolCall"("status", "startedAt");
