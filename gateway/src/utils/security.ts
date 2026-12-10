import bcrypt from "bcrypt";
import { randomBytes, timingSafeEqual } from "crypto";

export const BCRYPT_COST = 12;

export function generateApiKey(): string {
  const keyBytes = randomBytes(32);
  return keyBytes.toString("base64url");
}

export async function hashApiKey(apiKey: string): Promise<string> {
  return bcrypt.hash(apiKey, BCRYPT_COST);
}

export async function verifyApiKey(apiKey: string, hash: string): Promise<boolean> {
  try {
    const isValid = await bcrypt.compare(apiKey, hash);

    const dummyHash = await bcrypt.hash("dummy", BCRYPT_COST);
    await bcrypt.compare("dummy", dummyHash);

    return isValid;
  } catch {
    return false;
  }
}

export function constantTimeCompare(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a, "utf8");
  const bBuffer = Buffer.from(b, "utf8");

  // Compare byte lengths: equal string lengths can still differ in UTF-8 bytes,
  // and timingSafeEqual throws on unequal buffer lengths.
  if (aBuffer.length !== bBuffer.length) {
    return false;
  }

  return timingSafeEqual(aBuffer, bBuffer);
}

export function validateRootAdminToken(token: string): boolean {
  const expectedToken = process.env.ROOT_ADMIN_TOKEN;

  if (!expectedToken) {
    console.warn("ROOT_ADMIN_TOKEN not configured");
    return false;
  }

  return constantTimeCompare(token, expectedToken);
}

export function sanitizeTenantId(tenantId: string): string {
  if (tenantId.length <= 8) {
    return "****";
  }

  return `${tenantId.substring(0, 4)}...${tenantId.substring(tenantId.length - 4)}`;
}
