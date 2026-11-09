// The credential vault against a real Postgres (TEST_DATABASE_URL; see src/test/db.ts).
import { randomBytes } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";
import { createLogger } from "../lib/logger";
import { VaultError, type VaultErrorCode } from "./errors";
import { VaultKeyring } from "./keyring";
import { createVault, type CredentialRef, type Vault, type VaultSecret } from "./vault";

const databaseUrl = useTestDatabase();

function testKeyring(): VaultKeyring {
  return new VaultKeyring(1, new Map([[1, randomBytes(32)]]));
}

async function expectVaultError(promise: Promise<unknown>, code: VaultErrorCode): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(VaultError);
  expect((error as VaultError).code).toBe(code);
}

describe.skipIf(!databaseUrl)("credential vault (real database)", () => {
  let prisma: PrismaClient;
  const suffix = randomBytes(4).toString("hex");
  const tenantA = `vault-a-${suffix}`;
  const tenantB = `vault-b-${suffix}`;
  const keyring = testKeyring();
  // Captured log lines from every vault call in this file, for the scrubber test.
  const logLines: string[] = [];
  let vault: Vault;
  let counter = 0;

  // A unique secret per test, so the scrubber test can search the logs for it.
  function secretFor(label: string): VaultSecret {
    return {
      refreshToken: `1//refresh-${label}-${randomBytes(12).toString("hex")}`,
      scope: "https://www.googleapis.com/auth/gmail.send",
      expiresIn: 3599,
    };
  }

  function newRef(tenantId = tenantA): CredentialRef {
    counter += 1;
    return { tenantId, ownerType: "connection", ownerId: `conn-${suffix}-${counter}` };
  }

  function row(ref: CredentialRef) {
    return prisma.vaultedCredential.findUniqueOrThrow({
      where: { ownerType_ownerId: { ownerType: ref.ownerType, ownerId: ref.ownerId } },
    });
  }

  beforeAll(async () => {
    ({ prisma } = await import("../prisma"));
    await prisma.tenant.createMany({
      data: [
        { id: tenantA, name: `Vault A ${suffix}` },
        { id: tenantB, name: `Vault B ${suffix}` },
      ],
    });
    const logger = createLogger({ level: "trace", destination: { write: (line: string) => logLines.push(line) } });
    vault = createVault({ db: prisma, keyring, logger });
  });

  beforeEach(() => {
    logLines.length = 0;
  });

  afterAll(async () => {
    if (prisma) {
      // Cascades to the tenants' vaulted credentials.
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    }
  });

  it("round-trips a secret and stores only ciphertext", async () => {
    const ref = newRef();
    const secret = secretFor("roundtrip");

    await vault.putCredential({ ...ref, secret });

    expect(await vault.getCredential(ref)).toEqual(secret);
    const stored = await row(ref);
    expect(stored).toMatchObject({ tenantId: tenantA, ownerType: "connection", ownerId: ref.ownerId, kekVersion: 1 });
    const columns = Buffer.concat([stored.ciphertext, stored.iv, stored.authTag, stored.wrappedDek]);
    expect(columns.includes(Buffer.from(secret.refreshToken as string))).toBe(false);
  });

  it("replaces the secret on a second put, re-encrypting it", async () => {
    const ref = newRef();
    await vault.putCredential({ ...ref, secret: secretFor("first") });
    const first = await row(ref);
    const replacement = secretFor("second");

    await vault.putCredential({ ...ref, secret: replacement });

    expect(await vault.getCredential(ref)).toEqual(replacement);
    const second = await row(ref);
    expect(second.id).toBe(first.id);
    expect(Buffer.from(second.wrappedDek).equals(Buffer.from(first.wrappedDek))).toBe(false);
  });

  it("returns null for an owner with no credential, and deletes", async () => {
    const ref = newRef();
    expect(await vault.getCredential(ref)).toBeNull();
    expect(await vault.deleteCredential(ref)).toBe(false);

    await vault.putCredential({ ...ref, secret: secretFor("delete") });
    expect(await vault.deleteCredential(ref)).toBe(true);

    expect(await vault.getCredential(ref)).toBeNull();
  });

  describe("tenant scoping", () => {
    it("does not let tenant B read, delete or overwrite tenant A's credential", async () => {
      const refA = newRef(tenantA);
      const secret = secretFor("tenant-a");
      await vault.putCredential({ ...refA, secret });
      const asB: CredentialRef = { ...refA, tenantId: tenantB };

      expect(await vault.getCredential(asB)).toBeNull();
      expect(await vault.deleteCredential(asB)).toBe(false);
      await expectVaultError(vault.putCredential({ ...asB, secret: secretFor("tenant-b") }), "owner_conflict");

      expect(await vault.getCredential(refA)).toEqual(secret);
      expect((await row(refA)).tenantId).toBe(tenantA);
    });
  });

  // Negative case: the AAD binds each ciphertext to its row's tenantId, ownerType and
  // ownerId, so a row copied to another owner or moved to another tenant fails to decrypt.
  describe("AAD binding", () => {
    it("fails to decrypt a row copied to a different ownerId", async () => {
      const source = newRef();
      await vault.putCredential({ ...source, secret: secretFor("copy-owner") });
      const { ciphertext, iv, authTag, wrappedDek, kekVersion } = await row(source);
      const copy = newRef();

      await prisma.vaultedCredential.create({
        data: { ...copy, ciphertext, iv, authTag, wrappedDek, kekVersion },
      });

      await expectVaultError(vault.getCredential(copy), "decrypt_failed");
    });

    it("fails to decrypt a row copied to a different ownerType", async () => {
      const source = newRef();
      await vault.putCredential({ ...source, secret: secretFor("copy-type") });
      const { ciphertext, iv, authTag, wrappedDek, kekVersion } = await row(source);
      const copy: CredentialRef = { ...source, ownerType: "slack_installation" };

      await prisma.vaultedCredential.create({
        data: { ...copy, ciphertext, iv, authTag, wrappedDek, kekVersion },
      });

      await expectVaultError(vault.getCredential(copy), "decrypt_failed");
    });

    it("fails to decrypt a row moved to a different tenantId", async () => {
      const source = newRef(tenantA);
      await vault.putCredential({ ...source, secret: secretFor("move-tenant") });

      await prisma.vaultedCredential.update({ where: { id: (await row(source)).id }, data: { tenantId: tenantB } });

      await expectVaultError(vault.getCredential({ ...source, tenantId: tenantB }), "decrypt_failed");
      expect(await vault.getCredential(source)).toBeNull();
    });
  });

  it.each(["ciphertext", "iv", "authTag", "wrappedDek"] as const)("fails on a tampered %s column", async (field) => {
    const ref = newRef();
    await vault.putCredential({ ...ref, secret: secretFor(`tamper-${field}`) });
    const stored = await row(ref);
    const tampered = Buffer.from(stored[field]);
    tampered[0] ^= 0x01;

    await prisma.vaultedCredential.update({ where: { id: stored.id }, data: { [field]: tampered } });

    await expectVaultError(vault.getCredential(ref), "decrypt_failed");
  });

  it("fails with the wrong KEK, and reports a KEK version that is not set", async () => {
    const ref = newRef();
    await vault.putCredential({ ...ref, secret: secretFor("wrong-kek") });
    const logger = createLogger({ level: "silent" });

    await expectVaultError(
      createVault({ db: prisma, keyring: testKeyring(), logger }).getCredential(ref),
      "decrypt_failed",
    );
    await expectVaultError(
      createVault({ db: prisma, keyring: new VaultKeyring(2, new Map([[2, randomBytes(32)]])), logger }).getCredential(
        ref,
      ),
      "unknown_kek_version",
    );
  });

  it("never writes the secret to the log", async () => {
    const ref = newRef();
    const secret = secretFor("scrubber");
    const refreshToken = secret.refreshToken as string;

    await vault.putCredential({ ...ref, secret });
    await vault.getCredential(ref);
    // A failed decrypt logs too: tamper and read again.
    const stored = await row(ref);
    await prisma.vaultedCredential.update({
      where: { id: stored.id },
      data: { ciphertext: Buffer.from(stored.ciphertext).fill(0) },
    });
    await expectVaultError(vault.getCredential(ref), "decrypt_failed");
    await vault.deleteCredential(ref);

    const output = logLines.join("");
    expect(output).toContain("Vault credential stored");
    expect(output).toContain("Vault credential read");
    expect(output).toContain("Vault credential could not be decrypted");
    expect(output).toContain("Vault credential deleted");
    expect(output).toContain(ref.ownerId);
    expect(output).not.toContain(refreshToken);
    expect(output).not.toContain(refreshToken.slice(-24));
    expect(output).not.toContain(keyring.key(1)!.toString("base64"));
  });
});
