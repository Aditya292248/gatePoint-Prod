import { createHash } from "crypto";

/** sha256 (hex) of a UTF-8 string: the stored form of the gateway's high-entropy secrets and states. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** The PKCE S256 code_challenge of a code_verifier (RFC 7636). */
export function pkceChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}
