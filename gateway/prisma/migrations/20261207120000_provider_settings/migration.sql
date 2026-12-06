-- Provider credentials set in the dashboard (providers/credentials.ts), and who may set them: the
-- ADMINs of the instance-owner workspace.

-- The first workspace created on the server owns the instance. Existing servers: the oldest
-- workspace that is not a hosted-demo one (those have an access end).
ALTER TABLE "Tenant" ADD COLUMN "isInstanceOwner" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Tenant" SET "isInstanceOwner" = true
WHERE "id" = (
  SELECT "id" FROM "Tenant" WHERE "accessEndsAt" IS NULL ORDER BY "createdAt" ASC, "id" ASC LIMIT 1
);

-- One encrypted JSON blob per provider.
CREATE TABLE "ProviderSetting" (
    "provider" TEXT NOT NULL,
    "ciphertext" BYTEA NOT NULL,
    "iv" BYTEA NOT NULL,
    "authTag" BYTEA NOT NULL,
    "wrappedDek" BYTEA NOT NULL,
    "kekVersion" INTEGER NOT NULL,
    "updatedByUserId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderSetting_pkey" PRIMARY KEY ("provider")
);
