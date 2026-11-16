-- CreateTable
CREATE TABLE "ToolCallRateLimit" (
    "tenantId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "fullAtMs" BIGINT NOT NULL,
    "refusedCalls" INTEGER NOT NULL DEFAULT 0,
    "refusalAuditedAtMs" BIGINT,

    CONSTRAINT "ToolCallRateLimit_pkey" PRIMARY KEY ("tenantId","agentId","bucket")
);

-- Prisma does not model CHECK constraints or storage parameters, so these are invisible to
-- `prisma migrate diff`. Every tool call updates one row in place: free space on each page lets
-- Postgres do that as a HOT update (fullAtMs is not indexed for the same reason).
ALTER TABLE "ToolCallRateLimit" ADD CONSTRAINT "ToolCallRateLimit_bucket_check" CHECK ("bucket" IN ('read', 'write'));
ALTER TABLE "ToolCallRateLimit" SET (fillfactor = 70);
