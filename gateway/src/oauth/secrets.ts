// Opaque OAuth credentials of the gateway's authorization server, and their storage form.
//
//   access token   gp_oat_<43 base64url chars>   1 hour
//   refresh token  gp_ort_<43 base64url chars>   30 days, rotated on every use
//   auth code      <43 base64url chars>          5 minutes, one use
//   client secret  <64 hex chars>                DCR clients with client_secret_post
//
// Each carries 256 random bits, so sha256 is enough to store them (no slow hash); only the
// hash reaches the database. The prefixes let the /mcp verifier skip tokens that are not
// OAuth access tokens without a database lookup, and make a leaked token recognizable.
import { createHash, randomBytes, timingSafeEqual } from "crypto";

export const ACCESS_TOKEN_PREFIX = "gp_oat_";
export const REFRESH_TOKEN_PREFIX = "gp_ort_";

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const AUTH_CODE_TTL_SECONDS = 5 * 60;
/** How long a pending /authorize request waits on the consent screen (sign-in and Connect Gmail included). */
export const AUTHORIZATION_REQUEST_TTL_SECONDS = 15 * 60;

const ACCESS_TOKEN_PATTERN = /^gp_oat_[A-Za-z0-9_-]{43}$/;
const REFRESH_TOKEN_PATTERN = /^gp_ort_[A-Za-z0-9_-]{43}$/;

const random = () => randomBytes(32).toString("base64url");

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Constant-time check of a presented secret against a stored sha256 hex digest. */
export function matchesHash(presented: string, storedHash: string): boolean {
  const a = Buffer.from(sha256Hex(presented), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const generateAccessToken = () => `${ACCESS_TOKEN_PREFIX}${random()}`;
export const generateRefreshToken = () => `${REFRESH_TOKEN_PREFIX}${random()}`;
export const generateAuthCode = random;
export const generateAuthorizationRequestId = random;
export const generateTokenFamilyId = random;

export const isAccessTokenFormat = (token: string) => ACCESS_TOKEN_PATTERN.test(token);
export const isRefreshTokenFormat = (token: string) => REFRESH_TOKEN_PATTERN.test(token);

export const secondsFromNow = (seconds: number, now = Date.now()) => new Date(now + seconds * 1000);
