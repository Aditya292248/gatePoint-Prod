import { randomBytes } from "crypto";
import { inspect } from "util";
import { describe, expect, it } from "vitest";

import {
  AUTH_TAG_BYTES,
  IV_BYTES,
  WRAPPED_DEK_BYTES,
  open,
  seal,
  type RecordBinding,
  type SealedRecord,
} from "./envelope";
import { VaultError } from "./errors";
import { VaultKeyring } from "./keyring";

const binding: RecordBinding = { tenantId: "tenant-a", ownerType: "connection", ownerId: "conn-1" };
const plaintext = Buffer.from(JSON.stringify({ refreshToken: "1//refresh-token-value", scope: "gmail.send" }));

function keyring(currentVersion = 1, keys: Record<number, Buffer> = { 1: randomBytes(32) }): VaultKeyring {
  return new VaultKeyring(currentVersion, new Map(Object.entries(keys).map(([v, k]) => [Number(v), k])));
}

function flipByte(buffer: Buffer, index = 0): Buffer {
  const copy = Buffer.from(buffer);
  copy[index] ^= 0x01;
  return copy;
}

function expectVaultError(fn: () => unknown, code: VaultError["code"]): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VaultError);
  expect((caught as VaultError).code).toBe(code);
}

describe("seal / open", () => {
  it("round-trips the plaintext", () => {
    const keys = keyring();
    const record = seal(plaintext, binding, keys);

    expect(record.kekVersion).toBe(1);
    expect(record.iv).toHaveLength(IV_BYTES);
    expect(record.authTag).toHaveLength(AUTH_TAG_BYTES);
    expect(record.wrappedDek).toHaveLength(WRAPPED_DEK_BYTES);
    expect(record.ciphertext.includes(Buffer.from("refresh-token-value"))).toBe(false);
    expect(open(record, binding, keys)).toEqual(plaintext);
  });

  it("uses a new DEK and IVs for every record", () => {
    const keys = keyring();
    const first = seal(plaintext, binding, keys);
    const second = seal(plaintext, binding, keys);

    expect(second.iv.equals(first.iv)).toBe(false);
    expect(second.ciphertext.equals(first.ciphertext)).toBe(false);
    expect(second.wrappedDek.equals(first.wrappedDek)).toBe(false);
  });

  it.each(["ciphertext", "iv", "authTag", "wrappedDek"] as const)("rejects a tampered %s", (field) => {
    const keys = keyring();
    const record = seal(plaintext, binding, keys);
    // For wrappedDek, flip a byte in each of its parts: wrap IV, encrypted DEK, wrap tag.
    const indexes = field === "wrappedDek" ? [0, IV_BYTES, WRAPPED_DEK_BYTES - 1] : [0, record[field].length - 1];

    for (const index of indexes) {
      expectVaultError(
        () => open({ ...record, [field]: flipByte(record[field], index) }, binding, keys),
        "decrypt_failed",
      );
    }
  });

  it.each(["iv", "authTag", "wrappedDek"] as const)("rejects a truncated %s", (field) => {
    const keys = keyring();
    const record = seal(plaintext, binding, keys);

    expectVaultError(() => open({ ...record, [field]: record[field].subarray(1) }, binding, keys), "decrypt_failed");
  });

  // Negative case: AAD binding. The same bytes under another owner or tenant must not decrypt.
  it.each([
    ["ownerId", { ...binding, ownerId: "conn-2" }],
    ["tenantId", { ...binding, tenantId: "tenant-b" }],
    ["ownerType", { ...binding, ownerType: "slack_installation" }],
  ])("rejects a record opened for a different %s", (_label, other) => {
    const keys = keyring();
    const record = seal(plaintext, binding, keys);

    expectVaultError(() => open(record, other, keys), "decrypt_failed");
  });

  it("rejects a wrong KEK", () => {
    const record = seal(plaintext, binding, keyring());

    expectVaultError(() => open(record, binding, keyring()), "decrypt_failed");
  });

  it("rejects a record whose kekVersion was changed, even when both versions hold the same key", () => {
    const kek = randomBytes(32);
    const keys = keyring(1, { 1: kek, 2: Buffer.from(kek) });
    const record: SealedRecord = { ...seal(plaintext, binding, keys), kekVersion: 2 };

    expectVaultError(() => open(record, binding, keys), "decrypt_failed");
  });

  it("seals under the current version and still opens records from older ones", () => {
    const v1 = randomBytes(32);
    const old = seal(plaintext, binding, keyring(1, { 1: v1 }));
    const rotated = keyring(2, { 1: v1, 2: randomBytes(32) });

    expect(seal(plaintext, binding, rotated).kekVersion).toBe(2);
    expect(open(old, binding, rotated)).toEqual(plaintext);
  });

  it("reports a record sealed under a KEK version that is not set", () => {
    const record = seal(plaintext, binding, keyring(1));

    expectVaultError(() => open(record, binding, keyring(2, { 2: randomBytes(32) })), "unknown_kek_version");
  });

  it("refuses to seal without the current KEK", () => {
    expectVaultError(() => seal(plaintext, binding, keyring(1, {})), "not_configured");
  });
});

describe("VaultKeyring", () => {
  it("keeps key material out of JSON and inspection", () => {
    const key = randomBytes(32);
    const keys = keyring(1, { 1: key });
    const rendered = `${JSON.stringify({ vault: keys })} ${inspect(keys, { depth: 5, showHidden: true })}`;

    expect(rendered).toContain('"versions":[1]');
    expect(rendered).not.toContain(key.toString("base64"));
    expect(rendered).not.toContain(key.toString("hex"));
  });

  it("copies the keys it is given", () => {
    const key = randomBytes(32);
    const original = Buffer.from(key);
    const keys = keyring(1, { 1: key });
    key.fill(0);

    expect(keys.key(1)).toEqual(original);
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => keyring(1, { 1: randomBytes(16) })).toThrow("VAULT_KEK_V1 must be 32 bytes");
  });
});
