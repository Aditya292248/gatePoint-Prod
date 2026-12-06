// The startup vault key check against a real Postgres (TEST_DATABASE_URL; see src/test/db.ts).
import { randomBytes } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";
import { createLogger } from "../lib/logger";
import { describeUnreadableCredentials, findUnreadableCredentials } from "./keyCheck";
import { VaultKeyring } from "./keyring";
import { createVault } from "./vault";

const databaseUrl = useTestDatabase();

// The KEK docker-compose.yml used to default to, which every dev stack before secrets.json ran on.
const OLD_DEFAULT_KEK = Buffer.from("ZGV2LW9ubHktdmF1bHQta2VrLWNoYW5nZS1tZS0zMmI=", "base64");

function keyring(...keys: Buffer[]): VaultKeyring {
  return new VaultKeyring(keys.length, new Map(keys.map((key, index) => [index + 1, key])));
}

describe.skipIf(!databaseUrl)("vault key check at startup (real database)", () => {
  let prisma: PrismaClient;
  const suffix = randomBytes(4).toString("hex");
  const tenantId = `keycheck-${suffix}`;
  const logger = createLogger({ level: "silent" });

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    await prisma.tenant.create({ data: { id: tenantId, name: `Key check ${suffix}` } });
  });

  afterAll(async () => {
    // Cascades to the tenant's vaulted credentials.
    if (prisma) await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it("passes with no credentials stored", async () => {
    expect(await findUnreadableCredentials(prisma, keyring(randomBytes(32)), tenantId)).toEqual([]);
  });

  it("refuses a newly generated key when credentials were stored under the old default dev key", async () => {
    const before = createVault({ db: prisma, keyring: keyring(OLD_DEFAULT_KEK), logger });
    for (const ownerId of [`conn-${suffix}-1`, `conn-${suffix}-2`]) {
      await before.putCredential({ tenantId, ownerType: "connection", ownerId, secret: { refreshToken: "r" } });
    }

    // What the upgraded gateway generated into secrets.json on its first start.
    const unreadable = await findUnreadableCredentials(prisma, keyring(randomBytes(32)), tenantId);

    expect(unreadable).toEqual([{ kekVersion: 1, count: 2 }]);
    const message = describeUnreadableCredentials(unreadable, "/data/secrets.json");
    expect(message.split("\n")[0]).toBe(
      "The credential vault's key can't open the credentials already stored (2 sealed under VAULT_KEK_V1), using the vault key from /data/secrets.json.",
    );
    expect(message).toContain("Set GATEPOINT_VAULT_KEK_V1 in .env");
    expect(message).not.toContain(OLD_DEFAULT_KEK.toString("base64"));
  });

  it("passes once the key the credentials were stored with is back, and reports a version that isn't set", async () => {
    expect(await findUnreadableCredentials(prisma, keyring(OLD_DEFAULT_KEK), tenantId)).toEqual([]);

    // Rotated to V2 with V1 still set: both readable. V1 dropped: its credentials are not.
    const v2 = randomBytes(32);
    const rotated = keyring(OLD_DEFAULT_KEK, v2);
    await createVault({ db: prisma, keyring: rotated, logger }).putCredential({
      tenantId,
      ownerType: "connection",
      ownerId: `conn-${suffix}-3`,
      secret: { refreshToken: "r" },
    });
    expect(await findUnreadableCredentials(prisma, rotated, tenantId)).toEqual([]);
    expect(await findUnreadableCredentials(prisma, new VaultKeyring(2, new Map([[2, v2]])), tenantId)).toEqual([
      { kekVersion: 1, count: 2 },
    ]);
  });
});
