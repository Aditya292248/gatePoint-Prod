import { createHash, randomBytes } from "crypto";
import { getPublicKey, utils as edUtils, hashes as edHashes } from "@noble/ed25519";
// Set up SHA-512 for @noble/ed25519
edHashes.sha512 = (message) => {
    const hash = createHash('sha512');
    if (Array.isArray(message)) {
        for (const chunk of message) {
            hash.update(chunk);
        }
    }
    else {
        hash.update(message);
    }
    return new Uint8Array(hash.digest());
};
import { fromBase64Url, toBase64Url } from "./utils/base64.js";
export async function generateEd25519KeyPair() {
    const randomPrivateKey = edUtils.randomPrivateKey;
    const privateKey = typeof randomPrivateKey === "function" ? randomPrivateKey() : randomBytes(32);
    const publicKey = await getPublicKey(privateKey);
    return {
        privateKeyB64Url: toBase64Url(privateKey),
        publicKeyB64Url: toBase64Url(publicKey),
    };
}
export function decodePrivateKey(privateKeyB64Url) {
    const privateKey = fromBase64Url(privateKeyB64Url);
    if (privateKey.length !== 32) {
        throw new Error("Ed25519 private key must be 32 bytes.");
    }
    return privateKey;
}
export function decodePublicKey(publicKeyB64Url) {
    const publicKey = fromBase64Url(publicKeyB64Url);
    if (publicKey.length !== 32) {
        throw new Error("Ed25519 public key must be 32 bytes.");
    }
    return publicKey;
}
export async function derivePublicKeyB64Url(privateKeyB64Url) {
    const privateKey = decodePrivateKey(privateKeyB64Url);
    const publicKey = await getPublicKey(privateKey);
    return toBase64Url(publicKey);
}
