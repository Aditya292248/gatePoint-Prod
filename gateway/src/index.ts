import express, { NextFunction, Request, Response as ExpressResponse } from "express";
import { createHash, randomBytes } from "crypto";
import { TextEncoder } from "util";
import jwt from "jsonwebtoken";
import { sign as signEd25519, verify as verifyEd25519, hashes as edHashes } from "@noble/ed25519";
import { canonicalize } from "json-canonicalize";
import { Prisma, ToolCallStatus } from "@prisma/client";
import { z, ZodError } from "zod";

import { env, port } from "./env";
import { prisma } from "./prisma";
import { 
  generateApiKey, 
  hashApiKey, 
  validateRootAdminToken,
  sanitizeTenantId,
  verifyApiKey,
  validateApiKeyFormat,
  isApiKeyExpired
} from "./utils/security";
import { toBase64Url, fromBase64Url, Base64ValidationError } from "./utils/base64";
import {
  logAuditEvent,
  logAuditEventAsync,
  extractAuditContext,
  AUDIT_EVENTS
} from "./services/auditLog";
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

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

const TOKEN_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const SIGNATURE_TTL_MS = 5 * 60 * 1000;

type AsyncHandler = (req: Request, res: ExpressResponse, next: NextFunction) => Promise<void>;

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: ExpressResponse, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

function decodeBase64Url(value: string): Buffer {
  return Buffer.from(fromBase64Url(value));
}

const registerAgentSchema = z.object({
  tenant_id: z.string()
    .min(3, "Tenant ID must be at least 3 characters")
    .max(128, "Tenant ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Tenant ID cannot contain path traversal patterns or null bytes"
    }),
  agent_id: z.string()
    .min(3, "Agent ID must be at least 3 characters")
    .max(128, "Agent ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Agent ID cannot contain path traversal patterns or null bytes"
    }),
  agent_pubkey_b64url: z.string()
    .min(1, "Agent public key is required")
    .regex(/^[A-Za-z0-9_-]+$/, "Agent public key must be valid base64url format (no padding)")
    .refine((val) => val.length >= 32 && val.length <= 256, {
      message: "Agent public key must be between 32 and 256 characters"
    }),
}).strict("Unknown fields are not allowed");

const challengeSchema = z.object({
  tenant_id: z.string()
    .min(3, "Tenant ID must be at least 3 characters")
    .max(128, "Tenant ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Tenant ID cannot contain path traversal patterns or null bytes"
    }),
  agent_id: z.string()
    .min(3, "Agent ID must be at least 3 characters")
    .max(128, "Agent ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Agent ID cannot contain path traversal patterns or null bytes"
    }),
}).strict("Unknown fields are not allowed");

const verifySchema = z.object({
  tenant_id: z.string()
    .min(3, "Tenant ID must be at least 3 characters")
    .max(128, "Tenant ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Tenant ID cannot contain path traversal patterns or null bytes"
    }),
  agent_id: z.string()
    .min(3, "Agent ID must be at least 3 characters")
    .max(128, "Agent ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Agent ID cannot contain path traversal patterns or null bytes"
    }),
  ts: z.string()
    .min(1, "Timestamp is required")
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?$/, "Timestamp must be in ISO 8601 format"),
  nonce: z.string()
    .min(32, "Nonce must be at least 32 characters")
    .max(128, "Nonce must be at most 128 characters")
    .regex(/^[A-Za-z0-9_-]+$/, "Nonce must be valid base64url format"),
  sig_b64: z.string()
    .min(64, "Signature must be at least 64 characters")
    .max(256, "Signature must be at most 256 characters")
    .regex(/^[A-Za-z0-9_-]+$/, "Signature must be valid base64url format"),
}).strict("Unknown fields are not allowed");

const certificateRequestSchema = z.object({
  subject_pubkey_b64url: z.string()
    .min(32, "Subject public key must be at least 32 characters")
    .max(256, "Subject public key must be at most 256 characters")
    .regex(/^[A-Za-z0-9_-]+$/, "Subject public key must be valid base64url format (no padding)"),
  expires_in_seconds: z
    .number({ coerce: true })
    .int()
    .min(60)
    .max(24 * 60 * 60)
    .optional(),
}).strict("Unknown fields are not allowed");

const agentCertificateSchema = z
  .object({
    tenant_id: z.string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/, "tenant_id must contain only alphanumeric characters, underscores, and hyphens"),
    agent_id: z.string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/, "agent_id must contain only alphanumeric characters, underscores, and hyphens"),
    token_nonce: z.string().min(8).max(256),
    issued_at: z.string().datetime(),
    expires_at: z.string().datetime(),
    subject_pubkey_b64url: z
      .string()
      .min(32)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/, "subject_pubkey_b64url must be valid base64url format"),
    issuer_pubkey_b64url: z
      .string()
      .min(32)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/, "issuer_pubkey_b64url must be valid base64url format"),
  })
  .strict("Unknown fields are not allowed");

const toolCallSchema = z.object({
  tenant_id: z.string()
    .min(3, "Tenant ID must be at least 3 characters")
    .max(128, "Tenant ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Tenant ID cannot contain path traversal patterns or null bytes"
    }),
  agent_id: z.string()
    .min(3, "Agent ID must be at least 3 characters")
    .max(128, "Agent ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Agent ID cannot contain path traversal patterns or null bytes"
    }),
  tool_id: z.string()
    .min(1, "Tool ID is required")
    .max(128, "Tool ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tool ID must contain only alphanumeric characters, underscores, and hyphens"),
  args: z.unknown(),
  meta: z.record(z.unknown()).optional(),
  intent: z.string().max(512).optional(),
  certificate: agentCertificateSchema,
  certificate_signature_b64url: z
    .string()
    .min(64)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/, "Certificate signature must be valid base64url format"),
}).strict("Unknown fields are not allowed");

const httpCallArgsSchema = z
  .object({
    url: z
      .string()
      .url("url must be a valid http or https URL")
      .refine((value) => {
        try {
          const { protocol } = new URL(value);
          return protocol === "https:" || protocol === "http:";
        } catch {
          return false;
        }
      }, "url must use the http or https scheme"),
    method: z.enum(HTTP_METHODS).optional(),
    headers: z.record(z.string()).optional(),
    payload: z.unknown().optional(),
    timeout_ms: z
      .number({ coerce: true })
      .int()
      .min(1_000)
      .max(60_000)
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const createTenantSchema = z.object({
  tenant_id: z.string()
    .min(3, "Tenant ID must be at least 3 characters")
    .max(128, "Tenant ID must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
    .refine((val) => !val.includes('..') && !val.includes('\\') && !val.includes('\0'), {
      message: "Tenant ID cannot contain path traversal patterns or null bytes"
    }),
  name: z.string()
    .min(1, "Tenant name is required")
    .max(256, "Tenant name must be at most 256 characters")
    .refine((val) => !val.includes('\0'), {
      message: "Tenant name cannot contain null bytes"
    }),
  api_key_name: z.string()
    .min(1, "API key name must be at least 1 character")
    .max(128, "API key name must be at most 128 characters")
    .regex(/^[a-zA-Z0-9_-]+$/, "API key name must contain only alphanumeric characters, underscores, and hyphens")
    .optional(),
  expires_in_days: z.number()
    .int()
    .min(1)
    .max(365)
    .optional(),
}).strict("Unknown fields are not allowed");

const revokeKeySchema = z.object({
  reason: z.string()
    .min(1, "Revocation reason is required")
    .max(512, "Revocation reason must be at most 512 characters")
    .refine((val) => !val.includes('\0'), {
      message: "Revocation reason cannot contain null bytes"
    }),
}).strict("Unknown fields are not allowed");

const auditLogsQuerySchema = z.object({
  tenantId: z.string().min(1).max(128).optional(),
  agentId: z.string().min(1).max(128).optional(),
  eventType: z.string().min(1).max(128).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  offset: z.coerce.number().int().min(0).default(0),
}).strict("Unknown fields are not allowed");

const textEncoder = new TextEncoder();

function encodeAuthMessage(payload: z.infer<typeof verifySchema>): Uint8Array {
  const message = JSON.stringify({
    tenant_id: payload.tenant_id,
    agent_id: payload.agent_id,
    nonce: payload.nonce,
    ts: payload.ts,
  });

  return textEncoder.encode(message);
}

function assertPublicKeyLength(publicKey: Buffer): void {
  if (publicKey.length !== 32) {
    throw new HttpError(
      400,
      "invalid_public_key",
      "Agent public key must decode to exactly 32 bytes.",
    );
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

function normalizeRequestHeaders(headers?: Record<string, string>): Record<string, string> {
  if (!headers) {
    return {};
  }

  const normalized: Record<string, string> = {};

  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.trim();

    if (!key) {
      throw new HttpError(400, "invalid_header", "Header names cannot be empty.");
    }

    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(key)) {
      throw new HttpError(400, "invalid_header", `Header "${rawKey}" contains invalid characters.`);
    }

    const value = String(rawValue);

    if (/[\r\n]/.test(value)) {
      throw new HttpError(400, "invalid_header", `Header "${rawKey}" contains invalid characters in the value.`);
    }

    normalized[key] = value;
  }

  return normalized;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();

  return Object.keys(headers).some((key) => key.toLowerCase() === target);
}

function serializePayload(payload: unknown, headers: Record<string, string>): BodyInit | undefined {
  if (payload === undefined) {
    return undefined;
  }

  if (payload === null) {
    if (!hasHeader(headers, "content-type")) {
      headers["content-type"] = "application/json";
    }

    return "null";
  }

  if (typeof payload === "string") {
    return payload;
  }

  if (typeof payload === "number" || typeof payload === "boolean") {
    return String(payload);
  }

  if (typeof payload === "object") {
    if (!hasHeader(headers, "content-type")) {
      headers["content-type"] = "application/json";
    }

    try {
      return JSON.stringify(payload);
    } catch {
      throw new HttpError(400, "invalid_payload", "Payload must be JSON-serializable.");
    }
  }

  throw new HttpError(400, "invalid_payload", "Unsupported payload type provided.");
}

function serializeResponseHeaders(headers: globalThis.Headers): Record<string, string> {
  const record: Record<string, string> = {};

  headers.forEach((value, key) => {
    record[key] = value;
  });

  return record;
}

async function readResponseBody(response: globalThis.Response): Promise<{ body: unknown; encoding: "json" | "text" | "base64" }> {
  const contentType = response.headers.get("content-type") ?? "";
  const buffer = Buffer.from(await response.arrayBuffer());

  if (buffer.length === 0) {
    return { body: null, encoding: contentType.includes("json") ? "json" : "text" };
  }

  const text = buffer.toString("utf-8");

  if (contentType.includes("json")) {
    try {
      return { body: JSON.parse(text), encoding: "json" };
    } catch {
      return { body: text, encoding: "text" };
    }
  }

  if (contentType.startsWith("text/") || contentType.includes("charset")) {
    return { body: text, encoding: "text" };
  }

  return { body: buffer.toString("base64"), encoding: "base64" };
}

const app = express();

app.use(
  express.json({
    limit: '10kb', // Prevent resource exhaustion
    verify: (req: Request, _res: ExpressResponse, buf: Buffer) => {
      if (buf.length > 0) {
        req.rawBody = buf.toString("utf8");
      }
    },
  }),
);

app.get("/health", (_req: Request, res: ExpressResponse) => {
  res.json({ status: "ok" });
});

app.post(
  "/v1/tenants",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const payload = createTenantSchema.parse(req.body);

    // Check if tenant already exists
    const existingTenant = await prisma.tenant.findUnique({
      where: { id: payload.tenant_id }
    });

    if (existingTenant) {
      throw new HttpError(409, "tenant_exists", "Tenant with this ID already exists.");
    }

    // Generate API key
    const apiKey = generateApiKey();
    const keyHash = await hashApiKey(apiKey);

    // Calculate expiration date if provided
    const expiresAt = payload.expires_in_days 
      ? new Date(Date.now() + payload.expires_in_days * 24 * 60 * 60 * 1000)
      : null;

    // Create tenant and API key in transaction
    await prisma.$transaction(async (tx) => {
      // Create tenant
      await tx.tenant.create({
        data: {
          id: payload.tenant_id,
          name: payload.name,
          // Create API key in the same transaction
          apiKey: {
            create: {
              keyHash,
              name: payload.api_key_name || "Default API Key",
              expiresAt,
              isActive: true
            }
          }
        }
      });
    });

    // Log tenant creation for audit
    console.info('Tenant created:', {
      tenantId: sanitizeTenantId(payload.tenant_id),
      name: payload.name,
      hasApiKey: true,
      expiresAt: expiresAt?.toISOString(),
      timestamp: new Date().toISOString()
    });

    res.status(201).json({
      tenant_id: payload.tenant_id,
      api_key: apiKey, // Only returned once during creation
      expires_at: expiresAt?.toISOString() || null
    });
  })
);

function authenticateRootAdmin(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const adminToken = req.header("x-root-admin-token");

  if (!adminToken) {
    next(new HttpError(401, "unauthorized", "Missing X-Root-Admin-Token header."));
    return;
  }

  if (!validateRootAdminToken(adminToken)) {
    next(new HttpError(401, "unauthorized", "Invalid root admin token."));
    return;
  }

  next();
}

function authenticateTenantApiKey(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const apiKey = req.header("x-tenant-api-key");

  if (!apiKey) {
    next(new HttpError(401, "unauthorized", "Missing X-Tenant-Api-Key header."));
    return;
  }

  // Validate API key format
  if (!validateApiKeyFormat(apiKey)) {
    next(new HttpError(401, "unauthorized", "Invalid API key format."));
    return;
  }

  // Get tenant_id from request body
  const body = req.body as { tenant_id?: string };
  const tenantId = body?.tenant_id;

  if (!tenantId) {
    next(new HttpError(400, "bad_request", "tenant_id is required in request body."));
    return;
  }

  // Verify API key against database
  void verifyTenantApiKey(apiKey, tenantId, req, next);
}

async function verifyTenantApiKey(apiKey: string, tenantId: string, req: Request, next: NextFunction): Promise<void> {
  const auditContext = extractAuditContext(req);
  
  try {
    // Find tenant API key (one-to-one relationship)
    const tenantApiKey = await prisma.tenantApiKey.findUnique({
      where: {
        tenantId
      },
      include: {
        tenant: true
      }
    });

    if (!tenantApiKey) {
      // Log tenant auth failure
      logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
        tenantId,
        success: false,
        errorCode: "no_api_key_found",
        metadata: {
          apiKeyLength: apiKey.length,
        },
      }, auditContext);

      next(new HttpError(401, "unauthorized", "No API key found for tenant."));
      return;
    }

    if (!tenantApiKey.isActive) {
      // Log tenant auth failure
      logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
        tenantId,
        success: false,
        errorCode: "api_key_disabled",
        metadata: {
          apiKeyLength: apiKey.length,
        },
      }, auditContext);

      next(new HttpError(401, "unauthorized", "API key is disabled."));
      return;
    }

    // Check if API key has expired
    if (isApiKeyExpired(tenantApiKey.expiresAt)) {
      // Log tenant auth failure
      logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
        tenantId,
        success: false,
        errorCode: "api_key_expired",
        metadata: {
          apiKeyLength: apiKey.length,
          expiresAt: tenantApiKey.expiresAt?.toISOString(),
        },
      }, auditContext);

      next(new HttpError(401, "unauthorized", "API key has expired."));
      return;
    }

    // Verify API key hash
    const isValidKey = await verifyApiKey(apiKey, tenantApiKey.keyHash);

    if (!isValidKey) {
      // Log tenant auth failure
      logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
        tenantId,
        success: false,
        errorCode: "invalid_api_key",
        metadata: {
          apiKeyLength: apiKey.length,
        },
      }, auditContext);

      next(new HttpError(401, "unauthorized", "Invalid API key."));
      return;
    }

    // Update last used timestamp
    await prisma.tenantApiKey.update({
      where: { id: tenantApiKey.id },
      data: { lastUsedAt: new Date() }
    });

    // Log successful tenant auth
    logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_SUCCESS, {
      tenantId,
      success: true,
      metadata: {
        apiKeyLength: apiKey.length,
        lastUsedAt: new Date().toISOString(),
      },
    }, auditContext);

    // Add tenant info to request for later use
    req.tenant = {
      id: tenantId,
      name: tenantApiKey.tenant.name
    };

    next();
  } catch (error) {
    // Log tenant auth failure
    logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
      tenantId,
      success: false,
      errorCode: "internal_error",
      metadata: {
        apiKeyLength: apiKey.length,
        errorMessage: error instanceof Error ? error.message : String(error),
      },
    }, auditContext);

    console.error('Error verifying tenant API key:', error);
    next(new HttpError(500, "internal_server_error", "Failed to verify API key."));
  }
}

function authenticateAgent(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const authorization = req.header("authorization");

  if (!authorization) {
    next(new HttpError(401, "unauthorized", "Missing Authorization header."));
    return;
  }

  const [scheme, token] = authorization.split(" ");

  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) {
    next(new HttpError(401, "unauthorized", "Authorization header must be a Bearer token."));
    return;
  }

  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload & {
      sub?: string;
      tenant_id?: string;
      nonce?: string;
    };

    if (!payload.sub || !payload.tenant_id || !payload.nonce) {
      throw new HttpError(401, "unauthorized", "Token payload missing required claims.");
    }

    req.auth = {
      agentId: payload.sub,
      tenantId: payload.tenant_id,
      tokenNonce: payload.nonce,
    };
  } catch (error) {
    if (error instanceof HttpError) {
      next(error);
      return;
    }

    next(new HttpError(401, "unauthorized", "Invalid or expired access token."));
    return;
  }

  next();
}

function normalizeQuery(query: Request["query"]): Record<string, unknown> | undefined {
  const entries = Object.entries(query ?? {});

  if (entries.length === 0) {
    return undefined;
  }

  return entries.reduce<Record<string, unknown>>((acc, [key, value]) => {
    acc[key] = value;
    return acc;
  }, {});
}

const enforceSignedRequest: AsyncHandler = async (req, _res, next) => {
  if (!req.auth) {
    throw new HttpError(500, "internal_server_error", "Request missing authentication context.");
  }

  const dateHeader = req.header("x-conduit-date");
  const nonceHeader = req.header("x-conduit-nonce");
  const signatureHeader = req.header("x-conduit-signature");
  const algHeader = req.header("x-conduit-alg");

  if (!dateHeader || !nonceHeader || !signatureHeader || !algHeader) {
    throw new HttpError(400, "missing_signature_headers", "Required signature headers were not provided.");
  }

  if (algHeader !== "Ed25519") {
    throw new HttpError(400, "unsupported_algorithm", "Only Ed25519 signatures are supported.");
  }

  const requestTimestamp = new Date(dateHeader);

  if (Number.isNaN(requestTimestamp.getTime())) {
    throw new HttpError(400, "invalid_signature_timestamp", "X-Conduit-Date must be an ISO 8601 timestamp.");
  }

  const now = Date.now();

  if (Math.abs(now - requestTimestamp.getTime()) > SIGNATURE_TTL_MS) {
    throw new HttpError(400, "signature_timestamp_out_of_range", "Signature timestamp is outside the allowed window.");
  }

  const signature = decodeBase64Url(signatureHeader);
  assertSignatureLength(signature);

  const agent = await prisma.agent.findUnique({
    where: { id: req.auth.agentId },
    include: { keys: { orderBy: { createdAt: "desc" } } },
  });

  if (!agent || agent.tenantId !== req.auth.tenantId) {
    throw new HttpError(401, "agent_not_authorized", "Agent is not registered for tenant.");
  }

  if (agent.keys.length === 0) {
    throw new HttpError(400, "agent_missing_key", "Agent does not have any registered keys.");
  }

  const latestKey = agent.keys[0];
  
  // Check if the key is revoked
  if (latestKey.revokedAt) {
    throw new HttpError(401, "key_revoked", `Agent key was revoked at ${latestKey.revokedAt.toISOString()}. Reason: ${latestKey.revokedReason || 'No reason provided'}`);
  }
  
  const publicKey = decodeBase64Url(latestKey.pubkeyB64url);
  assertPublicKeyLength(publicKey);

  const [path] = req.originalUrl.split("?");
  const canonicalPayload = canonicalize({
    tenant_id: req.auth.tenantId,
    agent_id: req.auth.agentId,
    method: req.method.toUpperCase(),
    path,
    query: normalizeQuery(req.query),
    headers: {
      "x-conduit-date": dateHeader,
      "x-conduit-nonce": nonceHeader,
      "x-conduit-alg": algHeader,
    },
    body: typeof req.body === "undefined" ? null : req.body,
  });

  const payloadBytes = textEncoder.encode(canonicalPayload);
  const signatureValid = await verifyEd25519(signature, payloadBytes, publicKey);

  if (!signatureValid) {
    throw new HttpError(401, "signature_invalid", "Signature validation failed.");
  }

  req.agentPublicKeyB64Url = latestKey.pubkeyB64url;

  try {
    await prisma.requestNonce.create({
      data: {
        nonce: nonceHeader,
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, "replay_detected", "The provided request nonce has already been used.");
    }

    throw error;
  }

  next();
};

app.post(
  "/v1/agents/register",
  authenticateTenantApiKey,
  asyncHandler(async (req, res) => {
    const payload = registerAgentSchema.parse(req.body);
    const auditContext = extractAuditContext(req);

    // Log registration attempt
    logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_ATTEMPT, {
      tenantId: payload.tenant_id,
      agentId: payload.agent_id,
      success: false, // Will be updated on success
      metadata: {
        publicKeyLength: payload.agent_pubkey_b64url.length,
        hasExistingAgent: false, // Will be updated below
      },
    }, auditContext);

    try {
      const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
      assertPublicKeyLength(decodedKey);
    } catch (error) {
      const errorCode = error instanceof Base64ValidationError ? "invalid_public_key_format" : "invalid_public_key";
      
      // Log registration failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_FAILURE, {
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
        success: false,
        errorCode,
        metadata: {
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      }, auditContext);

      if (error instanceof Base64ValidationError) {
        throw new HttpError(400, "invalid_public_key_format", error.message);
      }
      throw error;
    }

    const existingAgent = await prisma.agent.findUnique({
      where: { id: payload.agent_id },
    });

    if (existingAgent && existingAgent.tenantId !== payload.tenant_id) {
      // Log registration failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_FAILURE, {
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
        success: false,
        errorCode: "agent_tenant_conflict",
        metadata: {
          existingTenantId: existingAgent.tenantId,
        },
      }, auditContext);

      throw new HttpError(
        409,
        "agent_tenant_conflict",
        "Agent already registered under a different tenant.",
      );
    }

    let createdKey = false;
    let createdAgent = false;

    try {
      await prisma.$transaction(async (tx) => {
        // Tenant must already exist (verified by API key authentication)
        if (!existingAgent) {
          createdAgent = true;
          await tx.agent.create({
            data: {
              id: payload.agent_id,
              tenantId: payload.tenant_id,
              name: payload.agent_id,
            },
          });
        }

        const existingKey = await tx.agentKey.findFirst({
          where: {
            agentId: payload.agent_id,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        if (!existingKey) {
          createdKey = true;
          await tx.agentKey.create({
            data: {
              agentId: payload.agent_id,
              pubkeyB64url: payload.agent_pubkey_b64url,
            },
          });
        }
      });

      // Log successful registration
      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_SUCCESS, {
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
        success: true,
        metadata: {
          createdAgent,
          createdKey,
          publicKeyLength: payload.agent_pubkey_b64url.length,
        },
      }, auditContext);

      // Log key addition if a new key was created
      if (createdKey) {
        logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_ADD, {
          tenantId: payload.tenant_id,
          agentId: payload.agent_id,
          success: true,
          metadata: {
            publicKeyLength: payload.agent_pubkey_b64url.length,
          },
        }, auditContext);
      }

    } catch (error) {
      const errorCode = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" 
        ? "public_key_conflict" 
        : "database_error";

      // Log registration failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_FAILURE, {
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
        success: false,
        errorCode,
        metadata: {
          errorMessage: error instanceof Error ? error.message : String(error),
          prismaErrorCode: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined,
        },
      }, auditContext);

      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "public_key_conflict", "Public key is already registered.");
      }

      throw error;
    }

    res.status(createdKey ? 201 : 200).json({ agent_id: payload.agent_id });
  }),
);

app.post(
  "/v1/auth/challenge",
  asyncHandler(async (req, res) => {
    const payload = challengeSchema.parse(req.body);

    const agent = await prisma.agent.findUnique({ where: { id: payload.agent_id } });

    if (!agent || agent.tenantId !== payload.tenant_id) {
      throw new HttpError(404, "agent_not_found", "Agent not found for tenant.");
    }

    const nonce = toBase64Url(randomBytes(32));
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);

    await prisma.nonce.create({
      data: {
        nonce,
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
      },
    });

    res.json({ nonce, expires_at: expiresAt.toISOString() });
  }),
);

app.post(
  "/v1/auth/verify",
  asyncHandler(async (req, res) => {
    const payload = verifySchema.parse(req.body);

    const agent = await prisma.agent.findUnique({
      where: { id: payload.agent_id },
      include: { keys: { orderBy: { createdAt: "desc" } } },
    });

    if (!agent || agent.tenantId !== payload.tenant_id) {
      throw new HttpError(401, "agent_not_authorized", "Agent is not registered for tenant.");
    }

    if (agent.keys.length === 0) {
      throw new HttpError(400, "agent_missing_key", "Agent does not have any registered keys.");
    }

    const nonceRecord = await prisma.nonce.findUnique({ where: { nonce: payload.nonce } });

    if (!nonceRecord || nonceRecord.agentId !== payload.agent_id || nonceRecord.tenantId !== payload.tenant_id) {
      throw new HttpError(400, "invalid_nonce", "Nonce is not valid for the provided agent and tenant.");
    }

    if (nonceRecord.usedAt) {
      throw new HttpError(409, "nonce_used", "Nonce has already been used.");
    }

    const now = Date.now();
    const nonceCreatedAt = nonceRecord.createdAt.getTime();
    if (now - nonceCreatedAt > CHALLENGE_TTL_MS) {
      throw new HttpError(400, "nonce_expired", "Nonce has expired.");
    }

    const timestamp = new Date(payload.ts);
    if (Number.isNaN(timestamp.getTime())) {
      throw new HttpError(400, "invalid_timestamp", "Timestamp must be an ISO 8601 string.");
    }

    if (Math.abs(now - timestamp.getTime()) > CHALLENGE_TTL_MS) {
      throw new HttpError(400, "timestamp_out_of_range", "Timestamp is outside the allowed window.");
    }

    const signature = decodeBase64Url(payload.sig_b64);
    assertSignatureLength(signature);

    const latestKey = agent.keys[0];
    
    // Check if the key is revoked
    if (latestKey.revokedAt) {
      throw new HttpError(401, "key_revoked", `Agent key was revoked at ${latestKey.revokedAt.toISOString()}. Reason: ${latestKey.revokedReason || 'No reason provided'}`);
    }
    
    const publicKey = decodeBase64Url(latestKey.pubkeyB64url);
    assertPublicKeyLength(publicKey);

    const message = encodeAuthMessage(payload);
    const signatureValid = await verifyEd25519(signature, message, publicKey);

    if (!signatureValid) {
      throw new HttpError(401, "signature_invalid", "Signature validation failed.");
    }

    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    const token = jwt.sign(
      {
        sub: payload.agent_id,
        tenant_id: payload.tenant_id,
        nonce: payload.nonce,
      },
      env.JWT_SECRET,
      { expiresIn: Math.floor(TOKEN_TTL_MS / 1000) },
    );

    await prisma.nonce.update({
      where: { nonce: payload.nonce },
      data: { usedAt: new Date() },
    });

    res.json({ access_token: token, token_type: "Bearer", expires_at: expiresAt.toISOString() });
  }),
);

app.post(
  "/v1/auth/certificate",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    if (!env.GW_CA_ED25519_PRIVATE_B64 || !env.GW_CA_ED25519_PUBLIC_B64) {
      throw new HttpError(503, "certificate_unavailable", "Gateway certificate authority is not configured.");
    }

    const payload = certificateRequestSchema.parse(req.body);
    const expiresInSeconds = payload.expires_in_seconds ?? 15 * 60;

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + expiresInSeconds * 1000);

    const certificate = {
      tenant_id: req.auth.tenantId,
      agent_id: req.auth.agentId,
      token_nonce: req.auth.tokenNonce,
      issued_at: issuedAt.toISOString(),
      expires_at: expiresAt.toISOString(),
      subject_pubkey_b64url: payload.subject_pubkey_b64url,
      issuer_pubkey_b64url: toBase64Url(decodeBase64Flexible(env.GW_CA_ED25519_PUBLIC_B64)),
    } as const;

    const canonicalCertificate = canonicalize(certificate);
    const certificateBytes = textEncoder.encode(canonicalCertificate);
    const caPrivateKey = decodeBase64Flexible(env.GW_CA_ED25519_PRIVATE_B64);

    if (caPrivateKey.length !== 32) {
      throw new HttpError(500, "certificate_authority_invalid", "Gateway CA private key must be 32 bytes.");
    }

    const signature = await signEd25519(certificateBytes, caPrivateKey);

    res.json({
      certificate,
      signature_b64url: toBase64Url(Buffer.from(signature)),
    });
  }),
);

app.post(
  "/v1/call",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const payload = toolCallSchema.parse(req.body);

    if (payload.tenant_id !== req.auth.tenantId || payload.agent_id !== req.auth.agentId) {
      throw new HttpError(400, "identity_mismatch", "Body tenant/agent identifiers must match the authenticated agent.");
    }

    if (!env.GW_CA_ED25519_PUBLIC_B64) {
      throw new HttpError(503, "certificate_unavailable", "Gateway certificate authority is not configured.");
    }

    const caPublicKey = decodeBase64Flexible(env.GW_CA_ED25519_PUBLIC_B64);
    assertPublicKeyLength(caPublicKey);

    const expectedIssuer = toBase64Url(caPublicKey);

    if (payload.certificate.issuer_pubkey_b64url !== expectedIssuer) {
      throw new HttpError(401, "certificate_issuer_mismatch", "Certificate was not issued by this gateway.");
    }

    const certificateSignature = decodeBase64Url(payload.certificate_signature_b64url);
    assertSignatureLength(certificateSignature);

    const canonicalCertificate = canonicalize(payload.certificate);
    const certificateBytes = textEncoder.encode(canonicalCertificate);
    const certificateValid = await verifyEd25519(certificateSignature, certificateBytes, caPublicKey);

    if (!certificateValid) {
      throw new HttpError(401, "certificate_invalid", "Certificate signature verification failed.");
    }

    if (
      payload.certificate.tenant_id !== req.auth.tenantId ||
      payload.certificate.agent_id !== req.auth.agentId
    ) {
      throw new HttpError(401, "certificate_identity_mismatch", "Certificate identity does not match authenticated agent.");
    }

    if (payload.certificate.token_nonce !== req.auth.tokenNonce) {
      throw new HttpError(401, "certificate_nonce_mismatch", "Certificate token nonce does not match access token.");
    }

    if (
      req.agentPublicKeyB64Url &&
      payload.certificate.subject_pubkey_b64url !== req.agentPublicKeyB64Url
    ) {
      throw new HttpError(401, "certificate_subject_mismatch", "Certificate subject key is not the active agent key.");
    }

    const issuedAt = new Date(payload.certificate.issued_at);
    const expiresAt = new Date(payload.certificate.expires_at);

    if (Number.isNaN(issuedAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
      throw new HttpError(400, "certificate_invalid", "Certificate timestamps must be ISO 8601 strings.");
    }

    const now = Date.now();

    if (issuedAt.getTime() - now > 60_000) {
      throw new HttpError(401, "certificate_not_yet_valid", "Certificate is not yet valid.");
    }

    if (expiresAt.getTime() <= now) {
      throw new HttpError(401, "certificate_expired", "Certificate has expired and must be renewed.");
    }

    const httpArgs = httpCallArgsSchema.parse(payload.args);
    const requestHeaders = normalizeRequestHeaders(httpArgs.headers);
    const body = serializePayload(httpArgs.payload, requestHeaders);
    const method = httpArgs.method ?? "GET";
    const timeoutMs = httpArgs.timeout_ms ?? DEFAULT_HTTP_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    const storedArgs = {
      url: httpArgs.url,
      method,
      headers: requestHeaders,
      payload: (httpArgs.payload ?? null) as Prisma.JsonValue,
      timeout_ms: timeoutMs,
    } satisfies Prisma.JsonObject;

    const toolCallRecord = await prisma.toolCall.create({
      data: {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        toolId: payload.tool_id,
        intent: payload.intent ?? null,
        args: storedArgs,
        meta:
          payload.meta !== undefined
            ? (payload.meta as Prisma.InputJsonValue)
            : Prisma.DbNull,
      },
    });

    let durationMs: number | undefined;

    try {
      let upstreamResponse: globalThis.Response;

      try {
        upstreamResponse = await fetch(httpArgs.url, {
          method,
          headers: requestHeaders,
          body,
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof HttpError) {
          throw error;
        }

        if (error instanceof DOMException && error.name === "AbortError") {
          throw new HttpError(
            504,
            "upstream_timeout",
            `Request to ${httpArgs.url} timed out after ${timeoutMs}ms.`,
          );
        }

        const message = error instanceof Error ? error.message : String(error);
        throw new HttpError(502, "upstream_error", `Failed to reach upstream service: ${message}`);
      } finally {
        clearTimeout(timeoutId);
      }

      durationMs = Date.now() - startedAt;
      const responseHeaders = serializeResponseHeaders(upstreamResponse.headers);
      const responseBody = await readResponseBody(upstreamResponse);
      const resultStatus = upstreamResponse.ok ? "succeeded" : "failed";
      const responseRecord = {
        status: upstreamResponse.status,
        status_text: upstreamResponse.statusText,
        headers: responseHeaders,
        body: (responseBody.body ?? null) as Prisma.JsonValue,
        body_encoding: responseBody.encoding,
      } satisfies Prisma.JsonObject;

      await prisma.toolCall.update({
        where: { id: toolCallRecord.id },
        data: {
          status: upstreamResponse.ok ? ToolCallStatus.SUCCEEDED : ToolCallStatus.FAILED,
          response: responseRecord,
          errorCode: upstreamResponse.ok ? null : `http_status_${upstreamResponse.status}`,
          errorMessage: upstreamResponse.ok ? null : upstreamResponse.statusText,
          durationMs,
          completedAt: new Date(),
        },
      });

      res.json({
        result: {
          status: resultStatus,
          executed_at: new Date().toISOString(),
          tool_id: payload.tool_id,
          intent: payload.intent ?? null,
          data: {
            request: {
              url: httpArgs.url,
              method,
              headers: requestHeaders,
              payload: httpArgs.payload ?? null,
              timeout_ms: timeoutMs,
            },
            response: {
              status: upstreamResponse.status,
              status_text: upstreamResponse.statusText,
              headers: responseHeaders,
              body: responseBody.body,
              body_encoding: responseBody.encoding,
              duration_ms: durationMs,
            },
          },
          metadata: payload.meta ?? null,
          webhook_delivery: null,
        },
      });
    } catch (error) {
      const durationForError = durationMs ?? Date.now() - startedAt;
      const errorCode = error instanceof HttpError ? error.code : "internal_error";
      const errorMessage = error instanceof Error ? error.message : String(error);

      try {
        await prisma.toolCall.update({
          where: { id: toolCallRecord.id },
          data: {
            status: ToolCallStatus.FAILED,
            errorCode,
            errorMessage,
            durationMs: durationForError,
            completedAt: new Date(),
          },
        });
      } catch (updateError) {
        console.error("Failed to record tool call failure", updateError);
      }

      throw error;
    }
  }),
);

// Key revocation endpoint
app.post(
  "/v1/agent/keys/:keyId/revoke",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const { keyId } = req.params;
    const payload = revokeKeySchema.parse(req.body);
    const auditContext = extractAuditContext(req);

    // Validate keyId format
    if (!keyId || typeof keyId !== 'string' || keyId.length < 1 || keyId.length > 128) {
      // Log revocation failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: false,
        errorCode: "invalid_key_id",
        metadata: {
          keyId,
          reasonLength: payload.reason.length,
        },
      }, auditContext);

      throw new HttpError(400, "invalid_key_id", "Key ID must be a valid string between 1 and 128 characters.");
    }

    // Find the key and verify ownership
    const agentKey = await prisma.agentKey.findUnique({
      where: { id: keyId },
      include: { agent: true },
    });

    if (!agentKey) {
      // Log revocation failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: false,
        errorCode: "key_not_found",
        metadata: {
          keyId,
          reasonLength: payload.reason.length,
        },
      }, auditContext);

      throw new HttpError(404, "key_not_found", "Agent key not found.");
    }

    if (agentKey.agentId !== req.auth.agentId) {
      // Log revocation failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: false,
        errorCode: "key_not_owned",
        metadata: {
          keyId,
          actualOwner: agentKey.agentId,
          reasonLength: payload.reason.length,
        },
      }, auditContext);

      throw new HttpError(403, "key_not_owned", "You can only revoke your own keys.");
    }

    if (agentKey.revokedAt) {
      // Log revocation failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: false,
        errorCode: "key_already_revoked",
        metadata: {
          keyId,
          revokedAt: agentKey.revokedAt.toISOString(),
          reasonLength: payload.reason.length,
        },
      }, auditContext);

      throw new HttpError(409, "key_already_revoked", `Key was already revoked at ${agentKey.revokedAt.toISOString()}.`);
    }

    try {
      // Revoke the key
      await prisma.agentKey.update({
        where: { id: keyId },
        data: {
          revokedAt: new Date(),
          revokedBy: req.auth.agentId,
          revokedReason: payload.reason,
        },
      });

      // Log successful revocation
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: true,
        metadata: {
          keyId,
          reasonLength: payload.reason.length,
          keyCreatedAt: agentKey.createdAt.toISOString(),
        },
      }, auditContext);

      res.json({ success: true });
    } catch (error) {
      // Log revocation failure
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_REVOKE, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        success: false,
        errorCode: "database_error",
        metadata: {
          keyId,
          reasonLength: payload.reason.length,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      }, auditContext);

      throw error;
    }
  }),
);

// List agent keys endpoint
app.get(
  "/v1/agent/keys",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const keys = await prisma.agentKey.findMany({
      where: { agentId: req.auth.agentId },
      select: {
        id: true,
        pubkeyB64url: true,
        createdAt: true,
        revokedAt: true,
        revokedBy: true,
        revokedReason: true,
      },
      orderBy: { createdAt: "desc" },
    });

    const formattedKeys = keys.map(key => ({
      id: key.id,
      pubkeyB64url: key.pubkeyB64url,
      createdAt: key.createdAt.toISOString(),
      isActive: !key.revokedAt,
      revokedAt: key.revokedAt?.toISOString() || null,
      revokedBy: key.revokedBy || null,
      revokedReason: key.revokedReason || null,
    }));

    res.json({ keys: formattedKeys });
  }),
);

// Audit logs query endpoint
app.get(
  "/v1/audit-logs",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const query = auditLogsQuerySchema.parse(req.query);
    const auditContext = extractAuditContext(req);

    // Build where clause for filtering
    const where: any = {};
    
    if (query.tenantId) {
      where.tenantId = query.tenantId;
    }
    
    if (query.agentId) {
      where.agentId = query.agentId;
    }
    
    if (query.eventType) {
      where.eventType = query.eventType;
    }
    
    if (query.startDate || query.endDate) {
      where.timestamp = {};
      if (query.startDate) {
        where.timestamp.gte = new Date(query.startDate);
      }
      if (query.endDate) {
        where.timestamp.lte = new Date(query.endDate);
      }
    }

    // Get total count for pagination
    const total = await prisma.auditLog.count({ where });

    // Get paginated results
    const logs = await prisma.auditLog.findMany({
      where,
      orderBy: { timestamp: 'desc' },
      take: query.limit,
      skip: query.offset,
      select: {
        id: true,
        timestamp: true,
        eventType: true,
        tenantId: true,
        agentId: true,
        userId: true,
        ipAddress: true,
        userAgent: true,
        success: true,
        errorCode: true,
        metadata: true,
      },
    });

    // Log audit query access
    logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_SUCCESS, {
      tenantId: 'system',
      userId: 'admin',
      success: true,
      metadata: {
        queryFilters: {
          tenantId: query.tenantId,
          agentId: query.agentId,
          eventType: query.eventType,
          startDate: query.startDate,
          endDate: query.endDate,
        },
        resultCount: logs.length,
        totalCount: total,
        limit: query.limit,
        offset: query.offset,
      },
    }, auditContext);

    res.json({
      logs: logs.map(log => ({
        id: log.id,
        timestamp: log.timestamp.toISOString(),
        eventType: log.eventType,
        tenantId: log.tenantId,
        agentId: log.agentId,
        userId: log.userId,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        success: log.success,
        errorCode: log.errorCode,
        metadata: log.metadata,
      })),
      total,
      page: {
        limit: query.limit,
        offset: query.offset,
        hasMore: query.offset + query.limit < total,
      },
    });
  }),
);

app.use((_req: Request, res: ExpressResponse) => {
  res.status(404).json({ error: { code: "not_found", message: "Not Found" } });
});

app.use(
  (err: unknown, _req: Request, res: ExpressResponse, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "invalid_request",
          message: "Request body validation failed.",
          details: err.flatten(),
        },
      });
      return;
    }

    console.error(err);
    res.status(500).json({ error: { code: "internal_server_error", message: "An unexpected error occurred." } });
  },
);

export function startServer(): void {
  app.listen(port, () => {
    console.log(`Gateway listening on port ${port}`);
  });
}

export { app };

if (process.argv[1] && (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/')))) {
  startServer();
}
