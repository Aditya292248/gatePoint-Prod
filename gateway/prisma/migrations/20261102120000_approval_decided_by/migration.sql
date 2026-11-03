-- AlterTable
ALTER TABLE "Approval"
  ADD COLUMN     "decidedByUserId" TEXT,
  ADD COLUMN     "decidedAt" TIMESTAMP(3);
