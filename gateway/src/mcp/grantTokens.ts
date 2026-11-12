// Agent grant tokens: the header credential of the MCP server (Authorization: Bearer gp_agt_...).
//
//   gp_agt_<prefix>_<secret>
//     prefix: 12 lowercase hex characters, unique, stored in clear to find the grant
//     secret: 32 random bytes, base64url (43 characters)
//
// Only sha256(token) is stored. The token is 256 bits of randomness, so a fast hash is enough
// (no bcrypt); the comparison is constant time anyway.
import { createHash, randomBytes, timingSafeEqual } from "crypto";

export const AGENT_GRANT_TOKEN_PREFIX = "gp_agt_";

const TOKEN_PATTERN = /^gp_agt_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

export interface NewAgentGrantToken {
  token: string;
  tokenPrefix: string;
  tokenHash: string;
}

export function hashAgentGrantToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateAgentGrantToken(): NewAgentGrantToken {
  const tokenPrefix = randomBytes(6).toString("hex");
  const token = `${AGENT_GRANT_TOKEN_PREFIX}${tokenPrefix}_${randomBytes(32).toString("base64url")}`;
  return { token, tokenPrefix, tokenHash: hashAgentGrantToken(token) };
}

/** The lookup prefix of a well-formed token, or undefined for anything else. */
export function parseAgentGrantToken(token: string): { tokenPrefix: string } | undefined {
  const match = TOKEN_PATTERN.exec(token);
  return match ? { tokenPrefix: match[1] } : undefined;
}

/** Constant-time check of a presented token against a stored sha256 hex digest. */
export function agentGrantTokenMatches(token: string, storedHash: string): boolean {
  const presented = Buffer.from(hashAgentGrantToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}
