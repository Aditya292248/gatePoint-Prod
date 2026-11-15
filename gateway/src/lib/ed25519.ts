// Ed25519 setup (noble needs a sha512 implementation) and the key/signature decoding
// helpers for the gateway's CA key (GW_CA_ED25519_*). Nothing imports this since the signed
// agent API was removed; it stays for the planned signed audit-checkpoint export.
// Importing this module installs the sha512 hook, so any module that calls @noble/ed25519's
// sign or verify must import it.
import { createHash } from "crypto";
import { TextEncoder } from "util";
import { hashes as edHashes } from "@noble/ed25519";

import { HttpError } from "./errors";
import { fromBase64Url } from "../utils/base64";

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

function decodeBase64Url(value: string): Buffer {
  return Buffer.from(fromBase64Url(value));
}

const textEncoder = new TextEncoder();

function assertPublicKeyLength(publicKey: Buffer): void {
  if (publicKey.length !== 32) {
    throw new HttpError(400, "invalid_public_key", "Agent public key must decode to exactly 32 bytes.");
  }
}

function assertSignatureLength(signature: Buffer): void {
  if (signature.length !== 64) {
    throw new HttpError(400, "invalid_signature", "Signature must decode to exactly 64 bytes.");
  }
}

function decodeBase64Flexible(value: string): Buffer {
  if (value.includes("-") || value.includes("_")) {
    return Buffer.from(fromBase64Url(value));
  }

  return Buffer.from(value, "base64");
}

export { textEncoder, decodeBase64Url, decodeBase64Flexible, assertPublicKeyLength, assertSignatureLength };
