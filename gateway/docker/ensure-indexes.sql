-- Indexes that exist only in hand-written migrations and that `prisma db push`
-- cannot create from schema.prisma. Keep in sync with prisma/migrations/ until
-- a baseline migration lets the container use `prisma migrate deploy`.

-- From 20261103120000_policy_single_enabled_version: one enabled version per policy.
CREATE UNIQUE INDEX IF NOT EXISTS "Policy_tenantId_policyIdentifier_enabled_key"
  ON "Policy"("tenantId", "policyIdentifier") WHERE "isEnabled";
