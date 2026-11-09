-- 20240919120000_policy_metadata gave "updatedAt" a database default that schema.prisma
-- does not declare (@updatedAt is set by Prisma Client). Drop it so the migrations match
-- the schema and `prisma migrate dev` does not report drift.

-- AlterTable
ALTER TABLE "Policy" ALTER COLUMN "updatedAt" DROP DEFAULT;
