-- CreateTable
CREATE TABLE "SlackInstallation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "teamName" TEXT,
    "channelId" TEXT,
    "installedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlackInstallation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SlackInstallation_tenantId_key" ON "SlackInstallation"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SlackInstallation_teamId_key" ON "SlackInstallation"("teamId");

-- AddForeignKey
ALTER TABLE "SlackInstallation" ADD CONSTRAINT "SlackInstallation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The bot token lives in "VaultedCredential" (ownerType 'slack_installation', ownerId =
-- "SlackInstallation"."id"), which has no foreign key to "SlackInstallation". Delete it with the
-- installation, as "Connection_delete_credential" does for connections. Prisma does not model
-- triggers, so this is invisible to `prisma migrate diff`.
CREATE FUNCTION "delete_slack_installation_credential"() RETURNS TRIGGER AS $$
BEGIN
    DELETE FROM "VaultedCredential" WHERE "ownerType" = 'slack_installation' AND "ownerId" = OLD."id";
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "SlackInstallation_delete_credential"
    AFTER DELETE ON "SlackInstallation"
    FOR EACH ROW EXECUTE FUNCTION "delete_slack_installation_credential"();
