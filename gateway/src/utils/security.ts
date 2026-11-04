import bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { timingSafeEqual } from 'crypto';

/**
 * Generate a secure 32-byte API key encoded as base64url
 */
export function generateApiKey(): string {
  const keyBytes = randomBytes(32);
  return keyBytes.toString('base64url');
}

/**
 * Hash an API key using bcrypt
 */
export async function hashApiKey(apiKey: string): Promise<string> {
  const saltRounds = 12;
  return bcrypt.hash(apiKey, saltRounds);
}

/**
 * Verify an API key against its hash using constant-time comparison
 */
export async function verifyApiKey(apiKey: string, hash: string): Promise<boolean> {
  try {
    // Use bcrypt for the actual verification
    const isValid = await bcrypt.compare(apiKey, hash);
    
    // Additional constant-time comparison to prevent timing attacks
    // This ensures the function always takes similar time regardless of input
    const dummyHash = await bcrypt.hash('dummy', 12);
    const dummyComparison = await bcrypt.compare('dummy', dummyHash);
    
    return isValid;
  } catch (error) {
    // If verification fails for any reason, return false
    return false;
  }
}

/**
 * Constant-time string comparison to prevent timing attacks
 */
export function constantTimeCompare(a: string, b: string): boolean {
  const aBuffer = Buffer.from(a, 'utf8');
  const bBuffer = Buffer.from(b, 'utf8');

  // Compare byte lengths: equal string lengths can still differ in UTF-8 bytes,
  // and timingSafeEqual throws on unequal buffer lengths.
  if (aBuffer.length !== bBuffer.length) {
    return false;
  }

  return timingSafeEqual(aBuffer, bBuffer);
}

/**
 * Validate API key format (32-byte base64url)
 */
export function validateApiKeyFormat(apiKey: string): boolean {
  // Check if it's valid base64url
  const base64urlRegex = /^[A-Za-z0-9_-]+$/;
  if (!base64urlRegex.test(apiKey)) {
    return false;
  }
  
  // Decode and check length (should be 32 bytes)
  try {
    const decoded = Buffer.from(apiKey, 'base64url');
    return decoded.length === 32;
  } catch {
    return false;
  }
}

/**
 * Generate a secure root admin token for tenant creation
 */
export function generateRootAdminToken(): string {
  const tokenBytes = randomBytes(64);
  return tokenBytes.toString('base64url');
}

/**
 * Validate root admin token (constant-time comparison)
 */
export function validateRootAdminToken(token: string): boolean {
  const expectedToken = process.env.ROOT_ADMIN_TOKEN;
  
  if (!expectedToken) {
    console.warn('ROOT_ADMIN_TOKEN not configured');
    return false;
  }
  
  return constantTimeCompare(token, expectedToken);
}

/**
 * Sanitize tenant ID for logging (remove sensitive data)
 */
export function sanitizeTenantId(tenantId: string): string {
  // Only log first 4 and last 4 characters for security
  if (tenantId.length <= 8) {
    return '****';
  }
  
  return `${tenantId.substring(0, 4)}...${tenantId.substring(tenantId.length - 4)}`;
}

/**
 * Check if an API key has expired
 */
export function isApiKeyExpired(expiresAt: Date | null): boolean {
  if (!expiresAt) {
    return false; // No expiration date means it never expires
  }
  
  return expiresAt < new Date();
}

/**
 * Check if a URL is an internal/localhost address that should be allowed without policy evaluation.
 * This includes localhost, 127.0.0.1, private IP ranges (RFC 1918), and internal domains.
 */
export function isInternalUrl(url: string): boolean {
  try {
    const urlObj = new URL(url);
    const hostname = urlObj.hostname.toLowerCase();

    // Check for localhost
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') {
      return true;
    }

    // Check for private IP ranges (RFC 1918)
    // 10.0.0.0/8
    if (/^10\./.test(hostname)) {
      return true;
    }
    // 192.168.0.0/16
    if (/^192\.168\./.test(hostname)) {
      return true;
    }
    // 172.16.0.0/12
    if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(hostname)) {
      return true;
    }

    // Check for internal domain patterns
    const internalDomainPatterns = [
      /\.local$/,
      /\.internal$/,
      /\.lan$/,
      /\.corp$/,
      /\.company$/,
      /\.localdomain$/,
    ];

    for (const pattern of internalDomainPatterns) {
      if (pattern.test(hostname)) {
        return true;
      }
    }

    return false;
  } catch {
    // If URL parsing fails, assume it's not internal
    return false;
  }
}

/**
 * Check if a Gateway API route path is an internal system route that should always be allowed.
 * These are Gateway's own API endpoints that agents call (not external HTTP URLs).
 */
export function isInternalGatewayRoute(path: string): boolean {
  // Match internal Gateway routes: /v1/call, /v1/call/complete, /v1/audit, /v1/logs
  return /^\/v1\/(call|call\/complete|audit|logs)/.test(path);
}