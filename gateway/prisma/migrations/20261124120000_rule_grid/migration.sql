-- Permission grid cells (agents x connector actions). Each cell compiles into the policy
-- grid:<agentKey>:<actionId>; the gateway seeds the "*" row from each action's risk tier.
-- CreateEnum
CREATE TYPE "GridEffect" AS ENUM ('ALLOW', 'ASK', 'BLOCK');

-- CreateTable
CREATE TABLE "RuleGridCell" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "agentKey" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "effect" "GridEffect" NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "compiledPolicyIdentifier" TEXT NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RuleGridCell_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RuleGridCell_tenantId_agentKey_actionId_key" ON "RuleGridCell"("tenantId", "agentKey", "actionId");

