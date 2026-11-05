// Pre-deploy check: validates every enabled Policy row against policyDocumentSchema.
// Usage: npx tsx scripts/validate-policies.ts [--disable]
//   --disable  set isEnabled=false on invalid rows and write a POLICY_DISABLED_INVALID audit log for each.
// Exits 1 if any enabled row is invalid.
import "dotenv/config";

import { prisma } from "../src/prisma";
import { policyDocumentSchema } from "../src/policies/types";

async function main(): Promise<number> {
  const disable = process.argv.includes("--disable");

  const rows = await prisma.policy.findMany({
    where: { isEnabled: true },
    select: { id: true, tenantId: true, agentId: true, policyIdentifier: true, version: true, policyJson: true },
    orderBy: [{ tenantId: "asc" }, { policyIdentifier: "asc" }, { version: "asc" }],
  });

  const invalid = rows.flatMap((row) => {
    const parsed = policyDocumentSchema.safeParse(row.policyJson);
    return parsed.success
      ? []
      : [{ row, error: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }];
  });

  console.log(`Checked ${rows.length} enabled policy row(s); ${invalid.length} invalid.`);
  for (const { row, error } of invalid) {
    console.log(
      `INVALID id=${row.id} tenant=${row.tenantId} identifier=${row.policyIdentifier} version=${row.version} error=${error}`,
    );
  }

  if (disable) {
    for (const { row, error } of invalid) {
      await prisma.$transaction([
        prisma.policy.update({ where: { id: row.id }, data: { isEnabled: false } }),
        prisma.auditLog.create({
          data: {
            tenantId: row.tenantId,
            agentId: row.agentId,
            eventType: "POLICY_DISABLED_INVALID",
            success: true,
            metadata: {
              policy_id: row.policyIdentifier,
              policy_db_id: row.id,
              version: row.version,
              error,
              message: `Policy ${row.policyIdentifier} v${row.version} disabled by validate-policies: failed schema validation`,
            },
          },
        }),
      ]);
      console.log(`DISABLED id=${row.id}`);
    }
  }

  return invalid.length > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error("validate-policies failed:", error);
    process.exitCode = 2;
  })
  .finally(() => prisma.$disconnect());
