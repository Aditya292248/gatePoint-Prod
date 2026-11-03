-- Keep only the highest enabled version per policy identifier before enforcing uniqueness
UPDATE "Policy" AS p
SET "isEnabled" = false
FROM (
  SELECT "id",
         ROW_NUMBER() OVER (PARTITION BY "tenantId", "policyIdentifier" ORDER BY "version" DESC) AS rn
  FROM "Policy"
  WHERE "isEnabled"
) AS ranked
WHERE p."id" = ranked."id"
  AND ranked.rn > 1;

-- CreateIndex
CREATE UNIQUE INDEX "Policy_tenantId_policyIdentifier_enabled_key" ON "Policy"("tenantId", "policyIdentifier") WHERE "isEnabled";
