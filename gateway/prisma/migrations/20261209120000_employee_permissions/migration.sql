-- Employee permissions: invitations to join a workspace, a person row and a self (restrict-only)
-- layer in the permission grid, and which layer asked for an approval.
-- Existing grid cells become ADMIN / ORG / "*" cells: the same cells, compiled to the same
-- grid:<agentKey>:<actionId> policies, which stay ADMIN policies for every person (userId NULL).
-- CreateEnum
CREATE TYPE "PermissionLayer" AS ENUM ('ADMIN', 'SELF');

-- CreateEnum
CREATE TYPE "GridSubjectType" AS ENUM ('ORG', 'USER');

-- DropIndex
DROP INDEX "RuleGridCell_tenantId_agentKey_actionId_key";

-- AlterTable
ALTER TABLE "Approval" ADD COLUMN     "imposedBy" "PermissionLayer" NOT NULL DEFAULT 'ADMIN';

-- AlterTable
ALTER TABLE "Policy" ADD COLUMN     "layer" "PermissionLayer" NOT NULL DEFAULT 'ADMIN',
ADD COLUMN     "userId" TEXT;

-- AlterTable
ALTER TABLE "RuleGridCell" ADD COLUMN     "layer" "PermissionLayer" NOT NULL DEFAULT 'ADMIN',
ADD COLUMN     "subjectId" TEXT NOT NULL DEFAULT '*',
ADD COLUMN     "subjectType" "GridSubjectType" NOT NULL DEFAULT 'ORG';

-- CreateTable
CREATE TABLE "WorkspaceInvite" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "MembershipRole" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "invitedByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" TEXT,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "WorkspaceInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceInvite_tokenHash_key" ON "WorkspaceInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_tenantId_idx" ON "WorkspaceInvite"("tenantId");

-- CreateIndex
CREATE INDEX "WorkspaceInvite_email_idx" ON "WorkspaceInvite"("email");

-- CreateIndex
CREATE INDEX "Policy_tenantId_userId_idx" ON "Policy"("tenantId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "RuleGridCell_tenantId_layer_subjectType_subjectId_agentKey__key" ON "RuleGridCell"("tenantId", "layer", "subjectType", "subjectId", "agentKey", "actionId");

-- AddForeignKey
ALTER TABLE "WorkspaceInvite" ADD CONSTRAINT "WorkspaceInvite_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The three cell shapes (see schema.prisma RuleGridCell): ADMIN/ORG with subjectId "*"; ADMIN/USER
-- and SELF/USER for one person with agentKey "*". A SELF cell for the whole workspace has no meaning.
ALTER TABLE "RuleGridCell" ADD CONSTRAINT "RuleGridCell_subject_shape_check" CHECK (
    ("subjectType" = 'ORG' AND "layer" = 'ADMIN' AND "subjectId" = '*')
    OR ("subjectType" = 'USER' AND "subjectId" <> '*' AND "agentKey" = '*')
);

-- A SELF policy always belongs to one person.
ALTER TABLE "Policy" ADD CONSTRAINT "Policy_self_layer_user_check" CHECK ("layer" = 'ADMIN' OR "userId" IS NOT NULL);

-- One open (not accepted, not revoked) invitation per workspace and address.
CREATE UNIQUE INDEX "WorkspaceInvite_open_key" ON "WorkspaceInvite"("tenantId", "email")
    WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;
