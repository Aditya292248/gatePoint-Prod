-- "Sign in with Google" for the portal: a user may have no password (created by Google sign-in)
-- and is linked to at most one Google account by its OIDC subject.
ALTER TABLE "PortalUser" ALTER COLUMN "passwordHash" DROP NOT NULL;
ALTER TABLE "PortalUser" ADD COLUMN "googleSub" TEXT;
CREATE UNIQUE INDEX "PortalUser_googleSub_key" ON "PortalUser"("googleSub");

-- One sign-in attempt between /v1/portal/google/start and its callback (single use).
CREATE TABLE "PortalLoginState" (
    "stateHash" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "codeVerifier" TEXT NOT NULL,
    "returnPath" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortalLoginState_pkey" PRIMARY KEY ("stateHash")
);

CREATE INDEX "PortalLoginState_expiresAt_idx" ON "PortalLoginState"("expiresAt");
