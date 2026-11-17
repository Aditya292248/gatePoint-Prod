// The gateway's Ed25519 CA key (GW_CA_ED25519_*), which signs decision-log checkpoints
// (audit/checkpoint.ts). Importing this module installs the sha512 implementation
// @noble/ed25519 needs, so any module that calls its sign or verify must import it.
import { createHash } from "crypto";
import { getPublicKey, hashes as edHashes } from "@noble/ed25519";

edHashes.sha512 = (message: Uint8Array | Uint8Array[]): Uint8Array => {
  const hash = createHash("sha512");

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

export interface Ed25519SigningKey {
  /** The 32-byte private seed. */
  readonly secretKey: Uint8Array;
  /** The 32-byte public key. */
  readonly publicKey: Uint8Array;
  /** sha256 (hex) of the raw public key: names the key in what it signs. */
  readonly keyId: string;
}

/** sha256 (hex) of a raw 32-byte Ed25519 public key. */
export function ed25519KeyId(publicKey: Uint8Array): string {
  return createHash("sha256").update(publicKey).digest("hex");
}

// The DER prefix of an Ed25519 SubjectPublicKeyInfo (RFC 8410), followed by the 32 raw bytes.
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** The public key as a PEM SubjectPublicKeyInfo, for verifying with openssl or any crypto library. */
export function ed25519PublicKeyPem(publicKey: Uint8Array): string {
  const der = Buffer.concat([SPKI_PREFIX, Buffer.from(publicKey)]).toString("base64");
  return `-----BEGIN PUBLIC KEY-----\n${der}\n-----END PUBLIC KEY-----\n`;
}

function decode32(name: string, value: string): Uint8Array {
  // Standard Base64 or Base64URL; Buffer.from would skip other characters silently.
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
    throw new Error(`${name} must be Base64.`);
  }
  const bytes = Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (bytes.length !== 32) {
    throw new Error(`${name} must decode to exactly 32 bytes.`);
  }
  return new Uint8Array(bytes);
}

/**
 * Parses GW_CA_ED25519_PRIVATE_B64 (the 32-byte seed) and, when set, GW_CA_ED25519_PUBLIC_B64,
 * which must be the private key's public key. Returns null when no private key is set: the
 * features that sign then answer 503. Error messages never include key material.
 */
export function parseEd25519SigningKey(
  privateB64: string | undefined,
  publicB64: string | undefined,
): Ed25519SigningKey | null {
  const privateValue = privateB64?.trim();
  const publicValue = publicB64?.trim();
  if (!privateValue) {
    if (publicValue) {
      throw new Error("GW_CA_ED25519_PUBLIC_B64 is set without GW_CA_ED25519_PRIVATE_B64.");
    }
    return null;
  }

  const secretKey = decode32("GW_CA_ED25519_PRIVATE_B64", privateValue);
  const publicKey = getPublicKey(secretKey);
  if (publicValue && !Buffer.from(decode32("GW_CA_ED25519_PUBLIC_B64", publicValue)).equals(Buffer.from(publicKey))) {
    throw new Error("GW_CA_ED25519_PUBLIC_B64 is not the public key of GW_CA_ED25519_PRIVATE_B64.");
  }
  return Object.freeze({ secretKey, publicKey, keyId: ed25519KeyId(publicKey) });
}
