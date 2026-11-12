-- CreateTable
CREATE TABLE "AgentUserGrant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tokenPrefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AgentUserGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentUserGrant_tokenPrefix_key" ON "AgentUserGrant"("tokenPrefix");

-- CreateIndex
CREATE INDEX "AgentUserGrant_tenantId_idx" ON "AgentUserGrant"("tenantId");

-- CreateIndex
CREATE INDEX "AgentUserGrant_userId_idx" ON "AgentUserGrant"("userId");

-- CreateIndex
CREATE INDEX "AgentUserGrant_agentId_idx" ON "AgentUserGrant"("agentId");

-- AddForeignKey
ALTER TABLE "AgentUserGrant" ADD CONSTRAINT "AgentUserGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentUserGrant" ADD CONSTRAINT "AgentUserGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "PortalUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentUserGrant" ADD CONSTRAINT "AgentUserGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

