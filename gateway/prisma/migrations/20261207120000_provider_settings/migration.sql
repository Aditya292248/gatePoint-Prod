-- Provider credentials set in the dashboard (providers/credentials.ts), and who may set them: the
-- ADMINs of the instance-owner workspace.

-- The first workspace created on the server with an ADMIN owns the instance. Existing servers: the
-- oldest workspace that has an ADMIN and is not a hosted-demo one (those have an access end). A
-- tenant the root admin created without users is skipped; with none that qualifies, the next
-- sign-up claims it (providers/instanceOwner.ts).
ALTER TABLE "Tenant" ADD COLUMN "isInstanceOwner" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Tenant" SET "isInstanceOwner" = true
WHERE "id" = (
  SELECT t."id" FROM "Tenant" t
  WHERE t."accessEndsAt" IS NULL
    AND EXISTS (
      SELECT 1 FROM "TenantMembership" m WHERE m."tenantId" = t."id" AND m."role" = 'ADMIN'
    )
  ORDER BY t."createdAt" ASC, t."id" ASC
  LIMIT 1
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
