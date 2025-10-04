-- AlterTable
ALTER TABLE "Policy"
  ADD COLUMN     "createdByAgentId" TEXT,
  ADD COLUMN     "policyIdentifier" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN     "toolId" TEXT,
  ADD COLUMN     "name" TEXT NOT NULL DEFAULT 'Untitled Policy',
  ADD COLUMN     "description" TEXT,
  ADD COLUMN     "schemaVersion" TEXT NOT NULL DEFAULT 'legacy',
  ADD COLUMN     "policyHash" TEXT NOT NULL DEFAULT '',
  ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "Policy_tenantId_toolId_idx" ON "Policy"("tenantId", "toolId");
CREATE INDEX "Policy_tenantId_policyIdentifier_idx" ON "Policy"("tenantId", "policyIdentifier");
CREATE UNIQUE INDEX "Policy_tenantId_policyIdentifier_version_key" ON "Policy"("tenantId", "policyIdentifier", "version");

-- AddForeignKey
ALTER TABLE "Policy"
  ADD CONSTRAINT "Policy_createdByAgentId_fkey" FOREIGN KEY ("createdByAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
