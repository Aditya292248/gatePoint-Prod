-- Sign-up invitations: proof of email ownership for password sign-up under SIGNUP_ALLOWED_EMAILS.
CREATE TABLE "SignupInvitation" (
    "id" TEXT NOT NULL,
    "secretHash" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "label" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "userId" TEXT,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "SignupInvitation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SignupInvitation_secretHash_key" ON "SignupInvitation"("secretHash");
CREATE INDEX "SignupInvitation_email_idx" ON "SignupInvitation"("email");
