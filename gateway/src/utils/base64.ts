/**
 * Enhanced Base64URL utilities with comprehensive validation
 * Prevents injection attacks and ensures proper format
 */

export class Base64ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Base64ValidationError";
  }
}

/**
 * Validates base64url string format
 * @param value - The string to validate
 * @throws Base64ValidationError if invalid
 */
export function validateBase64Url(value: string): void {
  if (typeof value !== "string") {
    throw new Base64ValidationError("Value must be a string");
  }

  if (value.length === 0) {
    throw new Base64ValidationError("Value cannot be empty");
  }

  // Check for valid base64url characters only
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Base64ValidationError("Value contains invalid characters. Only A-Z, a-z, 0-9, _, and - are allowed");
  }

  // Check for padding (base64url should not have padding)
  if (value.includes("=")) {
    throw new Base64ValidationError("Base64URL format does not allow padding characters (=)");
  }

  // Check for reasonable length bounds
  if (value.length > 1024) {
    throw new Base64ValidationError("Value is too long (max 1024 characters)");
  }

  // Check for minimum length based on expected content
  if (value.length < 4) {
    throw new Base64ValidationError("Value is too short (min 4 characters)");
  }

  // Additional security checks
  if (value.includes("\0")) {
    throw new Base64ValidationError("Value cannot contain null bytes");
  }

  if (value.includes("..") || value.includes("\\")) {
    throw new Base64ValidationError("Value cannot contain path traversal patterns");
  }
}

/**
 * Converts Uint8Array or Buffer to base64url string
 * @param value - The data to convert
 * @returns Base64URL encoded string
 */
export function toBase64Url(value: Uint8Array | Buffer): string {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buffer.toString("base64url");
}

/**
 * Converts base64url string to Uint8Array with validation
 * @param value - The base64url string to convert
 * @returns Decoded Uint8Array
 * @throws Base64ValidationError if invalid format
 */
export function fromBase64Url(value: string): Uint8Array {
  validateBase64Url(value);

  try {
    return Buffer.from(value, "base64url");
  } catch (error) {
    throw new Base64ValidationError(
      `Failed to decode base64url: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
}

/**
 * Safely decodes base64url with size validation
 * @param value - The base64url string to convert
 * @param maxDecodedSize - Maximum allowed decoded size in bytes
 * @returns Decoded Uint8Array
 * @throws Base64ValidationError if invalid format or too large
 */
export function fromBase64UrlSafe(value: string, maxDecodedSize: number = 1024): Uint8Array {
  validateBase64Url(value);

  try {
    const decoded = Buffer.from(value, "base64url");

    if (decoded.length > maxDecodedSize) {
      throw new Base64ValidationError(`Decoded data is too large (${decoded.length} bytes, max ${maxDecodedSize})`);
    }

    return decoded;
  } catch (error) {
    if (error instanceof Base64ValidationError) {
      throw error;
    }
    throw new Base64ValidationError(
      `Failed to decode base64url: ${error instanceof Error ? error.message : "Unknown error"}`,
    );
  }
}
