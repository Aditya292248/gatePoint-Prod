-- A connection belongs to a provider account, not to one connector: one Google account now serves
-- Gmail, Calendar and Drive (whichever scopes it was granted), so Connection.connectorId holds the
-- provider id. GitHub's connections already use "github"; Gmail's become "google". No "google" row
-- exists before this, so the (tenantId, userId, connectorId, externalAccountId) key cannot collide.
-- Pending OAuthState rows keep "gmail": a Google callback accepts any of its connectors' ids.
UPDATE "Connection" SET "connectorId" = 'google' WHERE "connectorId" = 'gmail';
