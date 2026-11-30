-- Audit #1: bind each dashboard session, personal access token and agent grant to the membership
-- it was issued under. Removing a member ends their credentials: sessions and PATs lose their
-- membership (refused as not_a_member), agent grants are deleted with their OAuth codes and tokens.
-- Adding the user back creates a new membership, which the old credentials do not belong to.

-- Sessions and PATs: backfill from the user's membership in the credential's tenant. A credential
-- whose user is no longer a member stays null, and is refused.
ALTER TABLE "PortalSession" ADD COLUMN "membershipId" TEXT;
UPDATE "PortalSession" AS s SET "membershipId" = m."id"
  FROM "TenantMembership" AS m
  WHERE m."tenantId" = s."tenantId" AND m."userId" = s."userId";

ALTER TABLE "PortalPersonalAccessToken" ADD COLUMN "membershipId" TEXT;
UPDATE "PortalPersonalAccessToken" AS p SET "membershipId" = m."id"
  FROM "TenantMembership" AS m
  WHERE m."tenantId" = p."tenantId" AND m."userId" = p."userId";

-- Agent grants: the same backfill. A grant whose user is no longer a member is already refused
-- (mcp/auth.ts, oauth/provider.ts); it is deleted, with its OAuth codes and tokens, so the column
-- can be required.
ALTER TABLE "AgentUserGrant" ADD COLUMN "membershipId" TEXT;
UPDATE "AgentUserGrant" AS g SET "membershipId" = m."id"
  FROM "TenantMembership" AS m
  WHERE m."tenantId" = g."tenantId" AND m."userId" = g."userId";
DELETE FROM "AgentUserGrant" WHERE "membershipId" IS NULL;
ALTER TABLE "AgentUserGrant" ALTER COLUMN "membershipId" SET NOT NULL;

CREATE INDEX "PortalSession_membershipId_idx" ON "PortalSession"("membershipId");
CREATE INDEX "PortalPersonalAccessToken_membershipId_idx" ON "PortalPersonalAccessToken"("membershipId");
CREATE INDEX "AgentUserGrant_membershipId_idx" ON "AgentUserGrant"("membershipId");

ALTER TABLE "PortalSession" ADD CONSTRAINT "PortalSession_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "TenantMembership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PortalPersonalAccessToken" ADD CONSTRAINT "PortalPersonalAccessToken_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "TenantMembership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentUserGrant" ADD CONSTRAINT "AgentUserGrant_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "TenantMembership"("id") ON DELETE CASCADE ON UPDATE CASCADE;
