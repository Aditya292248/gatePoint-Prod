/**
 * Envelope encryption for one vault record, with Node's crypto only.
 *
 * - The plaintext is encrypted with AES-256-GCM under a fresh random 32-byte data key
 *   (DEK) and a random 12-byte IV. The additional authenticated data (AAD) is
 *   `tenantId|ownerType|ownerId`, so a ciphertext only decrypts for the row it was
 *   written for.
 * - The DEK is wrapped with AES-256-GCM under the current key-encryption key (KEK).
 *   The wrap's AAD names the KEK version and the same owner, so changing a row's
 *   kekVersion or moving its wrapped DEK to another row also fails.
 *
 * wrappedDek is stored as `iv (12) || encrypted DEK (32) || auth tag (16)`.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

import { VaultError } from "./errors";
import { VAULT_KEY_BYTES, type VaultKeyring } from "./keyring";

const ALGORITHM = "aes-256-gcm";
export const IV_BYTES = 12;
export const AUTH_TAG_BYTES = 16;
export const WRAPPED_DEK_BYTES = IV_BYTES + VAULT_KEY_BYTES + AUTH_TAG_BYTES;

/** Separates the wrap AAD from the data AAD, and versions this record format. */
const DEK_WRAP_CONTEXT = "gatepoint-vault-dek-v1";

/** The row a record belongs to; both encryptions are bound to it. */
export interface RecordBinding {
  tenantId: string;
  ownerType: string;
  ownerId: string;
}

/** The encrypted columns of a VaultedCredential row. */
export interface SealedRecord {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  wrappedDek: Buffer;
  kekVersion: number;
}

/**
 * `tenantId|ownerType|ownerId`. The vault rejects ids that contain "|" (see vault.ts),
 * so two different rows can never produce the same AAD.
 */
export function recordAad(binding: RecordBinding): Buffer {
  return Buffer.from(`${binding.tenantId}|${binding.ownerType}|${binding.ownerId}`, "utf8");
}

function wrapAad(binding: RecordBinding, kekVersion: number): Buffer {
  return Buffer.concat([Buffer.from(`${DEK_WRAP_CONTEXT}|${kekVersion}|`, "utf8"), recordAad(binding)]);
}

function encrypt(key: Buffer, plaintext: Buffer, aad: Buffer): { iv: Buffer; ciphertext: Buffer; authTag: Buffer } {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, ciphertext, authTag: cipher.getAuthTag() };
}

/** Throws VaultError("decrypt_failed") when authentication fails, without saying which part was wrong. */
function decrypt(key: Buffer, iv: Buffer, ciphertext: Buffer, authTag: Buffer, aad: Buffer): Buffer {
  if (iv.length !== IV_BYTES || authTag.length !== AUTH_TAG_BYTES) {
    throw decryptFailed();
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw decryptFailed();
  }
}

function decryptFailed(): VaultError {
  return new VaultError(
    "decrypt_failed",
    "Vault record failed authentication: it was modified, belongs to another owner, or was sealed under a different key.",
  );
}

/** Encrypts `plaintext` for `binding` under a new DEK, wrapped by the keyring's current KEK. */
export function seal(plaintext: Buffer, binding: RecordBinding, keyring: VaultKeyring): SealedRecord {
  const kekVersion = keyring.currentVersion;
  const kek = keyring.key(kekVersion);
  if (!kek) {
    throw new VaultError(
      "not_configured",
      `The credential vault has no key-encryption key: set VAULT_KEK_V${kekVersion} (32 bytes, base64).`,
    );
  }

  const dek = randomBytes(VAULT_KEY_BYTES);
  try {
    const data = encrypt(dek, plaintext, recordAad(binding));
    const wrap = encrypt(kek, dek, wrapAad(binding, kekVersion));
    return {
      ciphertext: data.ciphertext,
      iv: data.iv,
      authTag: data.authTag,
      wrappedDek: Buffer.concat([wrap.iv, wrap.ciphertext, wrap.authTag]),
      kekVersion,
    };
  } finally {
    dek.fill(0);
  }
}

/** Decrypts a record sealed for `binding`. Throws VaultError on any mismatch or tampering. */
export function open(record: SealedRecord, binding: RecordBinding, keyring: VaultKeyring): Buffer {
  const kek = keyring.key(record.kekVersion);
  if (!kek) {
    throw new VaultError(
      "unknown_kek_version",
      `Vault record was sealed under KEK version ${record.kekVersion}, but VAULT_KEK_V${record.kekVersion} is not set.`,
    );
  }
  if (record.wrappedDek.length !== WRAPPED_DEK_BYTES) {
    throw decryptFailed();
  }

  const wrapIv = record.wrappedDek.subarray(0, IV_BYTES);
  const encryptedDek = record.wrappedDek.subarray(IV_BYTES, IV_BYTES + VAULT_KEY_BYTES);
  const wrapTag = record.wrappedDek.subarray(IV_BYTES + VAULT_KEY_BYTES);

  const dek = decrypt(kek, wrapIv, encryptedDek, wrapTag, wrapAad(binding, record.kekVersion));
  try {
    return decrypt(dek, record.iv, record.ciphertext, record.authTag, recordAad(binding));
  } finally {
    dek.fill(0);
  }
}
