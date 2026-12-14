-- When the provider's callback last stored a connection (connect or reconnect). updatedAt moves on
-- every tool call (lastUsedAt), so it cannot say whether connecting works. Existing rows start at
-- their creation time.
ALTER TABLE "Connection" ADD COLUMN "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "Connection" SET "connectedAt" = "createdAt";
