-- CreateTable
CREATE TABLE "VaultedCredential" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "iv" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "wrappedDek" BYTEA NOT NULL,
    "kekVersion" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VaultedCredential_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VaultedCredential_tenantId_idx" ON "VaultedCredential"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "VaultedCredential_ownerType_ownerId_key" ON "VaultedCredential"("ownerType", "ownerId");

-- AddForeignKey
ALTER TABLE "VaultedCredential" ADD CONSTRAINT "VaultedCredential_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

