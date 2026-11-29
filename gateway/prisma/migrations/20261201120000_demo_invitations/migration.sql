-- Hosted demo: invitations, and an end date for a workspace's access.
ALTER TABLE "Tenant" ADD COLUMN "accessEndsAt" TIMESTAMP(3);

CREATE TABLE "DemoInvitation" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "redeemBy" TIMESTAMP(3) NOT NULL,
    "demoTtlSeconds" INTEGER NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "claimantKeyHash" TEXT,
    "client" TEXT,
    "tenantId" TEXT,
    "userId" TEXT,
    "expiresAt" TIMESTAMP(3),
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "DemoInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DemoInvitation_secretHash_key" ON "DemoInvitation"("secretHash");
CREATE UNIQUE INDEX "DemoInvitation_tenantId_key" ON "DemoInvitation"("tenantId");
