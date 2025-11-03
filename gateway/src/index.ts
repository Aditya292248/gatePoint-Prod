import express, { NextFunction, Request, Response as ExpressResponse } from "express";
import cors from "cors";
import { createHash, randomBytes, randomUUID } from "crypto";
import { TextEncoder } from "util";
import jwt from "jsonwebtoken";
import { sign as signEd25519, verify as verifyEd25519, hashes as edHashes } from "@noble/ed25519";
import { canonicalize } from "json-canonicalize";
import bcrypt from "bcrypt";
import {
  Prisma,
  ToolCallStatus,
  ApprovalKind,
  ApprovalStatus,
  DashboardAssistantMessage as DashboardAssistantMessageModel,
  MembershipRole,
} from "@prisma/client";
import { z, ZodError } from "zod";
import { zodTextFormat } from "openai/helpers/zod";

import { env, port } from "./env";
import { prisma } from "./prisma";
import {
  generateApiKey,
  hashApiKey,
  validateRootAdminToken,
  sanitizeTenantId,
  verifyApiKey,
  validateApiKeyFormat,
  isApiKeyExpired,
  isInternalUrl,
  isInternalGatewayRoute
} from "./utils/security";
import { toBase64Url, fromBase64Url, Base64ValidationError } from "./utils/base64";
import {
  createPortalSession,
  findActivePortalSession,
  touchPortalSession,
  revokePortalSession,
} from "./utils/session";
import {
  findActivePersonalAccessToken,
  touchPersonalAccessToken,
  revokePersonalAccessToken,
} from "./utils/personalAccessToken";
import { policyDocumentSchema } from "./policies/types";
import {
  loadActivePolicies,
  evaluatePolicies,
  createApprovalRecord,
  applyRedactionsToPayload,
} from "./policies/engine";
import {
  logAuditEvent,
  logAuditEventAsync,
  extractAuditContext,
  AUDIT_EVENTS
} from "./services/auditLog";
import { openai } from "./services/openai";
import { synthesizeSpeech } from "./services/elevenLabs";
import {
  sendConversationalTurn,
  DashboardAssistantContext,
  ConversationMessage,
} from "./services/elevenLabsConversation";
import { loadPolicyDocuments } from "./utils/policyLoader";
import { sendWebhook } from "./utils/webhook";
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
const PAT_DEFAULT_TTL_MS = 60 * 60 * 1000;

const DEFAULT_PAT_SCOPES = [
  "agents:create",
  "agents:keys:attach",
  "agents:keys:verify",
] as const;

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

type PortalAuthContext =
  | { kind: "root" }
  | { kind: "session"; tenantId: string; userId: string; role: MembershipRole }
  | { kind: "pat"; tenantId: string; userId: string; role: MembershipRole; scopes: string[]; tokenId: string };

type PortalRequest = Request & { portalAuth?: PortalAuthContext };

type MembershipWithTenant = Prisma.TenantMembershipGetPayload<{
  include: {
    tenant: {
      select: {
        id: true;
        name: true;
      };
    };
  };
}>;

const tenantIdValidator = z
  .string()
  .min(3, "Tenant ID must be at least 3 characters")
  .max(128, "Tenant ID must be at most 128 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
  .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
    message: "Tenant ID cannot contain path traversal patterns or null bytes",
  });

const tenantNameValidator = z
  .string()
  .min(3, "Tenant name must be at least 3 characters")
  .max(128, "Tenant name must be at most 128 characters");

const agentIdValidator = z
  .string()
  .min(3, "Agent ID must be at least 3 characters")
  .max(128, "Agent ID must be at most 128 characters")
  .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
  .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
    message: "Agent ID cannot contain path traversal patterns or null bytes",
  });

const registerAgentSchema = z
  .object({
    tenant_id: tenantIdValidator.optional(),
    tenant_name: tenantNameValidator.optional(),
    agent_id: agentIdValidator.optional(),
    agent_name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
    agent_pubkey_b64url: z
      .string()
      .min(1, "Agent public key is required")
      .regex(/^[A-Za-z0-9_-]+$/, "Agent public key must be valid base64url format (no padding)")
      .refine((val) => val.length >= 32 && val.length <= 256, {
        message: "Agent public key must be between 32 and 256 characters",
      }),
  })
  .strict("Unknown fields are not allowed")
  .refine((value) => Boolean(value.tenant_id || value.tenant_name), {
    message: "tenant_id or tenant_name is required",
    path: ["tenant_id"],
  });

const agentSetupSchema = z
  .object({
    agent_id: agentIdValidator.optional(),
    agent_name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
    agent_pubkey_b64url: z
      .string()
      .min(1, "Agent public key is required")
      .regex(/^[A-Za-z0-9_-]+$/, "Agent public key must be valid base64url format (no padding)")
      .refine((val) => val.length >= 32 && val.length <= 256, {
        message: "Agent public key must be between 32 and 256 characters",
      }),
    issue_api_key: z.boolean().optional(),
  })
  .strict("Unknown fields are not allowed");

const challengeSchema = z.object({
  tenant_id: tenantIdValidator,
  agent_id: agentIdValidator,
}).strict("Unknown fields are not allowed");

const verifySchema = z.object({
  tenant_id: tenantIdValidator,
  agent_id: agentIdValidator,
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

const portalSignupSchema = z
  .object({
    tenant_name: z
      .string()
      .min(3, "Tenant name must be at least 3 characters")
      .max(128, "Tenant name must be at most 128 characters"),
    email: z
      .string()
      .email("A valid email address is required"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    name: z
      .string()
      .min(1, "Name must be at least 1 character")
      .max(128, "Name must be at most 128 characters")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const portalLoginSchema = z
  .object({
    tenant_id: tenantIdValidator.optional(),
    tenant_name: tenantNameValidator.optional(),
    email: z
      .string()
      .email("A valid email address is required"),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
  })
  .strict("Unknown fields are not allowed");

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const getTenantScope = (req: Request): string | null => {
  const auth = (req as PortalRequest).portalAuth;
  return auth && (auth.kind === "session" || auth.kind === "pat") ? auth.tenantId : null;
};

function ensurePortalScope(req: Request, scopes: readonly string[]): void {
  const auth = (req as PortalRequest).portalAuth;

  if (!auth) {
    throw new HttpError(401, "unauthorized", "Admin authentication is required.");
  }

  if (auth.kind === "root") {
    return;
  }

  if (auth.kind === "session") {
    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can perform this action.");
    }

    return;
  }

  if (auth.kind === "pat") {
    const missingScope = scopes.find((scope) => !auth.scopes.includes(scope));

    if (missingScope) {
      throw new HttpError(
        403,
        "insufficient_scope",
        `Personal access token is missing required scope: ${missingScope}.`,
      );
    }

    return;
  }

  throw new HttpError(403, "insufficient_role", "Insufficient permissions for this action.");
}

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

const updateIntentReadStatusSchema = z
  .object({
    read: z.boolean(),
  })
  .strict("Unknown fields are not allowed");

const bulkIntentReadStatusSchema = z
  .object({
    tool_id: z
      .string()
      .min(1, "tool_id must be at least 1 character")
      .max(128, "tool_id must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "tool_id must contain only alphanumeric characters, underscores, and hyphens")
      .optional(),
    read: z.boolean(),
  })
  .strict("Unknown fields are not allowed");

const narrateSummarySchema = z
  .object({
    activity_summary: z.string().min(1, "activity_summary is required"),
    approval_summary: z.string().min(1, "approval_summary is required"),
    voice_id: z.string().min(1).optional(),
  })
  .strict("Unknown fields are not allowed");

const narrateIntentSchema = z
  .object({
    voice_id: z.string().min(1).optional(),
  })
  .strict("Unknown fields are not allowed");

const speakNarrationSchema = z
  .object({
    message: z
      .string()
      .min(1, "Message to speak is required")
      .refine((value) => value.trim().length > 0, {
        message: "Message to speak cannot be empty",
      }),
    voice_id: z.string().optional(),
  })
  .strict("Unknown fields are not allowed");

const dashboardAssistantChatSchema = z
  .object({
    conversation_id: z.string().optional(),
    message: z
      .string()
      .min(1, "message is required")
      .refine((value) => value.trim().length > 0, {
        message: "message cannot be empty",
      }),
    metadata: z
      .object({
        source: z.enum(["text", "voice", "quick_action"]).optional(),
      })
      .catchall(z.unknown())
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const dashboardCreateAgentSchema = z
  .object({
    name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const dashboardCreatePersonalAccessTokenSchema = z
  .object({
    label: z
      .string()
      .trim()
      .min(1, "Token label must be at least 1 character")
      .max(64, "Token label must be at most 64 characters")
      .optional(),
    expires_in_minutes: z
      .number({ invalid_type_error: "expires_in_minutes must be a number" })
      .int("expires_in_minutes must be an integer")
      .min(5, "expires_in_minutes must be at least 5 minutes")
      .max(24 * 60, "expires_in_minutes cannot exceed 24 hours")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const dashboardIssueTenantApiKeySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "API key name must be at least 1 character")
      .max(128, "API key name must be at most 128 characters")
      .optional(),
    expires_in_days: z
      .number({ invalid_type_error: "expires_in_days must be a number" })
      .int("expires_in_days must be an integer")
      .min(1, "expires_in_days must be at least 1 day")
      .max(365, "expires_in_days must be at most 365 days")
      .optional(),
  })
  .strict("Unknown fields are not allowed");

const policySubmissionSchema = z
  .object({
    policy: policyDocumentSchema,
    is_enabled: z.boolean().optional(),
    certificate: agentCertificateSchema,
    certificate_signature_b64url: z
      .string()
      .min(64)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/, "Certificate signature must be valid base64url format"),
    policy_signature_b64url: z
      .string()
      .min(64)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/, "Policy signature must be valid base64url format"),
  })
  .strict("Unknown fields are not allowed");

const policyToggleSchema = z
  .object({
    is_enabled: z.boolean(),
  })
  .strict("Unknown fields are not allowed");

const listPoliciesQuerySchema = z
  .object({
    policy_id: z.string().min(1).max(256).optional(),
    tool_id: z.string().min(1).max(128).optional(),
    agent_id: z.string().min(1).max(128).optional(),
    include_disabled: z.coerce.boolean().default(false),
  })
  .strict("Unknown fields are not allowed");

const generatePolicySchema = z
  .object({
    description: z.string().min(10, "Description must be at least 10 characters").max(5000, "Description too long"),
    scope: z.object({
      tenant_id: z.string().min(1),
      agent_id: z.string().optional(),
      tool_id: z.string().optional(),
    }),
  })
  .strict("Unknown fields are not allowed");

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

const functionCallArgsSchema = z
  .object({
    name: z
      .string()
      .min(1, "Function name must be at least 1 character")
      .max(256, "Function name must be at most 256 characters")
      .refine((val) => !val.includes("\0"), {
        message: "Function name cannot contain null bytes",
      }),
    args: z.array(z.unknown()).default([]),
    context: z
      .record(z.unknown())
      .optional()
      .nullable(),
  })
  .strict("Unknown fields are not allowed");

type PolicyEvaluationPayload = {
  tenant_id: string;
  agent_id: string;
  tool_id: string;
  intent: string | null;
  args: unknown;
  meta: Record<string, unknown> | null;
  http_request?: {
    url: string;
    method: string;
    headers: Record<string, string>;
    payload: unknown;
    timeout_ms: number;
  };
  http_response?: {
    status: number;
    status_text: string;
    headers: Record<string, string>;
    body: unknown;
    body_encoding: string;
    duration_ms: number | null;
  };
  function_request?: {
    name: string;
    args: unknown[];
    context?: Record<string, unknown> | null;
  };
  function_response?: {
    name?: string;
    args?: unknown[];
    result?: unknown;
    duration_ms?: number | null;
    error?: {
      name?: string | null;
      message?: string | null;
      stack?: string | null;
    } | null;
  };
};

const httpResponsePayloadSchema = z
  .object({
    status: z.number().int(),
    status_text: z.string(),
    headers: z.record(z.string()),
    body: z.unknown().nullable(),
    body_encoding: z.enum(["json", "text", "base64"]),
    duration_ms: z.number().int().nonnegative().nullable().optional(),
  })
  .strict("Unknown fields are not allowed");

const functionResultErrorSchema = z
  .object({
    name: z.string().max(256).nullable().optional(),
    message: z.string().max(2048).nullable().optional(),
    stack: z.string().max(8192).nullable().optional(),
  })
  .strict("Unknown fields are not allowed");

const functionResultPayloadSchema = z
  .object({
    name: z
      .string()
      .min(1, "Function name must be at least 1 character")
      .max(256, "Function name must be at most 256 characters"),
    args: z.array(z.unknown()),
    result: z.unknown().optional(),
    duration_ms: z.number().int().nonnegative().nullable().optional(),
    error: functionResultErrorSchema.nullable().optional(),
  })
  .strict("Unknown fields are not allowed");

const toolCallCompletionSchema = z
  .object({
    tenant_id: tenantIdValidator,
    agent_id: agentIdValidator,
    tool_call_id: z.string().min(1).max(128),
    certificate: agentCertificateSchema,
    certificate_signature_b64url: z
      .string()
      .min(64)
      .max(256)
      .regex(/^[A-Za-z0-9_-]+$/, "Certificate signature must be valid base64url format"),
    result: z
      .object({
        status: z.enum(["succeeded", "failed"]),
        http_response: httpResponsePayloadSchema.optional(),
        function_result: functionResultPayloadSchema.optional(),
        error_code: z.string().min(1).max(128).optional(),
        error_message: z.string().min(1).max(2048).optional(),
      })
      .strict("Unknown fields are not allowed"),
  })
  .strict("Unknown fields are not allowed")
  .refine(
    (value) =>
      value.result.status === "failed" ||
      value.result.http_response !== undefined ||
      value.result.function_result !== undefined,
    {
      message: "A response payload is required when status is succeeded",
      path: ["result"],
    },
  );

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

function serializePayload(payload: unknown, headers: Record<string, string>, method?: string): BodyInit | undefined {
  if (payload === undefined) {
    return undefined;
  }

  if (payload === null) {
    // For GET/HEAD requests, don't send any body
    if (method === "GET" || method === "HEAD") {
      return undefined;
    }
    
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

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }

  return JSON.parse(JSON.stringify(value)) as T;
}

let cachedCaPublicKey: Buffer | null = null;
let cachedCaPublicKeyB64Url: string | null = null;

function getCertificateAuthorityPublicKey(): Buffer {
  if (!env.GW_CA_ED25519_PUBLIC_B64) {
    throw new HttpError(503, "certificate_unavailable", "Gateway certificate authority is not configured.");
  }

  if (!cachedCaPublicKey) {
    const caPublicKey = decodeBase64Flexible(env.GW_CA_ED25519_PUBLIC_B64);
    assertPublicKeyLength(caPublicKey);
    cachedCaPublicKey = caPublicKey;
    cachedCaPublicKeyB64Url = toBase64Url(caPublicKey);
  }

  return cachedCaPublicKey;
}

async function verifyAgentCertificate(
  req: Request,
  certificate: z.infer<typeof agentCertificateSchema>,
  certificateSignatureB64Url: string,
): Promise<{ subjectPublicKey: Buffer; subjectPublicKeyB64Url: string }> {
  if (!req.auth) {
    throw new HttpError(500, "internal_server_error", "Missing authentication context.");
  }

  const caPublicKey = getCertificateAuthorityPublicKey();
  const expectedIssuer = cachedCaPublicKeyB64Url ?? toBase64Url(caPublicKey);

  if (certificate.issuer_pubkey_b64url !== expectedIssuer) {
    throw new HttpError(401, "certificate_issuer_mismatch", "Certificate was not issued by this gateway.");
  }

  const certificateSignature = decodeBase64Url(certificateSignatureB64Url);
  assertSignatureLength(certificateSignature);

  const canonicalCertificate = canonicalize(certificate);
  const certificateBytes = textEncoder.encode(canonicalCertificate);
  const certificateValid = await verifyEd25519(certificateSignature, certificateBytes, caPublicKey);

  if (!certificateValid) {
    throw new HttpError(401, "certificate_invalid", "Certificate signature verification failed.");
  }

  if (certificate.tenant_id !== req.auth.tenantId || certificate.agent_id !== req.auth.agentId) {
    throw new HttpError(401, "certificate_identity_mismatch", "Certificate identity does not match authenticated agent.");
  }

  if (certificate.token_nonce !== req.auth.tokenNonce) {
    throw new HttpError(401, "certificate_nonce_mismatch", "Certificate token nonce does not match access token.");
  }

  if (req.agentPublicKeyB64Url && certificate.subject_pubkey_b64url !== req.agentPublicKeyB64Url) {
    throw new HttpError(401, "certificate_subject_mismatch", "Certificate subject key is not the active agent key.");
  }

  const issuedAt = new Date(certificate.issued_at);
  const expiresAt = new Date(certificate.expires_at);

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

  const subjectPublicKey = decodeBase64Flexible(certificate.subject_pubkey_b64url);
  assertPublicKeyLength(subjectPublicKey);

  return { subjectPublicKey, subjectPublicKeyB64Url: certificate.subject_pubkey_b64url };
}

const app = express();

// Configure CORS for web-ui
app.use(cors({
  origin: 'http://localhost:5173', // Allow requests from the web-ui
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Root-Admin-Token', 'X-Tenant-Api-Key', 'X-Conduit-Date', 'X-Conduit-Nonce', 'X-Conduit-Alg', 'X-Conduit-Signature']
}));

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
  "/v1/portal/signup",
  asyncHandler(async (req, res) => {
    const payload = portalSignupSchema.parse(req.body ?? {});
    const email = normalizeEmail(payload.email);

    const existingUser = await prisma.portalUser.findUnique({ where: { email } });
    if (existingUser) {
      throw new HttpError(409, "user_exists", "An account with this email already exists. Please sign in instead.");
    }

    const passwordHash = await bcrypt.hash(payload.password, 12);

    const { tenant, user } = await prisma.$transaction(async (tx) => {
      let tenantRecord: { id: string; name: string } | null = null;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          tenantRecord = await tx.tenant.create({
            data: {
              id: randomUUID(),
              name: payload.tenant_name,
            },
          });
          break;
        } catch (error) {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            if (attempt === 4) {
              throw new HttpError(
                500,
                "tenant_id_collision",
                "We couldn't allocate a unique tenant ID. Please try signing up again.",
              );
            }
            continue;
          }

          throw error;
        }
      }

      if (!tenantRecord) {
        throw new HttpError(500, "tenant_creation_failed", "Unable to create tenant at this time. Please try again.");
      }

      const userRecord = await tx.portalUser.create({
        data: {
          email,
          passwordHash,
          displayName: payload.name ?? null,
        },
      });

      await tx.tenantMembership.create({
        data: {
          tenantId: tenantRecord.id,
          userId: userRecord.id,
          role: MembershipRole.ADMIN,
        },
      });

      return { tenant: tenantRecord, user: userRecord };
    });

    const session = await createPortalSession({
      tenantId: tenant.id,
      userId: user.id,
      role: MembershipRole.ADMIN,
    });

    res.status(201).json({
      tenant_id: tenant.id,
      tenant_name: tenant.name,
      user_id: user.id,
      email,
      session_token: session.token,
      expires_at: session.expiresAt.toISOString(),
    });
  }),
);

app.post(
  "/v1/portal/login",
  asyncHandler(async (req, res) => {
    const payload = portalLoginSchema.parse(req.body ?? {});
    const email = normalizeEmail(payload.email);
    const user = await prisma.portalUser.findUnique({ where: { email } });

    if (!user) {
      throw new HttpError(401, "invalid_credentials", "Invalid email or password.");
    }

    const passwordValid = await bcrypt.compare(payload.password, user.passwordHash);
    if (!passwordValid) {
      throw new HttpError(401, "invalid_credentials", "Invalid email or password.");
    }

    let membership: MembershipWithTenant | null = null;
    let membershipsForUser: MembershipWithTenant[] | null = null;

    const requestedTenantId = payload.tenant_id?.trim();
    const requestedTenantName = payload.tenant_name?.trim();

    if (requestedTenantId) {
      membership = await prisma.tenantMembership.findUnique({
        where: {
          tenantId_userId: {
            tenantId: requestedTenantId,
            userId: user.id,
          },
        },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      if (!membership) {
        throw new HttpError(403, "no_membership", "You do not have access to this tenant.");
      }

      if (requestedTenantName && membership.tenant?.name !== requestedTenantName) {
        throw new HttpError(400, "bad_request", "tenant_id and tenant_name do not reference the same tenant.");
      }
    } else if (requestedTenantName) {
      membership = await prisma.tenantMembership.findFirst({
        where: {
          userId: user.id,
          tenant: {
            name: requestedTenantName,
          },
        },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      });

      if (!membership) {
        throw new HttpError(403, "no_membership", "You do not have access to this tenant.");
      }
    } else {
      membershipsForUser = await prisma.tenantMembership.findMany({
        where: { userId: user.id },
        include: {
          tenant: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        orderBy: { createdAt: "asc" },
      });

      if (!membershipsForUser || membershipsForUser.length === 0) {
        throw new HttpError(403, "no_membership", "You do not have access to any tenants.");
      }

      [membership] = membershipsForUser;
    }

    if (!membership) {
      throw new HttpError(500, "membership_not_found", "Unable to resolve tenant membership for this user.");
    }

    const session = await createPortalSession({
      tenantId: membership.tenantId,
      userId: user.id,
      role: membership.role,
    });

    const availableTenants = !payload.tenant_id && membershipsForUser
      ? membershipsForUser.map((record) => ({
          tenant_id: record.tenantId,
          tenant_name: record.tenant?.name ?? record.tenantId,
          role: record.role,
        }))
      : undefined;

    res.json({
      tenant_id: membership.tenantId,
      tenant_name: membership.tenant?.name ?? membership.tenantId,
      user_id: user.id,
      email,
      session_token: session.token,
      expires_at: session.expiresAt.toISOString(),
      role: membership.role,
      available_tenants: availableTenants,
    });
  }),
);

app.post(
  "/v1/portal/logout",
  asyncHandler(async (req, res) => {
    const token = req.header("x-root-admin-token");

    if (!token) {
      throw new HttpError(401, "unauthorized", "Missing X-Root-Admin-Token header.");
    }

    const session = await findActivePortalSession(token);

    if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
      throw new HttpError(401, "unauthorized", "Invalid or expired admin session token.");
    }

    await revokePortalSession(session.id);

    res.status(204).send();
  }),
);

app.post(
  "/v1/tenants",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    if (auth?.kind !== "root") {
      throw new HttpError(403, "forbidden", "Only platform administrators can create tenants.");
    }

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

  if (validateRootAdminToken(adminToken)) {
    (req as PortalRequest).portalAuth = { kind: "root" };
    next();
    return;
  }

  void (async () => {
    const session = await findActivePortalSession(adminToken);

    if (session && !session.revokedAt && session.expiresAt.getTime() > Date.now()) {
      (req as PortalRequest).portalAuth = {
        kind: "session",
        tenantId: session.tenantId,
        userId: session.userId,
        role: session.role,
      };

      void touchPortalSession(session.id).catch((error) => {
        console.error("Failed to record portal session activity", error);
      });

      next();
      return;
    }

    const pat = await findActivePersonalAccessToken(adminToken);

    if (pat) {
      (req as PortalRequest).portalAuth = {
        kind: "pat",
        tenantId: pat.tenantId,
        userId: pat.userId,
        role: pat.role,
        scopes: pat.scopes,
        tokenId: pat.id,
      };

      void touchPersonalAccessToken(pat.id).catch((error) => {
        console.error("Failed to record personal access token activity", error);
      });

      next();
      return;
    }

    next(new HttpError(401, "unauthorized", "Invalid or expired admin session token."));
  })().catch(next);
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

  // Get tenant reference from request body
  const body = req.body as { tenant_id?: string; tenant_name?: string };
  const tenantIdInput = body?.tenant_id?.trim();
  const tenantNameInput = body?.tenant_name?.trim();

  void (async () => {
    let tenantRecord: { id: string; name: string } | null = null;

    if (tenantIdInput) {
      tenantRecord = await prisma.tenant.findUnique({
        where: { id: tenantIdInput },
        select: { id: true, name: true },
      });

      if (!tenantRecord) {
        throw new HttpError(404, "tenant_not_found", "Tenant not found for provided tenant_id.");
      }

      if (tenantNameInput && tenantRecord.name !== tenantNameInput) {
        throw new HttpError(400, "bad_request", "tenant_id and tenant_name do not reference the same tenant.");
      }
    } else if (tenantNameInput) {
      tenantRecord = await prisma.tenant.findUnique({
        where: { name: tenantNameInput },
        select: { id: true, name: true },
      });

      if (!tenantRecord) {
        throw new HttpError(404, "tenant_not_found", "Tenant not found for provided tenant name.");
      }
    } else {
      throw new HttpError(400, "bad_request", "tenant_id or tenant_name is required in request body.");
    }

    // Ensure downstream handlers can rely on tenant_id
    body.tenant_id = tenantRecord.id;
    body.tenant_name = tenantRecord.name;

    // Verify API key against database
    await verifyTenantApiKey(apiKey, tenantRecord.id, req, next);
  })().catch(next);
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

    if (!tenantApiKey.isActive || tenantApiKey.revokedAt) {
      // Log tenant auth failure
      logAuditEventAsync(AUDIT_EVENTS.TENANT_AUTH_FAILURE, {
        tenantId,
        success: false,
        errorCode: tenantApiKey.revokedAt ? "api_key_revoked" : "api_key_disabled",
        metadata: {
          apiKeyLength: apiKey.length,
        },
      }, auditContext);

      const message = tenantApiKey.revokedAt
        ? `API key was revoked at ${tenantApiKey.revokedAt.toISOString()}.`
        : "API key is disabled.";

      next(new HttpError(401, "unauthorized", message));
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

// Dashboard API endpoints
app.get(
  "/v1/dashboard/tenant",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to view tenant details.");
    }

    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: auth.tenantId },
      select: {
        id: true,
        name: true,
        apiKey: {
          select: {
            name: true,
            createdAt: true,
            expiresAt: true,
            lastUsedAt: true,
            isActive: true,
            revokedAt: true,
          },
        },
      },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "tenant_not_found", "Tenant could not be found.");
    }

    const hasActiveKey = Boolean(tenantRecord.apiKey && tenantRecord.apiKey.isActive && !tenantRecord.apiKey.revokedAt);

    res.json({
      tenant: {
        id: tenantRecord.id,
        name: tenantRecord.name,
        has_api_key: hasActiveKey,
        api_key_active: Boolean(tenantRecord.apiKey?.isActive && !tenantRecord.apiKey.revokedAt),
        api_key_name: tenantRecord.apiKey?.name ?? null,
        api_key_created_at: tenantRecord.apiKey?.createdAt
          ? tenantRecord.apiKey.createdAt.toISOString()
          : null,
        api_key_expires_at: tenantRecord.apiKey?.expiresAt
          ? tenantRecord.apiKey.expiresAt.toISOString()
          : null,
        api_key_last_used_at: tenantRecord.apiKey?.lastUsedAt
          ? tenantRecord.apiKey.lastUsedAt.toISOString()
          : null,
        api_key_revoked_at: tenantRecord.apiKey?.revokedAt
          ? tenantRecord.apiKey.revokedAt.toISOString()
          : null,
      },
    });
  }),
);

app.post(
  "/v1/dashboard/tenant/api-key",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to manage API keys.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can generate tenant API keys.");
    }

    const payload = dashboardIssueTenantApiKeySchema.parse(req.body ?? {});
    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: auth.tenantId },
    });

    const expiresAt = payload.expires_in_days
      ? new Date(Date.now() + payload.expires_in_days * 24 * 60 * 60 * 1000)
      : null;
    const label = payload.name ?? existingKey?.name ?? "Dashboard API key";
    const auditContext = extractAuditContext(req);
    const auditEvent = existingKey
      ? AUDIT_EVENTS.TENANT_API_KEY_ROTATED
      : AUDIT_EVENTS.TENANT_API_KEY_ISSUED;

    const apiKey = generateApiKey();

    try {
      const keyHash = await hashApiKey(apiKey);
      const record = await prisma.tenantApiKey.upsert({
        where: { tenantId: auth.tenantId },
        create: {
          tenantId: auth.tenantId,
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
        },
        update: {
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(),
        },
      });

      logAuditEventAsync(
        auditEvent,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          success: true,
          metadata: {
            rotated: Boolean(existingKey),
            expiresAt: record.expiresAt ? record.expiresAt.toISOString() : null,
            label,
          },
        },
        auditContext,
      );

      res.status(existingKey ? 200 : 201).json({
        api_key: apiKey,
        name: record.name,
        created_at: record.createdAt.toISOString(),
        expires_at: record.expiresAt ? record.expiresAt.toISOString() : null,
      });
    } catch (error) {
      logAuditEventAsync(
        auditEvent,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          success: false,
          errorCode: error instanceof HttpError ? error.code : "unexpected_error",
          metadata: {
            rotated: Boolean(existingKey),
            label,
          },
        },
        auditContext,
      );

      throw error;
    }
  }),
);

app.delete(
  "/v1/dashboard/tenant/api-key",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to revoke API keys.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can revoke tenant API keys.");
    }

    const existingKey = await prisma.tenantApiKey.findUnique({
      where: { tenantId: auth.tenantId },
    });

    if (!existingKey) {
      res.json({ revoked: false });
      return;
    }

    if (!existingKey.isActive && existingKey.revokedAt) {
      res.json({ revoked: false, revoked_at: existingKey.revokedAt.toISOString() });
      return;
    }

    const revokedAt = new Date();

    await prisma.tenantApiKey.update({
      where: { tenantId: auth.tenantId },
      data: {
        isActive: false,
        revokedAt,
      },
    });

    const auditContext = extractAuditContext(req);

    logAuditEventAsync(
      AUDIT_EVENTS.TENANT_API_KEY_REVOKED,
      {
        tenantId: auth.tenantId,
        userId: auth.userId,
        success: true,
        metadata: {
          label: existingKey.name,
          previousExpiresAt: existingKey.expiresAt ? existingKey.expiresAt.toISOString() : null,
        },
      },
      auditContext,
    );

    res.json({ revoked: true, revoked_at: revokedAt.toISOString() });
  }),
);

app.get(
  "/v1/dashboard/personal-access-tokens",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to list personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can manage personal access tokens.");
    }

    const tokens = await prisma.portalPersonalAccessToken.findMany({
      where: { tenantId: auth.tenantId, revokedAt: null },
      orderBy: { createdAt: "desc" },
    });

    res.json({
      tokens: tokens.map((token) => ({
        id: token.id,
        name: token.name,
        prefix: token.tokenPrefix,
        scopes: token.scopes,
        created_at: token.createdAt.toISOString(),
        expires_at: token.expiresAt.toISOString(),
        last_used_at: token.lastUsedAt ? token.lastUsedAt.toISOString() : null,
        revoked_at: token.revokedAt ? token.revokedAt.toISOString() : null,
      })),
    });
  }),
);

app.post(
  "/v1/dashboard/personal-access-tokens",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to create personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can create personal access tokens.");
    }

    const payload = dashboardCreatePersonalAccessTokenSchema.parse(req.body ?? {});
    const label = payload.label?.trim() || "CLI setup token";
    const expiresInMinutes = payload.expires_in_minutes ?? 60;

    const personalAccessToken = generateApiKey();
    const tokenHash = await hashApiKey(personalAccessToken);
    const tokenPrefix = personalAccessToken.slice(0, 8);
    const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);
    const auditContext = extractAuditContext(req);

    const record = await prisma.portalPersonalAccessToken.create({
      data: {
        tenantId: auth.tenantId,
        userId: auth.userId,
        role: auth.role,
        name: label,
        tokenHash,
        tokenPrefix,
        scopes: [...DEFAULT_PAT_SCOPES],
        expiresAt,
      },
    });

    logAuditEventAsync(
      AUDIT_EVENTS.PORTAL_PAT_ISSUED,
      {
        tenantId: auth.tenantId,
        userId: auth.userId,
        success: true,
        metadata: {
          tokenId: record.id,
          label,
          expiresAt: record.expiresAt.toISOString(),
        },
      },
      auditContext,
    );

    res.status(201).json({
      personal_access_token: personalAccessToken,
      prefix: tokenPrefix,
      name: record.name,
      scopes: record.scopes,
      expires_at: record.expiresAt.toISOString(),
    });
  }),
);

app.post(
  "/v1/dashboard/personal-access-tokens/:tokenId/revoke",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to revoke personal access tokens.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can revoke personal access tokens.");
    }

    const tokenId = req.params.tokenId;
    const tokenRecord = await prisma.portalPersonalAccessToken.findUnique({ where: { id: tokenId } });

    if (!tokenRecord || tokenRecord.tenantId !== auth.tenantId) {
      throw new HttpError(404, "token_not_found", "Personal access token not found for this tenant.");
    }

    if (tokenRecord.revokedAt) {
      res.json({ revoked: false, revoked_at: tokenRecord.revokedAt.toISOString() });
      return;
    }

    const revokedAt = await revokePersonalAccessToken(tokenId);

    const auditContext = extractAuditContext(req);

    logAuditEventAsync(
      AUDIT_EVENTS.PORTAL_PAT_REVOKED,
      {
        tenantId: auth.tenantId,
        userId: auth.userId,
        success: true,
        metadata: {
          tokenId: tokenRecord.id,
          label: tokenRecord.name,
        },
      },
      auditContext,
    );

    res.json({ revoked: true, revoked_at: revokedAt.toISOString() });
  }),
);

app.post(
  "/v1/dashboard/agents",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to create agents.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can create agents.");
    }

    const payload = dashboardCreateAgentSchema.parse(req.body ?? {});
    const normalizedName = payload.name?.trim();
    const agentName = normalizedName && normalizedName.length > 0 ? normalizedName : null;
    const agentId = randomUUID();
    const auditContext = extractAuditContext(req);

    try {
      const createdAgent = await prisma.agent.create({
        data: {
          id: agentId,
          tenantId: auth.tenantId,
          name: agentName,
          slug: null,
        },
      });

      logAuditEventAsync(AUDIT_EVENTS.AGENT_CREATE_SUCCESS, {
        tenantId: auth.tenantId,
        userId: auth.userId,
        agentId: createdAgent.id,
        success: true,
      }, auditContext);

      res.status(201).json({
        agent: {
          id: createdAgent.id,
          name: createdAgent.name ?? createdAgent.id,
          status: "pending_setup",
          pendingCount: 0,
          color: getAgentColor(createdAgent.id),
          tenantId: createdAgent.tenantId,
          createdAt: createdAgent.createdAt.toISOString(),
          registeredAt: createdAgent.registeredAt ? createdAgent.registeredAt.toISOString() : null,
          hasRegisteredKey: false,
        },
      });
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code : "unexpected_error";

      logAuditEventAsync(AUDIT_EVENTS.AGENT_CREATE_FAILURE, {
        tenantId: auth.tenantId,
        userId: auth.userId,
        agentId,
        success: false,
        errorCode,
      }, auditContext);

      throw error;
    }
  }),
);

app.delete(
  "/v1/dashboard/agents/:agentId",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind !== "session") {
      throw new HttpError(401, "unauthorized", "A tenant session is required to delete agents.");
    }

    if (auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can delete agents.");
    }

    const agentId = req.params.agentId;
    const auditContext = extractAuditContext(req);

    const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

    if (!agentRecord || agentRecord.tenantId !== auth.tenantId) {
      throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
    }

    try {
      await prisma.agent.delete({ where: { id: agentRecord.id } });

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_DELETE_SUCCESS,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId: agentRecord.id,
          success: true,
        },
        auditContext,
      );

      res.json({ deleted: true, deleted_at: new Date().toISOString() });
    } catch (error) {
      const errorCode = error instanceof HttpError ? error.code : "unexpected_error";

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_DELETE_FAILURE,
        {
          tenantId: auth.tenantId,
          userId: auth.userId,
          agentId: agentRecord.id,
          success: false,
          errorCode,
        },
        auditContext,
      );

      throw error;
    }
  }),
);

app.post(
  "/v1/dashboard/agent-setup",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(403, "insufficient_role", "A tenant context is required to set up an agent.");
    }

    if (auth.kind === "session" && auth.role !== MembershipRole.ADMIN) {
      throw new HttpError(403, "insufficient_role", "Only administrators can configure agents.");
    }

    ensurePortalScope(req, ["agents:create", "agents:keys:attach"]);

    const payload = agentSetupSchema.parse(req.body ?? {});
    const tenantId = auth.tenantId;
    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        name: true,
        apiKey: {
          select: {
            id: true,
            name: true,
            expiresAt: true,
            isActive: true,
            revokedAt: true,
          },
        },
      },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "tenant_not_found", "Unable to locate tenant for agent setup.");
    }

    const normalizedAgentName = payload.agent_name?.trim();
    const agentName = normalizedAgentName && normalizedAgentName.length > 0 ? normalizedAgentName : null;

    let agentId = payload.agent_id ?? null;

    if (agentId) {
      const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

      if (!agentRecord || agentRecord.tenantId !== tenantId) {
        throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
      }
    } else {
      do {
        agentId = randomUUID();
      } while (await prisma.agent.findUnique({ where: { id: agentId } }));
    }

    const resolvedAgentId = agentId;

    try {
      const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
      assertPublicKeyLength(decodedKey);
    } catch (error) {
      if (error instanceof Base64ValidationError) {
        throw new HttpError(400, "invalid_public_key_format", error.message);
      }

      throw new HttpError(400, "invalid_public_key", "Agent public key is not valid base64url.");
    }

    let createdAgent = false;
    let createdKey = false;

    await prisma.$transaction(async (tx) => {
      const agentRecord = await tx.agent.findUnique({ where: { id: resolvedAgentId } });
      const now = new Date();

      if (!agentRecord) {
        createdAgent = true;
        await tx.agent.create({
          data: {
            id: resolvedAgentId,
            tenantId,
            name: agentName,
            slug: null,
            registeredAt: now,
          },
        });
      } else {
        const updates: Prisma.AgentUpdateInput = {};

        if (agentName && agentRecord.name !== agentName) {
          updates.name = agentName;
        }

        if (!agentRecord.registeredAt) {
          updates.registeredAt = now;
        }

        if (Object.keys(updates).length > 0) {
          await tx.agent.update({
            where: { id: resolvedAgentId },
            data: updates,
          });
        }
      }

      const existingKeyRecord = await tx.agentKey.findFirst({
        where: {
          agentId: resolvedAgentId,
          pubkeyB64url: payload.agent_pubkey_b64url,
        },
      });

      if (!existingKeyRecord) {
        createdKey = true;
        await tx.agentKey.create({
          data: {
            agentId: resolvedAgentId,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        await tx.agent.update({
          where: { id: resolvedAgentId },
          data: { registeredAt: now },
        });
      }
    });

    if (createdAgent) {
      logAuditEventAsync(AUDIT_EVENTS.AGENT_CREATE_SUCCESS, {
        tenantId,
        userId: auth.userId,
        agentId: resolvedAgentId,
        success: true,
      }, extractAuditContext(req));
    }

    logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_SUCCESS, {
      tenantId,
      agentId: resolvedAgentId,
      success: true,
      metadata: {
        createdAgent,
        createdKey,
        publicKeyLength: payload.agent_pubkey_b64url.length,
      },
    }, extractAuditContext(req));

    if (createdKey) {
      logAuditEventAsync(AUDIT_EVENTS.AGENT_KEY_ADD, {
        tenantId,
        agentId: resolvedAgentId,
        success: true,
        metadata: {
          publicKeyLength: payload.agent_pubkey_b64url.length,
        },
      }, extractAuditContext(req));
    }

    let issuedApiKey: string | null = null;
    let issuedApiKeyRecord: { name: string; createdAt: Date; expiresAt: Date | null } | null = null;

    // Only issue/rotate tenant API key if explicitly requested (default is false)
    if (payload.issue_api_key === true) {
      const apiKey = generateApiKey();
      const keyHash = await hashApiKey(apiKey);
      const existingKey = tenantRecord.apiKey;
      const expiresAt = existingKey?.expiresAt ?? null;
      const label = existingKey?.name ?? "Agent setup API key";
      const auditContext = extractAuditContext(req);
      const auditEvent = existingKey ? AUDIT_EVENTS.TENANT_API_KEY_ROTATED : AUDIT_EVENTS.TENANT_API_KEY_ISSUED;

      const apiKeyRecord = await prisma.tenantApiKey.upsert({
        where: { tenantId },
        create: {
          tenantId,
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
        },
        update: {
          keyHash,
          name: label,
          expiresAt,
          isActive: true,
          revokedAt: null,
          lastUsedAt: null,
          createdAt: new Date(),
        },
      });

      // Structured logging for explicit key rotation during agent setup
      console.info(JSON.stringify({
        event: "tenant_api_key_action",
        action: existingKey ? "rotated" : "issued",
        tenantId: sanitizeTenantId(tenantId),
        userId: auth.userId,
        agentId: resolvedAgentId,
        explicit: true,
        source: "agent_setup",
        timestamp: new Date().toISOString(),
      }));

      logAuditEventAsync(auditEvent, {
        tenantId,
        userId: auth.userId,
        success: true,
        metadata: {
          expiresAt: apiKeyRecord.expiresAt ? apiKeyRecord.expiresAt.toISOString() : null,
          label,
          rotated: Boolean(existingKey),
          explicit: true,
          source: "agent_setup",
        },
      }, auditContext);

      issuedApiKey = apiKey;
      issuedApiKeyRecord = {
        name: apiKeyRecord.name,
        createdAt: apiKeyRecord.createdAt,
        expiresAt: apiKeyRecord.expiresAt,
      };
    }

    const agentRecord = await prisma.agent.findUnique({
      where: { id: resolvedAgentId },
      select: {
        id: true,
        name: true,
      },
    });

    res.status(createdKey ? 201 : 200).json({
      tenant: {
        id: tenantRecord.id,
        name: tenantRecord.name,
      },
      agent: {
        id: agentRecord?.id ?? resolvedAgentId,
        name: agentRecord?.name ?? resolvedAgentId,
      },
      tenant_api_key: issuedApiKey && issuedApiKeyRecord
        ? {
            api_key: issuedApiKey,
            name: issuedApiKeyRecord.name,
            created_at: issuedApiKeyRecord.createdAt.toISOString(),
            expires_at: issuedApiKeyRecord.expiresAt ? issuedApiKeyRecord.expiresAt.toISOString() : null,
          }
        : null,
    });
  }),
);

app.get(
  "/v1/dashboard/agents",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const tenantScope = getTenantScope(req);
    const agents = await prisma.agent.findMany({
      where: tenantScope ? { tenantId: tenantScope } : undefined,
      include: {
        keys: {
          select: {
            id: true,
            createdAt: true,
          },
          orderBy: {
            createdAt: 'desc',
          },
          take: 1,
        },
        _count: {
          select: {
            toolCalls: {
              where: {
                status: 'PENDING'
              }
            }
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const formattedAgents = agents.map(agent => ({
      id: agent.id,
      name: agent.name || agent.id,
      status: agent.registeredAt ? 'registered' : 'pending_setup',
      pendingCount: agent._count.toolCalls,
      color: getAgentColor(agent.id),
      tenantId: agent.tenantId,
      createdAt: agent.createdAt.toISOString(),
      registeredAt: agent.registeredAt ? agent.registeredAt.toISOString() : null,
      hasRegisteredKey: agent.keys.length > 0,
    }));

    res.json({ agents: formattedAgents });
  })
);

app.get(
  "/v1/dashboard/agents/:agentId/tool-calls",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const tenantScope = getTenantScope(req);

    if (tenantScope) {
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, tenantId: tenantScope },
        select: { id: true },
      });

      if (!agent) {
        throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
      }
    }

    const [recentCalls, pendingCalls] = await Promise.all([
      prisma.toolCall.findMany({
        where: {
          agentId: agentId,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        orderBy: {
          createdAt: 'desc'
        },
        take: 50 // Baseline recent history
      }),
      prisma.toolCall.findMany({
        where: {
          agentId: agentId,
          status: ToolCallStatus.PENDING,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        orderBy: {
          createdAt: 'desc'
        },
        take: 200,
      }),
    ]);

    const toolCalls = Array.from(
      new Map(
        [...recentCalls, ...pendingCalls].map((call) => [call.id, call])
      ).values()
    ).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    // Group by toolId and format for dashboard
    const toolGroups = toolCalls.reduce((acc, call) => {
      if (!acc[call.toolId]) {
        acc[call.toolId] = {
          toolId: call.toolId,
          calls: [],
          pendingCount: 0,
          totalCount: 0,
          unreadCount: 0,
        };
      }

      const isRead = call.readAt !== null;

      acc[call.toolId].calls.push({
        id: call.id,
        intent: call.intent || `Call to ${call.toolId}`,
        timestamp: formatTimestamp(call.createdAt),
        status: call.status.toLowerCase(),
        args: call.args,
        meta: call.meta,
        response: call.response,
        errorMessage: call.errorMessage,
        read: isRead,
      });

      acc[call.toolId].totalCount++;
      if (call.status === 'PENDING') {
        acc[call.toolId].pendingCount++;
      }

      if (!isRead) {
        acc[call.toolId].unreadCount++;
      }

      return acc;
    }, {} as Record<string, any>);

    res.json({ toolGroups });
  })
);

app.get(
  "/v1/dashboard/summary",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const tenantScope = getTenantScope(req);
    const tenantDetailsPromise = tenantScope
      ? prisma.tenant.findUnique({
          where: { id: tenantScope },
          select: {
            id: true,
            name: true,
          },
        })
      : Promise.resolve(null);

    const [unreadCalls, pendingCalls, tenantDetails] = await Promise.all([
      prisma.toolCall.findMany({
        where: {
          readAt: null,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      prisma.toolCall.findMany({
        where: {
          status: ToolCallStatus.PENDING,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        orderBy: { createdAt: "desc" },
        include: {
          agent: {
            select: {
              id: true,
              name: true,
            },
          },
        },
        take: 100,
      }),
      tenantDetailsPromise,
    ]);

    type UnreadStats = {
      agentName: string;
      total: number;
      succeeded: number;
      failed: number;
      pending: number;
      tools: Set<string>;
    };

    type PendingStats = {
      agentName: string;
      total: number;
      tools: Set<string>;
    };

    const unreadStats = new Map<string, UnreadStats>();
    const pendingStats = new Map<string, PendingStats>();
    const policyLookupCandidates: PolicyLookupCandidate[] = [];

    const unreadSummaryBase: DashboardSummaryCall[] = [];
    for (const call of unreadCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = unreadStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        succeeded: 0,
        failed: 0,
        pending: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);

      if (call.status === ToolCallStatus.SUCCEEDED) {
        stats.succeeded += 1;
      } else if (call.status === ToolCallStatus.FAILED) {
        stats.failed += 1;
      } else {
        stats.pending += 1;
      }

      unreadStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (
        policyIdentifier &&
        (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")
      ) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      unreadSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const pendingSummaryBase: DashboardSummaryCall[] = [];
    for (const call of pendingCalls) {
      const agentName = call.agent?.name ?? call.agentId;
      const stats = pendingStats.get(call.agentId) ?? {
        agentName,
        total: 0,
        tools: new Set<string>(),
      };

      stats.total += 1;
      stats.tools.add(call.toolId);
      pendingStats.set(call.agentId, stats);

      const policyIdentifier = extractPolicyIdentifier(call.errorMessage);
      if (
        policyIdentifier &&
        (call.errorCode === "policy_denied" || call.errorCode === "pending_approval")
      ) {
        policyLookupCandidates.push({ tenantId: call.tenantId, policyIdentifier });
      }

      pendingSummaryBase.push({
        id: call.id,
        tenant_id: call.tenantId,
        agent_id: call.agentId,
        agent_name: agentName,
        tool_id: call.toolId,
        intent: call.intent ? truncateText(call.intent, 500) : null,
        status: call.status,
        created_at: call.createdAt.toISOString(),
        args_preview: serializeJsonValue(call.args),
        result_preview: serializeJsonValue(call.response),
        error_code: call.errorCode ?? null,
        error_message: call.errorMessage ?? null,
        policy_identifier: policyIdentifier,
        policy_name: null,
        policy_version: null,
        policy_description: null,
      });
    }

    const policyDetails = await resolvePolicyDetailsForCalls(policyLookupCandidates);

    const unreadSummary = unreadSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const pendingSummary = pendingSummaryBase.map((call) => {
      if (!call.policy_identifier) {
        return call;
      }

      const details = policyDetails.get(`${call.tenant_id}:${call.policy_identifier}`);
      if (!details) {
        return call;
      }

      return {
        ...call,
        policy_name: details.name,
        policy_version: details.version,
        policy_description: details.description,
      };
    });

    const agentSummaries = Array.from(unreadStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      const outcomeBits: string[] = [];
      if (stats.succeeded > 0) {
        outcomeBits.push(`${stats.succeeded} ${pluralize("success", stats.succeeded)}`);
      }
      if (stats.failed > 0) {
        outcomeBits.push(`${stats.failed} ${pluralize("failure", stats.failed)}`);
      }
      if (stats.pending > 0) {
        outcomeBits.push(`${stats.pending} pending`);
      }
      const outcomeSummary = outcomeBits.length > 0 ? ` (${outcomeBits.join(", ")})` : "";
      return `${stats.agentName} ran ${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)}${outcomeSummary}`;
    });

    const fallbackActivitySummary =
      unreadCalls.length === 0
        ? "No new agent activity since your last visit."
        : `While you were away, ${agentSummaries.join("; ")}.`;

    const pendingDetails = Array.from(pendingStats.values()).map((stats) => {
      const toolCount = stats.tools.size;
      return `${stats.agentName} (${stats.total} ${pluralize("intent", stats.total)} across ${toolCount} ${pluralize("tool", toolCount)})`;
    });

    const fallbackApprovalSummary =
      pendingCalls.length === 0
        ? "No actions require your approval right now."
        : `You have ${pendingCalls.length} pending ${pluralize("approval", pendingCalls.length)} across ${pendingStats.size} ${pluralize("agent", pendingStats.size)}. ${pendingDetails.join("; ")}.`;

    let activitySummary = fallbackActivitySummary;
    let approvalSummary = fallbackApprovalSummary;

    try {
      const llmSummary = await generateDashboardSummary({
        unreadCalls: unreadSummary,
        pendingCalls: pendingSummary,
        unreadAgents: Array.from(unreadStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          succeeded: stats.succeeded,
          failed: stats.failed,
          pending: stats.pending,
          tools: Array.from(stats.tools),
        })),
        pendingAgents: Array.from(pendingStats.entries()).map(([agentId, stats]) => ({
          agent_id: agentId,
          agent_name: stats.agentName,
          total: stats.total,
          tools: Array.from(stats.tools),
        })),
        totals: {
          unread: unreadCalls.length,
          pending: pendingCalls.length,
        },
      });

      activitySummary = llmSummary.activitySummary;
      approvalSummary = llmSummary.approvalSummary;
    } catch (error) {
      console.error("Failed to generate dashboard summary via OpenAI", error);
      // Fallback summaries are already set above, so we continue gracefully
    }

    res.json({
      activitySummary,
      approvalSummary,
      unreadCount: unreadCalls.length,
      pendingCount: pendingCalls.length,
      unreadAgents: unreadStats.size,
      pendingAgents: pendingStats.size,
      tenantId: tenantDetails?.id ?? tenantScope ?? null,
      tenantName: tenantDetails?.name ?? tenantScope ?? null,
    });
  })
);

app.post(
  "/v1/dashboard/summary/narrate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const payload = narrateSummarySchema.parse(req.body);

    const narrationText = [
      "Here's what happened while you were away.",
      payload.activity_summary.trim(),
      "Here are the items that need your approval.",
      payload.approval_summary.trim(),
    ]
      .filter((part) => part && part.length > 0)
      .map((part) => ensureSentence(part))
      .join(" ");

    let audioBuffer: Buffer;
    try {
      audioBuffer = await synthesizeSpeech(narrationText, {
        voiceId: payload.voice_id,
      });
    } catch (error) {
      console.error("Failed to synthesize ElevenLabs summary narration", error);
      throw new HttpError(502, "speech_synthesis_failed", "Unable to generate narration audio at this time.");
    }

    res.json({
      narration_text: narrationText,
      mime_type: "audio/mpeg",
      audio_base64: audioBuffer.toString("base64"),
    });
  })
);

app.post(
  "/v1/dashboard/narration/speak",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const payload = speakNarrationSchema.parse(req.body ?? {});
    const trimmedMessage = payload.message.trim();

    let audioBuffer: Buffer;
    try {
      audioBuffer = await synthesizeSpeech(trimmedMessage, {
        voiceId: payload.voice_id,
      });
    } catch (error) {
      console.error("Failed to synthesize ElevenLabs ad-hoc narration", error);
      throw new HttpError(
        502,
        "speech_synthesis_failed",
        "Unable to generate narration audio at this time.",
      );
    }

    res.json({
      narration_text: trimmedMessage,
      mime_type: "audio/mpeg",
      audio_base64: audioBuffer.toString("base64"),
    });
  })
);

app.post(
  "/v1/dashboard/assistant/chat",
  authenticateRootAdmin,
  (req, res, next) => {
    void (async () => {
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");

      const flush = () => {
        (res as unknown as { flush?: () => void }).flush?.();
      };

      const tenantScope = getTenantScope(req);
      const sendChunk = (chunk: Record<string, unknown>) => {
        res.write(`${JSON.stringify(chunk)}\n`);
        flush();
      };

      try {
        const payload = dashboardAssistantChatSchema.parse(req.body ?? {});
        const trimmedMessage = payload.message.trim();

        if (!trimmedMessage) {
          sendChunk({ type: "error", error: "message cannot be empty" });
          res.end();
          return;
        }

        let conversation = payload.conversation_id
          ? await prisma.dashboardAssistantConversation.findUnique({
              where: { id: payload.conversation_id },
            })
          : null;

        if (!conversation) {
          conversation = await prisma.dashboardAssistantConversation.create({
            data: {},
          });
        }

        sendChunk({ type: "state", conversation_id: conversation.id });

        const metadataRecord = (payload.metadata ?? {}) as Record<string, unknown>;
        const metadataJson = metadataRecord as Prisma.JsonObject;

        const userMessageRecord = await prisma.dashboardAssistantMessage.create({
          data: {
            conversationId: conversation.id,
            role: "user",
            content: trimmedMessage,
            metadata: metadataJson,
          },
        });

        sendChunk({
          type: "message",
          message: serializeDashboardAssistantMessage(userMessageRecord),
        });

        const [conversationHistory, recentToolCalls, recentApprovals, policyDocuments] =
          await Promise.all([
            prisma.dashboardAssistantMessage.findMany({
              where: { conversationId: conversation.id },
              orderBy: { createdAt: "asc" },
            }),
            prisma.toolCall.findMany({
              where: tenantScope ? { tenantId: tenantScope } : undefined,
              orderBy: { createdAt: "desc" },
              take: 25,
              include: { agent: true },
            }),
            prisma.approval.findMany({
              where: tenantScope ? { tenantId: tenantScope } : undefined,
              orderBy: { createdAt: "desc" },
              take: 25,
              include: { agent: true },
            }),
            loadPolicyDocuments(),
          ]);

        const context: DashboardAssistantContext = {
          intents: recentToolCalls.map((call) => ({
            id: call.id,
            agentId: call.agentId,
            agentName: call.agent?.name ?? call.agentId,
            toolId: call.toolId,
            intent: call.intent,
            status: call.status,
            createdAt: call.createdAt.toISOString(),
            errorCode: call.errorCode,
            errorMessage: call.errorMessage,
            response: call.response,
          })),
          approvals: recentApprovals.map((approval) => ({
            id: approval.id,
            agentId: approval.agentId,
            agentName: approval.agent?.name ?? approval.agentId,
            toolId: approval.toolId,
            status: approval.status,
            kind: approval.kind,
            createdAt: approval.createdAt.toISOString(),
            reason: approval.reason,
          })),
          policies: policyDocuments.map((doc) => ({
            identifier: doc.identifier,
            name: doc.name,
            description: doc.description,
            file: doc.file,
          })),
        } satisfies DashboardAssistantContext;

        const conversationMessages: ConversationMessage[] = conversationHistory.map((message) => ({
          role:
            message.role === "assistant"
              ? "assistant"
              : message.role === "system"
              ? "system"
              : "user",
          content: message.content,
        }));

        const turnResponse = await sendConversationalTurn({
          messages: conversationMessages,
          context,
          metadata: metadataRecord,
        });

        const shouldSpeak = turnResponse.shouldSpeak ?? true;

        const assistantMessageRecord = await prisma.dashboardAssistantMessage.create({
          data: {
            conversationId: conversation.id,
            role: "assistant",
            content: turnResponse.message,
            metadata: {
              shouldSpeak,
              voicePrompt: turnResponse.voicePrompt ?? null,
            } as Prisma.JsonObject,
          },
        });

        sendChunk({
          type: "message",
          message: serializeDashboardAssistantMessage(assistantMessageRecord),
        });

        if (shouldSpeak) {
          try {
            const speechSource =
              typeof turnResponse.voicePrompt === "string" && turnResponse.voicePrompt.trim().length > 0
                ? turnResponse.voicePrompt
                : assistantMessageRecord.content;
            const audioBuffer = await synthesizeSpeech(speechSource);
            sendChunk({
              type: "speech",
              message_id: assistantMessageRecord.id,
              audio_base64: audioBuffer.toString("base64"),
            });
          } catch (error) {
            console.error("Failed to synthesize assistant chat speech", error);
          }
        }

        sendChunk({
          type: "quick_actions",
          quick_actions: buildAssistantQuickActions(context),
        });

        sendChunk({ type: "done" });
      } catch (error) {
        const message =
          error instanceof ZodError
            ? error.errors.map((issue) => issue.message).join(", ")
            : error instanceof Error
            ? error.message
            : "Unexpected error";
        console.error("Dashboard assistant chat failed", error);
        sendChunk({ type: "error", error: message });
      } finally {
        res.end();
      }
    })().catch((error) => {
      console.error("Unhandled error in dashboard assistant chat", error);
      if (!res.writableEnded) {
        res.write(`${JSON.stringify({ type: "error", error: "Internal server error" })}\n`);
        res.end();
      }
      next(error);
    });
  },
);

app.post(
  "/v1/dashboard/agents/:agentId/read-status",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { agentId } = req.params;
    const payload = bulkIntentReadStatusSchema.parse(req.body);
    const tenantScope = getTenantScope(req);

    if (tenantScope) {
      const agent = await prisma.agent.findFirst({
        where: { id: agentId, tenantId: tenantScope },
        select: { id: true },
      });

      if (!agent) {
        throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
      }
    }

    const result = await prisma.toolCall.updateMany({
      where: {
        agentId,
        ...(payload.tool_id ? { toolId: payload.tool_id } : {}),
        ...(tenantScope ? { tenantId: tenantScope } : {}),
      },
      data: payload.read ? { readAt: new Date() } : { readAt: null },
    });

    res.json({ success: true, updatedCount: result.count });
  })
);

app.post(
  "/v1/dashboard/tool-calls/:callId/read-status",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const payload = updateIntentReadStatusSchema.parse(req.body);
    const tenantScope = getTenantScope(req);

    const existing = await prisma.toolCall.findFirst({
      where: {
        id: callId,
        ...(tenantScope ? { tenantId: tenantScope } : {}),
      },
    });

    if (!existing) {
      throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
    }

    const toolCall = await prisma.toolCall.update({
      where: { id: callId },
      data: payload.read ? { readAt: new Date() } : { readAt: null },
    });

    res.json({ success: true, toolCall });
  })
);

app.post(
  "/v1/dashboard/tool-calls/:callId/approve",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const tenantScope = getTenantScope(req);

    const toolCall = await prisma.$transaction(async (tx) => {
      const existing = await tx.toolCall.findUnique({ where: { id: callId } });

      if (!existing || (tenantScope && existing.tenantId !== tenantScope)) {
        throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
      }

      const updated = await tx.toolCall.update({
        where: { id: callId },
        data: {
          status: 'SUCCEEDED',
          completedAt: new Date(),
          readAt: new Date(),
          errorCode: null,
          errorMessage: null,
        }
      });

      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        data: {
          status: ApprovalStatus.APPROVED,
        },
      });

      return updated;
    });

    // Send webhook notification asynchronously
    sendWebhook({
      event: "approval.approved",
      timestamp: new Date().toISOString(),
      data: {
        toolCallId: toolCall.id,
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        status: toolCall.status,
        args: toolCall.args,
        meta: toolCall.meta,
        result: toolCall.response,
      },
    }).catch((err) => {
      console.error("[Webhook] Failed to send approval webhook:", err);
    });

    res.json({ success: true, toolCall });
  })
);

app.post(
  "/v1/dashboard/tool-calls/:callId/deny",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const tenantScope = getTenantScope(req);

    const toolCall = await prisma.$transaction(async (tx) => {
      const existing = await tx.toolCall.findUnique({ where: { id: callId } });

      if (!existing || (tenantScope && existing.tenantId !== tenantScope)) {
        throw new HttpError(404, "tool_call_not_found", "Tool call not found for this tenant.");
      }

      const updated = await tx.toolCall.update({
        where: { id: callId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorCode: 'denied_by_admin',
          errorMessage: 'Denied by admin',
          readAt: new Date(),
        }
      });

      await tx.approval.updateMany({
        where: {
          toolCallId: callId,
          status: ApprovalStatus.PENDING,
          ...(tenantScope ? { tenantId: tenantScope } : {}),
        },
        data: {
          status: ApprovalStatus.DENIED,
        },
      });

      return updated;
    });

    // Send webhook notification asynchronously
    sendWebhook({
      event: "approval.denied",
      timestamp: new Date().toISOString(),
      data: {
        toolCallId: toolCall.id,
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        status: toolCall.status,
        args: toolCall.args,
        meta: toolCall.meta,
        result: toolCall.response,
      },
    }).catch((err) => {
      console.error("[Webhook] Failed to send denial webhook:", err);
    });

    res.json({ success: true, toolCall });
  })
);

app.post(
  "/v1/dashboard/tool-calls/:callId/narrate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const payload = narrateIntentSchema.parse(req.body ?? {});

    const tenantScope = getTenantScope(req);

    const toolCall = await prisma.toolCall.findFirst({
      where: {
        id: callId,
        ...(tenantScope ? { tenantId: tenantScope } : {}),
      },
      include: {
        agent: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!toolCall) {
      throw new HttpError(404, "tool_call_not_found", "Tool call not found.");
    }

    const agentName = toolCall.agent?.name?.trim() || toolCall.agentId || "unknown agent";
    const intentName = toolCall.intent?.trim() || `call to ${toolCall.toolId}`;
    const timestamp = formatNarrationTimestamp(toolCall.createdAt);

    const narrationParts: string[] = [];
    narrationParts.push(
      ensureSentence(
        `Intent ${intentName} from agent ${agentName} ran on ${timestamp} using the ${toolCall.toolId} tool`,
      ),
    );

    narrationParts.push(describeToolCallStatus(toolCall.status));

    if (toolCall.status === ToolCallStatus.FAILED && toolCall.errorMessage) {
      narrationParts.push(ensureSentence(`It failed because ${toolCall.errorMessage}`));
    }

    if (toolCall.status === ToolCallStatus.PENDING) {
      narrationParts.push("It is waiting for your approval.");
    }

    if (toolCall.status === ToolCallStatus.SUCCEEDED) {
      narrationParts.push("No additional action is required.");
    }

    const argsSnippet = toNarrationSnippet(toolCall.args);
    if (argsSnippet) {
      narrationParts.push(ensureSentence(`Inputs: ${argsSnippet}`));
    }

    const responseSnippet = toNarrationSnippet(toolCall.response);
    if (responseSnippet) {
      narrationParts.push(ensureSentence(`Result: ${responseSnippet}`));
    }

    const narrationText = narrationParts.join(" ").replace(/\s+/g, " ").trim();

    let audioBuffer: Buffer;
    try {
      audioBuffer = await synthesizeSpeech(narrationText, {
        voiceId: payload.voice_id,
      });
    } catch (error) {
      console.error("Failed to synthesize ElevenLabs intent narration", error);
      throw new HttpError(502, "speech_synthesis_failed", "Unable to generate narration audio at this time.");
    }

    res.json({
      narration_text: narrationText,
      mime_type: "audio/mpeg",
      audio_base64: audioBuffer.toString("base64"),
    });
  })
);

// Dashboard policy listing endpoint
app.get(
  "/v1/dashboard/policies",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth || auth.kind === "root") {
      throw new HttpError(400, "bad_request", "Tenant session required to list policies");
    }

    const tenantId = auth.tenantId;
    const agentId = req.query.agent_id as string | undefined;

    const where: Prisma.PolicyWhereInput = {
      tenantId,
      isEnabled: true,
    };

    // Filter by agent_id if provided
    if (agentId) {
      where.agentId = agentId;
    }

    const policies = await prisma.policy.findMany({
      where,
      orderBy: [
        { policyIdentifier: "asc" },
        { version: "desc" },
      ],
    });

    res.json({
      policies: policies.map((policy) => ({
        record_id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        is_enabled: policy.isEnabled,
        name: policy.name,
        description: policy.description,
        schema_version: policy.schemaVersion,
        policy_hash: policy.policyHash,
        scope: {
          tenant_id: policy.tenantId,
          agent_id: policy.agentId ?? "*",
          tool_id: policy.toolId ?? "*",
        },
        created_at: policy.createdAt.toISOString(),
        updated_at: policy.updatedAt.toISOString(),
        policy: policy.policyJson,
      })),
    });
  })
);

// Helper function to check if user has access to a tenant
async function userHasTenantAccess(userId: string, tenantId: string): Promise<boolean> {
  const membership = await prisma.tenantMembership.findUnique({
    where: {
      tenantId_userId: {
        tenantId,
        userId,
      },
    },
  });
  return Boolean(membership);
}

// Policy generation endpoint
app.post(
  "/v1/dashboard/policies/generate",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth) {
      throw new HttpError(401, "unauthorized", "Missing authentication");
    }

    const payload = generatePolicySchema.parse(req.body);
    const requestedTenantId = payload.scope.tenant_id;

    let tenantId: string;

    if (auth.kind === "session") {
      // Portal session - use authenticated tenant
      tenantId = auth.tenantId;
      
      // Ensure tenant_id matches authenticated tenant
      if (requestedTenantId !== tenantId) {
        throw new HttpError(403, "forbidden", "Cannot generate policies for a different tenant");
      }
    } else if (auth.kind === "pat") {
      // Personal Access Token - validate user has access to requested tenant
      if (!requestedTenantId) {
        throw new HttpError(400, "bad_request", "tenant_id required when using Personal Access Token");
      }
      
      const hasAccess = await userHasTenantAccess(auth.userId, requestedTenantId);
      if (!hasAccess) {
        throw new HttpError(403, "forbidden", "User not authorized for tenant");
      }
      
      tenantId = requestedTenantId;
    } else if (auth.kind === "root") {
      // Root admin token - allow any tenant when explicitly provided
      if (!requestedTenantId) {
        throw new HttpError(400, "bad_request", "tenant_id required for root admin");
      }
      
      tenantId = requestedTenantId;
    } else {
      throw new HttpError(401, "unauthorized", "Unsupported auth type");
    }

    const systemPrompt = `You are a policy generator for an AI agent gateway system. Generate a complete policy document in JSON format based on the user's description.

POLICY SCHEMA:
{
  "policy_id": "unique-kebab-case-identifier",
  "schema_version": "2024-05-01",
  "name": "Human-readable policy name",
  "description": "Detailed description of what this policy does",
  "scope": {
    "tenant_id": "provided-by-system",
    "agent_id": "*" or "specific-agent-id",
    "tool_id": "*" or "specific-tool-id"
  },
  "default_effect": "allow" | "deny" | "require_approval",
  "rules": [/* array of rule objects */]
}

RULE SCHEMA:
{
  "id": "unique-rule-identifier",
  "description": "What this rule does",
  "phase": "request" | "response" | "both",
  "match": [
    {
      "jsonpath": "$.path.to.field",
      "operator": "operator_name",
      "value": "comparison_value" // or "values": [...] for in/not_in/contains_any
    }
  ],
  "effect": "allow" | "deny" | "require_approval" | "redact",
  "reason": "Human-readable explanation shown to users",
  "redactions": [/* only for effect="redact" */
    {
      "jsonpath": "$.path.to.redact",
      "replacement": "[filtered]"
    }
  ]
}

AVAILABLE OPERATORS:
- equals, not_equals: Exact value match
- in, not_in: Value in/not in array (use "values": [...])
- contains, contains_any: String/array contains (contains_any uses "values": [...])
- prefix, suffix: String starts/ends with
- regex: Regular expression match (value is pattern string)
- exists, not_exists: Field existence check
- greater_than, greater_than_or_equal, less_than, less_than_or_equal: Numeric comparisons
- length_greater_than, length_less_than: String/array length
- hostname_in: URL hostname in list (use "value": ["host1.com", "host2.com"])

JSONPATH EXAMPLES:
- $.args.url - The URL being called
- $.args.method - HTTP method (GET, POST, etc)
- $.args.headers - Request headers object
- $.args.headers['user-agent'] - Specific header
- $.args.payload - Request body
- $.args.payload.amount - Nested field in payload
- $.meta.* - Custom metadata fields (e.g., $.meta.stage, $.meta.total_amount_usd)
- $.http_response.status - Response status code
- $.http_response.body - Response body
- $.http_response.body[*].field - Array element fields

IMPORTANT GUIDELINES:
1. Rules are evaluated in order - FIRST MATCH WINS
2. If no rule matches, default_effect is applied
3. Use "phase": "request" for pre-execution checks
4. Use "phase": "response" for post-execution checks (e.g., redactions)
5. effect="redact" can ONLY be used with phase="response"
6. Match conditions within a rule are ANDed together (all must match)
7. Use descriptive rule IDs (kebab-case) like "allow-stripe-payments" or "deny-excessive-refunds"
8. Provide clear "reason" text - it's shown to users when rules trigger
9. For default deny policies, explicitly allow safe operations
10. For default allow policies, explicitly deny/require approval for risky operations

COMMON PATTERNS:
- Payment limits: Check $.meta.total_amount_usd with greater_than operator
- URL restrictions: Use hostname_in to whitelist/blacklist domains
- Quantity limits: Check $.args.payload.quantity with numeric operators
- Time-based rules: Check $.meta.days_since_delivery for refund windows
- Stage-based routing: Use $.meta.stage with equals to identify workflow steps
- User agent blocking: Use $.args.headers['user-agent'] with regex

Return ONLY valid JSON. Do not include markdown code blocks or explanations.`;

    try {
      const completion = await openai.chat.completions.create({
        model: "gpt-4-turbo-preview",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: payload.description },
        ],
        temperature: 0.3,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;

      if (!generatedContent) {
        throw new HttpError(500, "generation_failed", "OpenAI returned empty response");
      }

      // Strip markdown code blocks if present
      generatedContent = generatedContent.replace(/^```json\n?/i, "").replace(/\n?```$/i, "").trim();

      // Parse the generated JSON
      let policyDocument: unknown;
      try {
        policyDocument = JSON.parse(generatedContent);
      } catch (parseError) {
        console.error("Failed to parse generated policy JSON:", parseError);
        throw new HttpError(500, "invalid_json", "Generated policy is not valid JSON");
      }

      // Validate against schema
      const validatedPolicy = policyDocumentSchema.parse(policyDocument);

      // Override scope to ensure it matches the request
      validatedPolicy.scope.tenant_id = tenantId;
      if (payload.scope.agent_id) {
        validatedPolicy.scope.agent_id = payload.scope.agent_id;
      }
      if (payload.scope.tool_id) {
        validatedPolicy.scope.tool_id = payload.scope.tool_id;
      }

      res.json({
        success: true,
        policy: validatedPolicy,
      });
    } catch (error) {
      if (error instanceof ZodError) {
        throw new HttpError(500, "validation_failed", `Generated policy failed validation: ${error.message}`);
      }
      if (error instanceof HttpError) {
        throw error;
      }
      console.error("Policy generation error:", error);
      throw new HttpError(500, "generation_error", "Failed to generate policy");
    }
  })
);

/**
 * POST /v1/dashboard/policies
 * Create a new policy (when no policy exists for this agent)
 */
app.post(
  '/v1/dashboard/policies',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { policy, is_enabled = true } = req.body;

    // Validate policy structure using existing schema
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, 'forbidden', 'Cannot create policy for different tenant');
    }

    // Check if policy already exists for this agent
    const existingPolicy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        isEnabled: true,
      },
    });

    if (existingPolicy) {
      throw new HttpError(409, 'conflict', 'Policy already exists for this agent. Use update endpoint instead.');
    }

    // Verify tenant exists
    const tenant = await prisma.tenant.findUnique({
      where: { id: auth.tenantId },
    });

    if (!tenant) {
      throw new HttpError(404, 'not_found', 'Tenant not found');
    }

    // If agent_id specified, verify it exists
    if (validatedPolicy.scope.agent_id && validatedPolicy.scope.agent_id !== '*') {
      const agent = await prisma.agent.findFirst({
        where: {
          id: validatedPolicy.scope.agent_id,
          tenantId: auth.tenantId,
        },
      });

      if (!agent) {
        throw new HttpError(404, 'not_found', `Agent ${validatedPolicy.scope.agent_id} not found`);
      }
    }

    // Get the latest version for this policy identifier to increment it
    const latestVersion = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        policyIdentifier: validatedPolicy.policy_id,
      },
      orderBy: { version: 'desc' },
      select: { version: true },
    });

    // Create new policy
    const newPolicy = await prisma.policy.create({
      data: {
        policyIdentifier: validatedPolicy.policy_id,
        version: (latestVersion?.version ?? 0) + 1,
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        toolId: validatedPolicy.scope.tool_id === '*' ? null : validatedPolicy.scope.tool_id,
        name: validatedPolicy.name,
        description: validatedPolicy.description,
        schemaVersion: validatedPolicy.schema_version,
        policyJson: validatedPolicy as any, // Store full policy
        isEnabled: is_enabled,
      },
    });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        eventType: 'POLICY_CREATED',
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          version: newPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} created via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: newPolicy.id,
        policy_id: newPolicy.policyIdentifier,
        version: newPolicy.version,
        is_enabled: newPolicy.isEnabled,
        created_at: newPolicy.createdAt,
      },
      message: 'Policy created successfully',
    });
  })
);

/**
 * GET /v1/dashboard/policies/:agentId
 * Get the active policy for a specific agent
 */
app.get(
  '/v1/dashboard/policies/:agentId',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agentId } = req.params;

    // Find the active policy for this agent
    const policy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agentId === '*' ? null : agentId,
        isEnabled: true,
      },
      orderBy: {
        version: 'desc', // Get latest version
      },
    });

    if (!policy) {
      res.json({
        success: true,
        policy: null,
        message: 'No policy found for this agent',
      });
      return;
    }

    res.json({
      success: true,
      policy: {
        id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        tenant_id: policy.tenantId,
        agent_id: policy.agentId || '*',
        name: policy.name,
        description: policy.description,
        policy_data: policy.policyJson, // Full PolicyDocument
        is_enabled: policy.isEnabled,
        created_at: policy.createdAt,
      },
    });
  })
);

/**
 * PUT /v1/dashboard/policies/:policyId
 * Update an existing policy (overwrites with new version)
 */
app.put(
  '/v1/dashboard/policies/:policyId',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { policyId } = req.params;
    const { policy } = req.body;

    // Validate policy structure
    const validatedPolicy = policyDocumentSchema.parse(policy);

    // Verify tenant matches
    if (validatedPolicy.scope.tenant_id !== auth.tenantId) {
      throw new HttpError(403, 'forbidden', 'Cannot update policy for different tenant');
    }

    // Verify policy_id matches
    if (validatedPolicy.policy_id !== policyId) {
      throw new HttpError(400, 'bad_request', 'Policy ID mismatch');
    }

    // Find existing policy for this agent
    const existingPolicy = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        isEnabled: true,
      },
      orderBy: {
        version: 'desc', // Get latest version
      },
    });

    if (!existingPolicy) {
      throw new HttpError(404, 'not_found', 'Policy not found for this agent. Use create endpoint for new policies.');
    }

    // Disable old version
    await prisma.policy.update({
      where: { id: existingPolicy.id },
      data: { isEnabled: false },
    });

    // Create new version
    const updatedPolicy = await prisma.policy.create({
      data: {
        policyIdentifier: validatedPolicy.policy_id,
        version: existingPolicy.version + 1, // Increment version
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        toolId: validatedPolicy.scope.tool_id === '*' ? null : validatedPolicy.scope.tool_id,
        name: validatedPolicy.name,
        description: validatedPolicy.description,
        schemaVersion: validatedPolicy.schema_version,
        policyJson: validatedPolicy as any,
        isEnabled: true,
      },
    });

    // Log audit event
    await prisma.auditLog.create({
      data: {
        tenantId: auth.tenantId,
        agentId: validatedPolicy.scope.agent_id === '*' ? null : validatedPolicy.scope.agent_id,
        eventType: 'POLICY_UPDATED',
        success: true,
        metadata: {
          policy_id: validatedPolicy.policy_id,
          old_version: existingPolicy.version,
          new_version: updatedPolicy.version,
          message: `Policy ${validatedPolicy.policy_id} updated via dashboard`,
        },
      },
    });

    res.json({
      success: true,
      policy: {
        id: updatedPolicy.id,
        policy_id: updatedPolicy.policyIdentifier,
        version: updatedPolicy.version,
        is_enabled: updatedPolicy.isEnabled,
        updated_at: updatedPolicy.createdAt,
      },
      message: 'Policy updated successfully',
    });
  })
);

/**
 * POST /v1/dashboard/tests/generate
 * Generate test scenarios for a policy using LLM
 */
app.post(
  '/v1/dashboard/tests/generate',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agent_id, description, num_tests = 5 } = req.body;

    if (!agent_id || !description) {
      throw new HttpError(400, 'bad_request', 'agent_id and description are required');
    }

    // Validate num_tests range
    const testCount = Math.min(Math.max(parseInt(num_tests), 1), 10);

    // Load the agent's policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: 'desc' },
    });

    if (!policyRecord) {
      throw new HttpError(404, 'not_found', 'No policy found for this agent');
    }

    const policy = policyRecord.policyJson as any;

    // Create system prompt for test generation
    const systemPrompt = `You are a test scenario generator for AI agent policies. Generate exactly ${testCount} test scenarios to validate policy rules.

POLICY CONTEXT:
${JSON.stringify(policy, null, 2)}

Generate test scenarios as JSON array with this structure:
[
  {
    "name": "Test name describing what's being tested",
    "description": "Detailed description of the test scenario",
    "phase": "request" or "response",
    "mock_data": {
      "args": { /* request arguments like url, method, headers, payload */ },
      "meta": { /* metadata like amounts, counts, custom fields */ },
      "http_response": { /* only for response phase tests */ }
    },
    "expected_effect": "allow" | "deny" | "require_approval" | "redact",
    "expected_reason": "Why this effect should occur"
  }
]

IMPORTANT RULES:
1. Generate EXACTLY ${testCount} diverse test scenarios
2. Cover different policy rules - test each rule at least once if possible
3. Include both positive tests (rule matches) and negative tests (rule doesn't match)
4. Use realistic mock data that matches the policy's domain
5. Ensure mock_data contains fields that the policy rules check (JSONPath targets)
6. For numeric operators, use values that will trigger the condition
7. For URL checks, use realistic URLs that match the policy domain
8. For metadata fields, use appropriate field names from the policy rules
9. Make test names concise but descriptive (under 60 characters)
10. Vary the expected effects across tests (don't make all tests have the same effect)

Return ONLY the JSON array with exactly ${testCount} test scenarios, no markdown or explanations.`;

    const userPrompt = `Generate ${testCount} test scenarios for: ${description}

Create diverse test cases that validate the policy rules work correctly.`;

    try {
      const completion = await openai.chat.completions.create({
        model: 'gpt-4-turbo-preview',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.4,
        max_tokens: 4096,
      });

      let generatedContent = completion.choices[0]?.message?.content;
      if (!generatedContent) {
        throw new HttpError(500, 'generation_failed', 'OpenAI returned empty response');
      }

      // Clean up response
      generatedContent = generatedContent
        .replace(/^```json\n?/i, '')
        .replace(/^```\n?/i, '')
        .replace(/\n?```$/i, '')
        .trim();

      // Parse tests
      let testScenarios;
      try {
        testScenarios = JSON.parse(generatedContent);
      } catch (parseError) {
        throw new HttpError(500, 'invalid_json', 'Generated tests are not valid JSON');
      }

      // Validate structure
      if (!Array.isArray(testScenarios)) {
        throw new HttpError(500, 'invalid_structure', 'Generated tests must be an array');
      }

      // Validate we got the right number
      if (testScenarios.length !== testCount) {
        console.warn(`Expected ${testCount} tests, got ${testScenarios.length}`);
      }

      res.json({
        success: true,
        tests: testScenarios,
        policy_id: policy.policy_id,
        agent_id: agent_id,
        requested_count: testCount,
        generated_count: testScenarios.length,
      });
    } catch (error) {
      console.error('Error generating tests:', error);
      
      if (error instanceof Error && error.message.includes('OpenAI')) {
        throw new HttpError(502, 'llm_error', error.message);
      }
      
      throw error;
    }
  })
);

/**
 * POST /v1/dashboard/tests
 * Save a test scenario to database
 */
app.post(
  '/v1/dashboard/tests',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agent_id, test_scenario } = req.body;

    if (!agent_id || !test_scenario) {
      throw new HttpError(400, 'bad_request', 'agent_id and test_scenario are required');
    }

    // Save to database
    const savedTest = await prisma.testScenario.create({
      data: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        name: test_scenario.name,
        description: test_scenario.description,
        phase: test_scenario.phase,
        mockData: test_scenario.mock_data,
        expectedEffect: test_scenario.expected_effect,
        expectedReason: test_scenario.expected_reason,
      },
    });

    res.json({
      success: true,
      test_id: savedTest.id,
    });
  })
);

/**
 * GET /v1/dashboard/tests
 * Get all test scenarios for an agent
 */
app.get(
  '/v1/dashboard/tests',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agent_id } = req.query;

    if (!agent_id || typeof agent_id !== 'string') {
      throw new HttpError(400, 'bad_request', 'agent_id is required');
    }

    const tests = await prisma.testScenario.findMany({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    res.json({
      success: true,
      tests: tests.map(t => ({
        id: t.id,
        name: t.name,
        description: t.description,
        phase: t.phase,
        mock_data: t.mockData,
        expected_effect: t.expectedEffect,
        expected_reason: t.expectedReason,
        created_at: t.createdAt,
      })),
      count: tests.length,
    });
  })
);

/**
 * DELETE /v1/dashboard/tests/:test_id
 * Delete a test scenario
 */
app.delete(
  '/v1/dashboard/tests/:test_id',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { test_id } = req.params;

    await prisma.testScenario.delete({
      where: {
        id: test_id,
        tenantId: auth.tenantId, // Ensure user owns this test
      },
    });

    res.json({
      success: true,
    });
  })
);

/**
 * POST /v1/dashboard/tests/evaluate
 * Evaluate test scenarios against agent's policy
 */
app.post(
  '/v1/dashboard/tests/evaluate',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agent_id, test_ids } = req.body;

    if (!agent_id) {
      throw new HttpError(400, 'bad_request', 'agent_id is required');
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: 'desc' },
    });

    if (!policyRecord) {
      throw new HttpError(404, 'not_found', 'No policy found for this agent');
    }

    const policy = policyRecord.policyJson as any;

    // Load tests to evaluate
    let testsToEvaluate;
    if (test_ids && test_ids.length > 0) {
      // Evaluate specific tests
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          id: { in: test_ids },
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
      });
    } else {
      // Evaluate all tests for this agent
      testsToEvaluate = await prisma.testScenario.findMany({
        where: {
          tenantId: auth.tenantId,
          agentId: agent_id,
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    if (testsToEvaluate.length === 0) {
      throw new HttpError(404, 'not_found', 'No tests found for this agent');
    }

    // Import policy evaluation engine
    const { evaluatePolicies } = await import('./policies/engine');

    // Evaluate each test
    const results = await Promise.all(
      testsToEvaluate.map(async (test) => {
        try {
          // Create evaluation context
          const context = {
            tenantId: auth.tenantId,
            agentId: agent_id,
            toolId: 'test-tool',
            phase: test.phase as 'request' | 'response',
            payload: test.mockData as unknown as Record<string, unknown>,
          };

          // Load active policies for evaluation
          const activePolicies = await import('./policies/engine').then(m => 
            m.loadActivePolicies(auth.tenantId, agent_id, 'test-tool')
          );

          // Evaluate policy
          const evaluation = evaluatePolicies(activePolicies, context);

          // Determine if test passed
          const passed = evaluation.decision.effect === test.expectedEffect;

          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: evaluation.decision.effect,
            actual_reason: evaluation.decision.reason,
            matched_rule: evaluation.decision.rule,
            passed: passed,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
          };
        } catch (error) {
          return {
            test_id: test.id,
            test_name: test.name,
            test_description: test.description,
            expected_effect: test.expectedEffect,
            expected_reason: test.expectedReason,
            actual_effect: 'error',
            actual_reason: error instanceof Error ? error.message : 'Evaluation failed',
            matched_rule: null,
            passed: false,
            phase: test.phase,
            mock_data: test.mockData,
            evaluated_at: new Date().toISOString(),
            error: true,
          };
        }
      })
    );

    // Calculate summary statistics
    const totalTests = results.length;
    const passedTests = results.filter(r => r.passed).length;
    const failedTests = results.filter(r => !r.passed && !r.error).length;
    const errorTests = results.filter(r => r.error).length;

    res.json({
      success: true,
      agent_id: agent_id,
      policy_id: policy.policy_id,
      policy_name: policy.name,
      summary: {
        total: totalTests,
        passed: passedTests,
        failed: failedTests,
        errors: errorTests,
        pass_rate: totalTests > 0 ? ((passedTests / totalTests) * 100).toFixed(1) : '0',
      },
      results: results,
      evaluated_at: new Date().toISOString(),
    });
  })
);

/**
 * POST /v1/dashboard/tests/evaluate-single
 * Evaluate a single test scenario or custom data
 */
app.post(
  '/v1/dashboard/tests/evaluate-single',
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    
    if (!auth || auth.kind === 'root') {
      throw new HttpError(400, 'bad_request', 'Tenant session required');
    }

    const { agent_id, test_data } = req.body;

    if (!agent_id || !test_data) {
      throw new HttpError(400, 'bad_request', 'agent_id and test_data are required');
    }

    // Load the agent's active policy
    const policyRecord = await prisma.policy.findFirst({
      where: {
        tenantId: auth.tenantId,
        agentId: agent_id,
        isEnabled: true,
      },
      orderBy: { version: 'desc' },
    });

    if (!policyRecord) {
      throw new HttpError(404, 'not_found', 'No policy found for this agent');
    }

    const policy = policyRecord.policyJson as any;

    // Import policy evaluation engine
    const { evaluatePolicies, loadActivePolicies } = await import('./policies/engine');

    try {
      // Create evaluation context
      const context = {
        tenantId: auth.tenantId,
        agentId: agent_id,
        toolId: test_data.tool_id || 'test-tool',
        phase: test_data.phase || 'request',
        payload: test_data.payload,
      };

      // Load active policies for evaluation
      const activePolicies = await loadActivePolicies(auth.tenantId, agent_id, test_data.tool_id || 'test-tool');

      // Evaluate policy
      const evaluation = evaluatePolicies(activePolicies, context);

      res.json({
        success: true,
        agent_id: agent_id,
        policy_id: policy.policy_id,
        evaluation: {
          effect: evaluation.decision.effect,
          reason: evaluation.decision.reason,
          matched_rule: evaluation.decision.rule,
          evaluated_rules: evaluation.decision.policy?.ruleSet || [],
        },
        evaluated_at: new Date().toISOString(),
      });
    } catch (error) {
      throw new HttpError(500, 'evaluation_failed', 
        error instanceof Error ? error.message : 'Evaluation failed'
      );
    }
  })
);

// Helper functions
function getAgentColor(agentId: string): string {
  const colors = [
    'from-blue-600 to-blue-800',
    'from-purple-600 to-purple-800',
    'from-green-600 to-green-800',
    'from-orange-600 to-orange-800',
    'from-pink-600 to-pink-800',
    'from-indigo-600 to-indigo-800'
  ];
  
  // Use agentId hash to consistently assign colors
  let hash = 0;
  for (let i = 0; i < agentId.length; i++) {
    hash = ((hash << 5) - hash + agentId.charCodeAt(i)) & 0xffffffff;
  }

  return colors[Math.abs(hash) % colors.length];
}

type DashboardAssistantQuickAction = {
  id: string;
  label: string;
  kind: "chat" | "narrate_intent";
  message?: string;
  intent_id?: string;
};

function serializeDashboardAssistantMessage(
  message: DashboardAssistantMessageModel,
): {
  id: string;
  role: string;
  content: string;
  created_at: string;
  metadata?: Prisma.JsonValue;
} {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    created_at: message.createdAt.toISOString(),
    metadata: message.metadata ?? undefined,
  };
}


function buildAssistantQuickActions(context: DashboardAssistantContext): DashboardAssistantQuickAction[] {
  const actions: DashboardAssistantQuickAction[] = [];

  if (context.intents?.length > 0) {
    actions.push({
      id: "summarize-unread-intents",
      label: "Summarize unread intents",
      kind: "chat",
      message: "Summarize the unread intents and highlight anything that changed while I was away.",
    });

    context.intents.slice(0, 3).forEach((intent) => {
      const labelSource = intent.intent && intent.intent.length > 0 ? intent.intent : intent.toolId;
      const safeLabel = labelSource && labelSource.length > 0 ? labelSource : intent.id;
      const label = `Explain ${truncateText(safeLabel, 48)}`;
      const detailMessage = `Give me more detail about intent ${safeLabel} from agent ${intent.agentName}.`;

      actions.push({
        id: `intent-${intent.id}`,
        label,
        kind: "chat",
        message: detailMessage,
        intent_id: typeof intent.id === "string" ? intent.id : undefined,
      });
    });
  }

  if (context.approvals?.length > 0) {
    actions.push({
      id: "pending-approvals",
      label: "Review pending approvals",
      kind: "chat",
      message: "Walk me through the pending approvals that still need my attention.",
    });
  }

  const policyActions = context.policies?.slice(0, 2) ?? [];
  for (const policy of policyActions) {
    const resolvedName = policy.name && policy.name.length > 0 ? policy.name : policy.identifier;
    const policyLabel = `Explain policy ${truncateText(resolvedName, 42)}`;
    const policyMessage = `Explain the policy ${resolvedName} and when it applies to my agents.`;

    actions.push({
      id: `policy-${policy.identifier || resolvedName}`,
      label: policyLabel,
      kind: "chat",
      message: policyMessage,
    });
  }

  return actions.slice(0, 8);
}

function ensureSentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }

  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function describeToolCallStatus(status: ToolCallStatus): string {
  switch (status) {
    case ToolCallStatus.SUCCEEDED:
      return "It completed successfully.";
    case ToolCallStatus.FAILED:
      return "It did not complete successfully.";
    case ToolCallStatus.PENDING:
      return "It is pending review.";
    default:
      return `Current status is ${String(status).toLowerCase()}.`;
  }
}

function formatNarrationTimestamp(date: Date): string {
  return date.toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

function toNarrationSnippet(value: Prisma.JsonValue | null | undefined, maxLength = 320): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value);
    if (!serialized) {
      return null;
    }

    const normalized = serialized.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }

    if (normalized.length <= maxLength) {
      return normalized;
    }

    return `${normalized.slice(0, maxLength - 3)}...`;
  } catch (error) {
    console.error('Failed to summarize JSON value for narration', error);
    return null;
  }
}

function formatTimestamp(date: Date): string {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });
}

function pluralize(word: string, count: number): string {
  return count === 1 ? word : `${word}s`;
}

type DashboardSummaryCall = {
  id: string;
  tenant_id: string;
  agent_id: string;
  agent_name: string;
  tool_id: string;
  intent: string | null;
  status: ToolCallStatus;
  created_at: string;
  args_preview: string | null;
  result_preview: string | null;
  error_code: string | null;
  error_message: string | null;
  policy_identifier: string | null;
  policy_name: string | null;
  policy_version: number | null;
  policy_description: string | null;
};

type DashboardSummaryAgentMetrics = {
  agent_id: string;
  agent_name: string;
  total: number;
  tools: string[];
};

type DashboardSummaryAgentActivityMetrics = DashboardSummaryAgentMetrics & {
  succeeded: number;
  failed: number;
  pending: number;
};

type DashboardSummaryPayload = {
  unreadCalls: DashboardSummaryCall[];
  pendingCalls: DashboardSummaryCall[];
  unreadAgents: DashboardSummaryAgentActivityMetrics[];
  pendingAgents: DashboardSummaryAgentMetrics[];
  totals: {
    unread: number;
    pending: number;
  };
};

type PolicyLookupCandidate = {
  tenantId: string;
  policyIdentifier: string;
};

type PolicyDetails = {
  identifier: string;
  name: string;
  version: number;
  description: string | null;
};

const dashboardSummarySchema = z.object({
  activity_summary: z.string(),
  approval_summary: z.string(),
});

const dashboardSummaryResponseFormat = zodTextFormat(
  dashboardSummarySchema,
  "dashboard_summary",
);

function truncateText(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

function serializeJsonValue(
  value: Prisma.JsonValue | null | undefined,
  maxLength = 400,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const candidate = value as unknown;
  if (candidate === Prisma.DbNull || candidate === Prisma.JsonNull) {
    return null;
  }

  try {
    const text = JSON.stringify(value);
    if (text.length > maxLength) {
      return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
    }

    return text;
  } catch {
    return null;
  }
}

function extractPolicyIdentifier(reason: string | null | undefined): string | null {
  if (!reason) {
    return null;
  }

  const policyMatch = reason.match(/Policy\s+([A-Za-z0-9_.:-]+)/i);
  if (policyMatch && policyMatch[1]) {
    return policyMatch[1];
  }

  const defaultMatch = reason.match(/Default policy effect \([^)]*\) for ([A-Za-z0-9_.:-]+)/i);
  if (defaultMatch && defaultMatch[1]) {
    return defaultMatch[1];
  }

  return null;
}

async function resolvePolicyDetailsForCalls(
  candidates: PolicyLookupCandidate[],
): Promise<Map<string, PolicyDetails>> {
  const grouped = new Map<string, Set<string>>();

  for (const candidate of candidates) {
    const identifier = candidate.policyIdentifier.trim();
    if (!identifier) {
      continue;
    }

    const existing = grouped.get(candidate.tenantId) ?? new Set<string>();
    existing.add(identifier);
    grouped.set(candidate.tenantId, existing);
  }

  if (grouped.size === 0) {
    return new Map();
  }

  const results = new Map<string, PolicyDetails>();

  for (const [tenantId, identifiers] of grouped.entries()) {
    if (identifiers.size === 0) {
      continue;
    }

    const policies = await prisma.policy.findMany({
      where: {
        tenantId,
        policyIdentifier: { in: Array.from(identifiers) },
      },
      orderBy: [{ version: "desc" }],
    });

    for (const policy of policies) {
      const key = `${tenantId}:${policy.policyIdentifier}`;
      if (results.has(key)) {
        continue;
      }

      results.set(key, {
        identifier: policy.policyIdentifier,
        name: policy.name || policy.policyIdentifier,
        version: policy.version,
        description: policy.description ?? null,
      });
    }
  }

  return results;
}

async function generateDashboardSummary(
  payload: DashboardSummaryPayload,
): Promise<{ activitySummary: string; approvalSummary: string }> {
  const systemPrompt = [
    "You create admin-facing summaries of agent tool call activity.",
    "Write two clear paragraphs: one about unread activity and one about approvals.",
    "Highlight notable agents, tools, counts, statuses, and any policies blocking progress.",
    "Use only the provided data, keep each paragraph under 120 words, respond in JSON, and avoid markdown.",
  ].join("\n");

  try {
    const response = await openai.responses.parse({
      model: "gpt-4o-mini",
      max_output_tokens: 300,
      input: [
        {
          role: "system",
          content: systemPrompt,
        },
        {
          role: "user",
          content: JSON.stringify(payload, null, 2),
        },
      ],
      text: {
        format: dashboardSummaryResponseFormat,
      },
    });

    const parsed = response.output_parsed;
    if (!parsed) {
      throw new Error("OpenAI response did not include required summary fields");
    }

    return {
      activitySummary: parsed.activity_summary.trim(),
      approvalSummary: parsed.approval_summary.trim(),
    };
  } catch (error) {
    // Handle OpenAI quota limits gracefully
    if (error instanceof Error && (error.message.includes('quota') || error.message.includes('429'))) {
      console.warn('OpenAI quota exceeded, using fallback summary');
      return {
        activitySummary: `Dashboard shows ${payload.unreadCalls.length} unread tool calls and ${payload.pendingCalls.length} pending approvals. Review the activity feed for details.`,
        approvalSummary: `There are ${payload.pendingCalls.length} pending approvals requiring attention. Check the approvals section for more information.`,
      };
    }
    
    // Re-throw other errors
    throw error;
  }
}

app.post(
  "/v1/agents/register",
  authenticateTenantApiKey,
  asyncHandler(async (req, res) => {
    const payload = registerAgentSchema.parse(req.body);
    const auditContext = extractAuditContext(req);
    const bodyWithTenant = req.body as { tenant_id?: string; tenant_name?: string };
    const tenantId = bodyWithTenant.tenant_id ?? payload.tenant_id!;
    const tenantName = bodyWithTenant.tenant_name ?? payload.tenant_name ?? null;
    const normalizedAgentName = payload.agent_name?.trim();
    const agentName = normalizedAgentName && normalizedAgentName.length > 0 ? normalizedAgentName : null;

    let agentId: string;
    let hasExistingAgent = false;

    if (payload.agent_id) {
      agentId = payload.agent_id;
      const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

      if (!agentRecord || agentRecord.tenantId !== tenantId) {
        const errorCode = !agentRecord ? "agent_not_found" : "agent_tenant_conflict";

        logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_FAILURE, {
          tenantId,
          agentId,
          success: false,
          errorCode,
          metadata: !agentRecord
            ? undefined
            : {
                existingTenantId: agentRecord.tenantId,
              },
        }, auditContext);

        if (!agentRecord) {
          throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
        }

        throw new HttpError(
          409,
          "agent_tenant_conflict",
          "Agent already registered under a different tenant.",
        );
      }

      hasExistingAgent = true;
    } else {
      let generatedId = randomUUID();

      // Extremely low probability of collision, but retry if it occurs
      while (await prisma.agent.findUnique({ where: { id: generatedId } })) {
        generatedId = randomUUID();
      }

      agentId = generatedId;
    }

    try {
      const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
      assertPublicKeyLength(decodedKey);
    } catch (error) {
      const errorCode = error instanceof Base64ValidationError ? "invalid_public_key_format" : "invalid_public_key";

      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_FAILURE, {
        tenantId,
        agentId,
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

    // Log registration attempt
    logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_ATTEMPT, {
      tenantId,
      agentId,
      success: false,
      metadata: {
        publicKeyLength: payload.agent_pubkey_b64url.length,
        hasExistingAgent,
      },
    }, auditContext);

    let createdKey = false;
    let createdAgent = false;
    let registrationTimestamp: Date | null = null;

    try {
      await prisma.$transaction(async (tx) => {
        // Tenant must already exist (verified by API key authentication)
        const agentRecord = await tx.agent.findUnique({ where: { id: agentId } });
        const now = new Date();

        if (!agentRecord) {
          createdAgent = true;
          await tx.agent.create({
            data: {
              id: agentId,
              tenantId,
              name: agentName,
              slug: null,
              registeredAt: now,
            },
          });
          registrationTimestamp = now;
        } else {
          const updates: Prisma.AgentUpdateInput = {};

          if (agentName && agentRecord.name !== agentName) {
            updates.name = agentName;
          }

          if (!agentRecord.registeredAt) {
            updates.registeredAt = now;
            registrationTimestamp = now;
          }

          if (Object.keys(updates).length > 0) {
            await tx.agent.update({
              where: { id: agentId },
              data: updates,
            });
          }
        }

        const existingKey = await tx.agentKey.findFirst({
          where: {
            agentId,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        if (!existingKey) {
          createdKey = true;
          await tx.agentKey.create({
            data: {
              agentId,
              pubkeyB64url: payload.agent_pubkey_b64url,
            },
          });

          if (!registrationTimestamp) {
            const now = new Date();
            registrationTimestamp = now;
            await tx.agent.update({
              where: { id: agentId },
              data: { registeredAt: now },
            });
          }
        }
      });

      // Log successful registration
      logAuditEventAsync(AUDIT_EVENTS.AGENT_REGISTER_SUCCESS, {
        tenantId,
        agentId,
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
          tenantId,
          agentId,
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
        tenantId,
        agentId,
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

    const agentRecord = await prisma.agent.findUnique({
      where: { id: agentId },
      select: { name: true },
    });

    res.status(createdKey ? 201 : 200).json({
      agent_id: agentId,
      agent_name: agentRecord?.name ?? agentName ?? agentId,
      tenant_id: tenantId,
      tenant_name: tenantName ?? undefined,
    });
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
  "/v1/policies/submit",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const auditContext = extractAuditContext(req);
    let payload: z.infer<typeof policySubmissionSchema>;

    try {
      payload = policySubmissionSchema.parse(req.body);
    } catch (error) {
      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "invalid_request",
          metadata: { validationError: error instanceof Error ? error.message : String(error) },
        },
        auditContext,
      );

      throw error;
    }

    const policy = payload.policy;

    if (policy.scope.tenant_id !== req.auth.tenantId) {
      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "tenant_mismatch",
          metadata: { policyId: policy.policy_id, scopeTenant: policy.scope.tenant_id },
        },
        auditContext,
      );

      throw new HttpError(403, "tenant_mismatch", "Policies may only target the authenticated tenant.");
    }

    let scopedAgentId: string | null = null;

    if (policy.scope.agent_id !== "*") {
      scopedAgentId = policy.scope.agent_id;

      if (policy.scope.agent_id !== req.auth.agentId) {
        const scopedAgent = await prisma.agent.findUnique({ where: { id: policy.scope.agent_id } });

        if (!scopedAgent || scopedAgent.tenantId !== req.auth.tenantId) {
          logAuditEventAsync(
            AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
            {
              tenantId: req.auth.tenantId,
              agentId: req.auth.agentId,
              success: false,
              errorCode: "agent_scope_invalid",
              metadata: { policyId: policy.policy_id, scopedAgentId: policy.scope.agent_id },
            },
            auditContext,
          );

          throw new HttpError(403, "agent_scope_invalid", "Specified agent scope is not part of the tenant.");
        }
      }
    }

    const toolScope = policy.scope.tool_id === "*" ? null : policy.scope.tool_id;

    const { subjectPublicKey } = await verifyAgentCertificate(
      req,
      payload.certificate,
      payload.certificate_signature_b64url,
    );

    const policySignature = decodeBase64Url(payload.policy_signature_b64url);
    assertSignatureLength(policySignature);

    const canonicalPolicy = canonicalize(policy);
    const policyBytes = textEncoder.encode(canonicalPolicy);
    const signatureValid = await verifyEd25519(policySignature, policyBytes, subjectPublicKey);

    if (!signatureValid) {
      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "policy_signature_invalid",
          metadata: { policyId: policy.policy_id },
        },
        auditContext,
      );

      throw new HttpError(401, "policy_signature_invalid", "Policy signature verification failed.");
    }

    const policyHash = createHash("sha256").update(policyBytes).digest("hex");
    const isEnabled = payload.is_enabled ?? true;
    const policyIdentifier = policy.policy_id;

    try {
      const createdPolicy = await prisma.$transaction(async (tx) => {
        const latest = await tx.policy.findFirst({
          where: { tenantId: req.auth!.tenantId, policyIdentifier },
          orderBy: { version: "desc" },
        });

        if (isEnabled) {
          await tx.policy.updateMany({
            where: { tenantId: req.auth!.tenantId, policyIdentifier, isEnabled: true },
            data: { isEnabled: false },
          });
        }

        const created = await tx.policy.create({
          data: {
            tenantId: req.auth!.tenantId,
            agentId: scopedAgentId,
            createdByAgentId: req.auth!.agentId,
            policyIdentifier,
            toolId: toolScope,
            name: policy.name,
            description: policy.description ?? null,
            schemaVersion: policy.schema_version,
            policyHash,
            version: (latest?.version ?? 0) + 1,
            isEnabled,
            policyJson: policy as Prisma.InputJsonValue,
          },
        });

        return created;
      });

      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_SUCCESS,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: true,
          metadata: {
            policyId: createdPolicy.policyIdentifier,
            version: createdPolicy.version,
            enabled: createdPolicy.isEnabled,
          },
        },
        auditContext,
      );

      res.status(201).json({
        record_id: createdPolicy.id,
        policy_id: createdPolicy.policyIdentifier,
        version: createdPolicy.version,
        is_enabled: createdPolicy.isEnabled,
        policy_hash: createdPolicy.policyHash,
        name: createdPolicy.name,
        schema_version: createdPolicy.schemaVersion,
        scope: {
          tenant_id: createdPolicy.tenantId,
          agent_id: createdPolicy.agentId ?? "*",
          tool_id: createdPolicy.toolId ?? "*",
        },
        created_at: createdPolicy.createdAt.toISOString(),
        updated_at: createdPolicy.updatedAt.toISOString(),
      });
    } catch (error) {
      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "database_error",
          metadata: {
            policyId: policyIdentifier,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
        },
        auditContext,
      );

      throw error;
    }
  }),
);

app.get(
  "/v1/policies",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const query = listPoliciesQuerySchema.parse(req.query);
    const where: Prisma.PolicyWhereInput = {
      tenantId: req.auth.tenantId,
    };

    if (!query.include_disabled) {
      where.isEnabled = true;
    }

    if (query.policy_id) {
      where.policyIdentifier = query.policy_id;
    }

    if (query.tool_id) {
      where.toolId = query.tool_id === "*" ? null : query.tool_id;
    }

    if (query.agent_id) {
      where.agentId = query.agent_id === "*" ? null : query.agent_id;
    }

    const policies = await prisma.policy.findMany({
      where,
      orderBy: [
        { policyIdentifier: "asc" },
        { version: "desc" },
      ],
    });

    res.json({
      policies: policies.map((policy) => ({
        record_id: policy.id,
        policy_id: policy.policyIdentifier,
        version: policy.version,
        is_enabled: policy.isEnabled,
        name: policy.name,
        description: policy.description,
        schema_version: policy.schemaVersion,
        policy_hash: policy.policyHash,
        scope: {
          tenant_id: policy.tenantId,
          agent_id: policy.agentId ?? "*",
          tool_id: policy.toolId ?? "*",
        },
        created_at: policy.createdAt.toISOString(),
        updated_at: policy.updatedAt.toISOString(),
        policy: policy.policyJson,
      })),
    });
  }),
);

app.patch(
  "/v1/policies/:policyId",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const { policyId } = req.params;

    if (!policyId || typeof policyId !== "string") {
      throw new HttpError(400, "invalid_policy_id", "Policy identifier must be provided.");
    }

    const payload = policyToggleSchema.parse(req.body);
    const auditContext = extractAuditContext(req);

    const existing = await prisma.policy.findFirst({
      where: { id: policyId, tenantId: req.auth.tenantId },
    });

    if (!existing) {
      throw new HttpError(404, "policy_not_found", "Policy was not found for tenant.");
    }

    try {
      const updated = await prisma.$transaction(async (tx) => {
        if (payload.is_enabled) {
          await tx.policy.updateMany({
            where: {
              tenantId: req.auth!.tenantId,
              policyIdentifier: existing.policyIdentifier,
              isEnabled: true,
              NOT: { id: existing.id },
            },
            data: { isEnabled: false },
          });
        }

        return tx.policy.update({
          where: { id: existing.id },
          data: { isEnabled: payload.is_enabled },
        });
      });

      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_SUCCESS,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: true,
          metadata: {
            policyId: updated.policyIdentifier,
            version: updated.version,
            enabled: updated.isEnabled,
            action: "toggle",
          },
        },
        auditContext,
      );

      res.json({
        record_id: updated.id,
        policy_id: updated.policyIdentifier,
        version: updated.version,
        is_enabled: updated.isEnabled,
        policy_hash: updated.policyHash,
        name: updated.name,
        schema_version: updated.schemaVersion,
        scope: {
          tenant_id: updated.tenantId,
          agent_id: updated.agentId ?? "*",
          tool_id: updated.toolId ?? "*",
        },
        created_at: updated.createdAt.toISOString(),
        updated_at: updated.updatedAt.toISOString(),
      });
    } catch (error) {
      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_SUBMIT_FAILURE,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "database_error",
          metadata: {
            policyId: existing.policyIdentifier,
            errorMessage: error instanceof Error ? error.message : String(error),
          },
        },
        auditContext,
      );

      throw error;
    }
  }),
);

app.post(
  "/v1/call",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    console.log(`\n[Gateway] /v1/call endpoint hit`);
    
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    console.log(`[Gateway] Agent authenticated: tenant=${req.auth.tenantId}, agent=${req.auth.agentId}`);

    const payload = toolCallSchema.parse(req.body);
    
    console.log(`[Gateway] Tool call received: tool=${payload.tool_id}, intent=${payload.intent || 'none'}`);

    if (payload.tenant_id !== req.auth.tenantId || payload.agent_id !== req.auth.agentId) {
      throw new HttpError(400, "identity_mismatch", "Body tenant/agent identifiers must match the authenticated agent.");
    }

    await verifyAgentCertificate(req, payload.certificate, payload.certificate_signature_b64url);

    const rawArgs = payload.args;

    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
      throw new HttpError(400, "invalid_request", "Tool call args must be an object.");
    }

    const argsObject = rawArgs as Record<string, unknown>;

    const shouldTreatAsFunction =
      payload.intent === "function_call" ||
      (Object.prototype.hasOwnProperty.call(argsObject, "name") &&
        typeof (argsObject as { name?: unknown }).name === "string");

    let callKind: "http" | "function" = "http";
    let httpArgs: z.infer<typeof httpCallArgsSchema> | undefined;
    let functionArgs: z.infer<typeof functionCallArgsSchema> | undefined;
    let requestHeaders: Record<string, string> | undefined;
    let method = "GET";
    let timeoutMs = DEFAULT_HTTP_TIMEOUT_MS;

    if (shouldTreatAsFunction) {
      callKind = "function";
      functionArgs = functionCallArgsSchema.parse(argsObject);
    } else {
      httpArgs = httpCallArgsSchema.parse(argsObject);
      requestHeaders = normalizeRequestHeaders(httpArgs.headers);
      method = httpArgs.method ?? "GET";
      serializePayload(httpArgs.payload, requestHeaders, method);
      timeoutMs = httpArgs.timeout_ms ?? DEFAULT_HTTP_TIMEOUT_MS;
    }
    const auditContext = extractAuditContext(req);
    const storedArgs: Prisma.JsonObject =
      callKind === "http"
        ? {
            url: httpArgs!.url,
            method,
            headers: requestHeaders!,
            payload: (httpArgs!.payload ?? null) as Prisma.JsonValue,
            timeout_ms: timeoutMs,
          }
        : (() => {
            const fnArgs = functionArgs!;
            const record: Prisma.JsonObject = {
              name: fnArgs.name,
              args: (fnArgs.args ?? []) as unknown as Prisma.JsonValue,
            };

            if (Object.prototype.hasOwnProperty.call(fnArgs, "context")) {
              record.context = (fnArgs.context ?? null) as Prisma.JsonValue;
            }

            return record;
          })();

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

    const evaluationPayload: PolicyEvaluationPayload = {
      tenant_id: req.auth.tenantId,
      agent_id: req.auth.agentId,
      tool_id: payload.tool_id,
      intent: payload.intent ?? null,
      args: payload.args ?? null,
      meta: (payload.meta ?? null) as Record<string, unknown> | null,
    };

    // Include Gateway route path for system-internal policy matching
    const path = req.originalUrl?.split("?")[0] || req.path;
    (evaluationPayload as any).path = path;

    let httpRequestRecord: PolicyEvaluationPayload["http_request"] | undefined;
    let functionRequestRecord: PolicyEvaluationPayload["function_request"] | undefined;

    if (callKind === "http") {
      httpRequestRecord = {
        url: httpArgs!.url,
        method,
        headers: requestHeaders!,
        payload: httpArgs!.payload ?? null,
        timeout_ms: timeoutMs,
      };
      evaluationPayload.http_request = httpRequestRecord;
    } else {
      const fnArgs = functionArgs!;
      const argsList = Array.isArray(fnArgs.args) ? fnArgs.args : [];
      functionRequestRecord = {
        name: fnArgs.name,
        args: argsList,
      };

      if (Object.prototype.hasOwnProperty.call(fnArgs, "context")) {
        functionRequestRecord.context = fnArgs.context ?? null;
      }

      evaluationPayload.function_request = functionRequestRecord;
    }

    // Check if this is an internal Gateway route or URL call - if so, allow it without policy evaluation
    let requestEvaluation;
    if (isInternalGatewayRoute(path)) {
      console.log(`[Gateway] Internal Gateway route detected: ${path} - allowing without policy evaluation`);
      requestEvaluation = {
        decision: {
          effect: "allow" as const,
          reason: "Internal Gateway routes are always allowed",
        },
        redactions: [],
      };
    } else if (callKind === "http" && httpRequestRecord?.url && isInternalUrl(httpRequestRecord.url)) {
      console.log(`[Gateway] Internal URL detected: ${httpRequestRecord.url} - allowing without policy evaluation`);
      requestEvaluation = {
        decision: {
          effect: "allow" as const,
          reason: "Internal/localhost URLs are always allowed",
        },
        redactions: [],
      };
    } else {
      const activePolicies = await loadActivePolicies(req.auth.tenantId, req.auth.agentId, payload.tool_id);

      console.log(`[Gateway] Loaded ${activePolicies.length} active policy(ies)`);
      
      // Extract action and environment for AWS commands
      if (callKind === "http" && httpRequestRecord?.url?.includes("localhost:3002")) {
        const body = httpRequestRecord.payload as any;
        if (body?.action) {
          console.log(`\n[PolicyEngine] Evaluating AWS action: ${body.action} in ${body.environment}`);
          console.log(`[PolicyEngine] Payload being evaluated:`, JSON.stringify(evaluationPayload, null, 2));
        }
      }

      requestEvaluation = evaluatePolicies(activePolicies, {
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        toolId: payload.tool_id,
        phase: "request",
        payload: evaluationPayload as unknown as Record<string, unknown>,
      });
    }
    
    console.log(`[PolicyEngine] Decision: ${requestEvaluation.decision.effect.toUpperCase()}`);
    if (requestEvaluation.decision.reason) {
      console.log(`[PolicyEngine] Reason: ${requestEvaluation.decision.reason}`);
    }
    if (requestEvaluation.decision.policy) {
      console.log(`[PolicyEngine] Policy: ${requestEvaluation.decision.policy.identifier}`);
    }
    if (requestEvaluation.decision.rule) {
      console.log(`[PolicyEngine] Rule: ${requestEvaluation.decision.rule.id}`);
    }

    const requestPolicyMetadata = requestEvaluation.decision.policy
      ? {
          policyId: requestEvaluation.decision.policy.identifier,
          policyVersion: requestEvaluation.decision.policy.version,
          ruleId: requestEvaluation.decision.rule?.id ?? null,
        }
      : undefined;

    if (requestEvaluation.decision.effect === "deny") {
      const reason = requestEvaluation.decision.reason ?? "Policy evaluation denied the request.";

      await prisma.toolCall.update({
        where: { id: toolCallRecord.id },
        data: {
          status: ToolCallStatus.FAILED,
          errorCode: "policy_denied",
          errorMessage: reason,
          response: Prisma.DbNull,
          completedAt: new Date(),
        },
      });

      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_EVALUATE_DENY,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "policy_denied",
          metadata: {
            phase: "request",
            toolId: payload.tool_id,
            reason,
            ...(requestPolicyMetadata ?? {}),
          },
        },
        auditContext,
      );

      throw new HttpError(403, "policy_denied", reason);
    }

    if (requestEvaluation.decision.effect === "require_approval") {
      const reason =
        requestEvaluation.decision.reason ?? "Policy evaluation requires human approval before execution.";

      await createApprovalRecord({
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
        toolCallId: toolCallRecord.id,
        toolId: payload.tool_id,
        kind: ApprovalKind.PRE_EXECUTION,
        args: storedArgs,
        reason,
      });

      await prisma.toolCall.update({
        where: { id: toolCallRecord.id },
        data: {
          status: ToolCallStatus.PENDING,
          errorCode: "pending_approval",
          errorMessage: reason,
          response: Prisma.DbNull,
        },
      });

      logAuditEventAsync(
        AUDIT_EVENTS.POLICY_EVALUATE_REQUIRE_APPROVAL,
        {
          tenantId: req.auth.tenantId,
          agentId: req.auth.agentId,
          success: false,
          errorCode: "pending_approval",
          metadata: {
            phase: "request",
            toolId: payload.tool_id,
            reason,
            ...(requestPolicyMetadata ?? {}),
          },
        },
        auditContext,
      );

      throw new HttpError(423, "pending_approval", reason);
    }

    const sanitizedPayload = deepClone(evaluationPayload);
    applyRedactionsToPayload(
      sanitizedPayload as unknown as Record<string, unknown>,
      requestEvaluation.redactions,
    );

    let sanitizedArgs: Prisma.JsonObject;

    if (callKind === "http") {
      const sanitizedHttpRequest =
        sanitizedPayload.http_request && typeof sanitizedPayload.http_request === "object"
          ? (sanitizedPayload.http_request as PolicyEvaluationPayload["http_request"])
          : undefined;
      const baseHttpRequest = httpRequestRecord!;
      const effectiveHttpRequest = sanitizedHttpRequest ?? baseHttpRequest;

      const sanitizedHeadersCandidate =
        sanitizedHttpRequest &&
        typeof sanitizedHttpRequest.headers === "object" &&
        sanitizedHttpRequest.headers !== null &&
        !Array.isArray(sanitizedHttpRequest.headers)
          ? (sanitizedHttpRequest.headers as Record<string, string>)
          : undefined;
      const effectiveHeaders = sanitizedHeadersCandidate ?? baseHttpRequest.headers;

      const effectivePayload =
        sanitizedHttpRequest && Object.prototype.hasOwnProperty.call(sanitizedHttpRequest, "payload")
          ? (sanitizedHttpRequest.payload ?? null)
          : baseHttpRequest.payload ?? null;

      sanitizedArgs = {
        url: typeof effectiveHttpRequest.url === "string" ? effectiveHttpRequest.url : baseHttpRequest.url,
        method:
          typeof effectiveHttpRequest.method === "string"
            ? effectiveHttpRequest.method
            : baseHttpRequest.method,
        headers: effectiveHeaders as unknown as Prisma.JsonValue,
        payload: effectivePayload as Prisma.JsonValue,
        timeout_ms:
          typeof effectiveHttpRequest.timeout_ms === "number"
            ? effectiveHttpRequest.timeout_ms
            : baseHttpRequest.timeout_ms,
      } satisfies Prisma.JsonObject;
    } else {
      const sanitizedFunctionRequest =
        sanitizedPayload.function_request && typeof sanitizedPayload.function_request === "object"
          ? (sanitizedPayload.function_request as PolicyEvaluationPayload["function_request"])
          : undefined;
      const baseFunctionRequest = functionRequestRecord!;
      const effectiveFunctionRequest = sanitizedFunctionRequest ?? baseFunctionRequest;
      const effectiveArgs = Array.isArray(effectiveFunctionRequest.args)
        ? effectiveFunctionRequest.args
        : baseFunctionRequest.args;

      sanitizedArgs = {
        name:
          typeof effectiveFunctionRequest.name === "string"
            ? effectiveFunctionRequest.name
            : baseFunctionRequest.name,
        args: effectiveArgs as unknown as Prisma.JsonValue,
      } satisfies Prisma.JsonObject;

      if (
        sanitizedFunctionRequest &&
        Object.prototype.hasOwnProperty.call(sanitizedFunctionRequest, "context")
      ) {
        sanitizedArgs.context =
          (sanitizedFunctionRequest.context ?? null) as Prisma.JsonValue;
      } else if (Object.prototype.hasOwnProperty.call(baseFunctionRequest, "context")) {
        sanitizedArgs.context = (baseFunctionRequest.context ?? null) as Prisma.JsonValue;
      }
    }

    await prisma.toolCall.update({
      where: { id: toolCallRecord.id },
      data: { args: sanitizedArgs },
    });

    if (callKind === "http") {
      const baseHttpRequest = httpRequestRecord!;
      const sanitizedHttpRequest =
        sanitizedPayload.http_request && typeof sanitizedPayload.http_request === "object"
          ? (sanitizedPayload.http_request as PolicyEvaluationPayload["http_request"])
          : undefined;
      const effectiveHttpRequest = sanitizedHttpRequest ?? baseHttpRequest;

      const sanitizedHeadersCandidate =
        sanitizedHttpRequest &&
        typeof sanitizedHttpRequest.headers === "object" &&
        sanitizedHttpRequest.headers !== null &&
        !Array.isArray(sanitizedHttpRequest.headers)
          ? (sanitizedHttpRequest.headers as Record<string, string>)
          : undefined;
      const effectiveHeaders = sanitizedHeadersCandidate ?? baseHttpRequest.headers;

      const effectivePayload =
        sanitizedHttpRequest && Object.prototype.hasOwnProperty.call(sanitizedHttpRequest, "payload")
          ? sanitizedHttpRequest.payload ?? null
          : baseHttpRequest.payload ?? null;

      const decisionRequest = {
        url: typeof effectiveHttpRequest.url === "string" ? effectiveHttpRequest.url : baseHttpRequest.url,
        method:
          typeof effectiveHttpRequest.method === "string"
            ? effectiveHttpRequest.method
            : baseHttpRequest.method,
        headers: effectiveHeaders,
        payload: effectivePayload,
        timeout_ms:
          typeof effectiveHttpRequest.timeout_ms === "number"
            ? effectiveHttpRequest.timeout_ms
            : baseHttpRequest.timeout_ms,
      };

      res.json({
        decision: {
          status: "approved" as const,
          tool_call_id: toolCallRecord.id,
          tool_id: payload.tool_id,
          intent: payload.intent ?? null,
          execution: {
            kind: "http" as const,
            request: decisionRequest,
          },
          data: {
            request: decisionRequest,
          },
          metadata: payload.meta ?? null,
        },
      });
    } else {
      const baseFunctionRequest = functionRequestRecord!;
      const sanitizedFunctionRequest =
        sanitizedPayload.function_request && typeof sanitizedPayload.function_request === "object"
          ? (sanitizedPayload.function_request as PolicyEvaluationPayload["function_request"])
          : undefined;
      const effectiveFunctionRequest = sanitizedFunctionRequest ?? baseFunctionRequest;
      const effectiveArgs = Array.isArray(effectiveFunctionRequest.args)
        ? effectiveFunctionRequest.args
        : baseFunctionRequest.args;

      const includeContext =
        (sanitizedFunctionRequest && Object.prototype.hasOwnProperty.call(sanitizedFunctionRequest, "context")) ||
        Object.prototype.hasOwnProperty.call(baseFunctionRequest, "context");

      const decisionRequest: {
        name: string;
        args: unknown[];
        context?: Record<string, unknown> | null;
      } = {
        name:
          typeof effectiveFunctionRequest.name === "string"
            ? effectiveFunctionRequest.name
            : baseFunctionRequest.name,
        args: Array.isArray(effectiveArgs) ? effectiveArgs : [],
      };

      if (includeContext) {
        const contextValue =
          sanitizedFunctionRequest && Object.prototype.hasOwnProperty.call(sanitizedFunctionRequest, "context")
            ? sanitizedFunctionRequest.context ?? null
            : baseFunctionRequest.context ?? null;
        decisionRequest.context =
          contextValue && typeof contextValue === "object" && !Array.isArray(contextValue)
            ? (contextValue as Record<string, unknown>)
            : contextValue ?? null;
      }

      res.json({
        decision: {
          status: "approved" as const,
          tool_call_id: toolCallRecord.id,
          tool_id: payload.tool_id,
          intent: payload.intent ?? null,
          execution: {
            kind: "function" as const,
            name: decisionRequest.name,
            args: decisionRequest.args,
          },
          data: {
            request: decisionRequest,
          },
          metadata: payload.meta ?? null,
        },
      });
    }
  }),
);

app.post(
  "/v1/call/complete",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    const payload = toolCallCompletionSchema.parse(req.body);

    if (payload.tenant_id !== req.auth.tenantId || payload.agent_id !== req.auth.agentId) {
      throw new HttpError(
        400,
        "identity_mismatch",
        "Body tenant/agent identifiers must match the authenticated agent.",
      );
    }

    await verifyAgentCertificate(req, payload.certificate, payload.certificate_signature_b64url);

    const auditContext = extractAuditContext(req);

    const toolCall = await prisma.toolCall.findUnique({
      where: { id: payload.tool_call_id },
      include: { approvals: true },
    });

    if (!toolCall || toolCall.tenantId !== req.auth.tenantId || toolCall.agentId !== req.auth.agentId) {
      throw new HttpError(404, "tool_call_not_found", "Tool call not found for this agent.");
    }

    if (toolCall.status !== ToolCallStatus.PENDING) {
      throw new HttpError(409, "tool_call_not_pending", "Tool call has already been completed.");
    }

    const rawArgs = toolCall.args;
    const argsValue =
      rawArgs && typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
        ? (rawArgs as Prisma.JsonObject)
        : {};
    const argsRecord = argsValue as Record<string, unknown>;

    const isFunctionCall =
      toolCall.intent === "function_call" ||
      (Object.prototype.hasOwnProperty.call(argsRecord, "name") &&
        typeof argsRecord["name"] === "string");

    let callKind: "http" | "function" = "http";
    let httpRequestRecord: PolicyEvaluationPayload["http_request"] | undefined;
    let functionRequestRecord: PolicyEvaluationPayload["function_request"] | undefined;

    if (isFunctionCall) {
      callKind = "function";
      const nameValue = argsRecord["name"];
      const functionArgsValue = argsRecord["args"];
      const argsList = Array.isArray(functionArgsValue) ? (functionArgsValue as unknown[]) : [];
      functionRequestRecord = {
        name: typeof nameValue === "string" && nameValue.length > 0 ? nameValue : "function_call",
        args: argsList,
      };

      if (Object.prototype.hasOwnProperty.call(argsRecord, "context")) {
        const contextValue = argsRecord["context"];
        if (contextValue === null) {
          functionRequestRecord.context = null;
        } else if (contextValue && typeof contextValue === "object" && !Array.isArray(contextValue)) {
          functionRequestRecord.context = contextValue as Record<string, unknown>;
        } else {
          functionRequestRecord.context = null;
        }
      }
    } else {
      const urlValue = argsRecord["url"];
      const methodValue = argsRecord["method"];
      const headersValue = argsRecord["headers"];
      const payloadValue = argsRecord["payload"];
      const timeoutValue = argsRecord["timeout_ms"];

      const headers =
        headersValue && typeof headersValue === "object" && headersValue !== null && !Array.isArray(headersValue)
          ? (headersValue as Record<string, string>)
          : {};

      httpRequestRecord = {
        url: typeof urlValue === "string" ? urlValue : "",
        method: typeof methodValue === "string" ? methodValue : "GET",
        headers,
        payload: payloadValue ?? null,
        timeout_ms: typeof timeoutValue === "number" ? timeoutValue : DEFAULT_HTTP_TIMEOUT_MS,
      };
    }

    const metaRaw = toolCall.meta as unknown;
    const metaValue =
      metaRaw === null || metaRaw === undefined || metaRaw === Prisma.DbNull
        ? null
        : (metaRaw as Prisma.JsonValue);
    const metadata =
      metaValue && typeof metaValue === "object" && !Array.isArray(metaValue)
        ? (metaValue as Record<string, unknown>)
        : null;

    const evaluationPayload: PolicyEvaluationPayload = {
      tenant_id: toolCall.tenantId,
      agent_id: toolCall.agentId,
      tool_id: toolCall.toolId,
      intent: toolCall.intent ?? null,
      args: toolCall.args ?? null,
      meta: metadata,
    };

    // Include Gateway route path for system-internal policy matching
    const path = req.originalUrl?.split("?")[0] || req.path;
    (evaluationPayload as any).path = path;

    // Check if this is an internal Gateway route
    const isInternalRoute = isInternalGatewayRoute(path);

    if (callKind === "http" && httpRequestRecord) {
      evaluationPayload.http_request = httpRequestRecord;
    } else if (callKind === "function" && functionRequestRecord) {
      evaluationPayload.function_request = functionRequestRecord;
    }

    // Debug: Log payload for /v1/call/complete route
    console.log("🔍 [Gateway] Policy payload for /v1/call/complete:", JSON.stringify(evaluationPayload, null, 2));

    const activePolicies = await loadActivePolicies(toolCall.tenantId, toolCall.agentId, toolCall.toolId);

    const httpResponsePayload =
      callKind === "http" && payload.result.http_response
        ? {
            status: payload.result.http_response.status,
            status_text: payload.result.http_response.status_text,
            headers: payload.result.http_response.headers,
            body: payload.result.http_response.body ?? null,
            body_encoding: payload.result.http_response.body_encoding,
            duration_ms: payload.result.http_response.duration_ms ?? null,
          }
        : undefined;

    const functionResponsePayload =
      callKind === "function" && payload.result.function_result
        ? {
            name: payload.result.function_result.name,
            args: payload.result.function_result.args,
            result: payload.result.function_result.result ?? null,
            duration_ms: payload.result.function_result.duration_ms ?? null,
            error: payload.result.function_result.error ?? null,
          }
        : undefined;

    let sanitizedHttpResponse: PolicyEvaluationPayload["http_response"] | undefined;
    let sanitizedFunctionResponse: PolicyEvaluationPayload["function_response"] | undefined;
    let responseRecord: Prisma.JsonObject | typeof Prisma.DbNull = Prisma.DbNull;
    let durationMs: number | null =
      callKind === "http"
        ? httpResponsePayload?.duration_ms ?? null
        : functionResponsePayload?.duration_ms ?? null;

    if (callKind === "http" && httpResponsePayload) {
      const responsePayload: PolicyEvaluationPayload = {
        ...evaluationPayload,
        http_response: httpResponsePayload,
      };

      // Check if this is an internal Gateway route or URL call - if so, allow it without policy evaluation
      let responseEvaluation;
      if (isInternalRoute || (httpRequestRecord?.url && isInternalUrl(httpRequestRecord.url))) {
        const reason = isInternalRoute 
          ? "Internal Gateway routes are always allowed"
          : "Internal/localhost URLs are always allowed";
        console.log(`[Gateway] ${reason} - allowing response without policy evaluation`);
        responseEvaluation = {
          decision: {
            effect: "allow" as const,
            reason,
          },
          redactions: [],
        };
      } else {
        responseEvaluation = evaluatePolicies(activePolicies, {
          tenantId: toolCall.tenantId,
          agentId: toolCall.agentId,
          toolId: toolCall.toolId,
          phase: "response",
          payload: responsePayload as unknown as Record<string, unknown>,
        });
      }

      const responsePolicyMetadata = responseEvaluation.decision.policy
        ? {
            policyId: responseEvaluation.decision.policy.identifier,
            policyVersion: responseEvaluation.decision.policy.version,
            ruleId: responseEvaluation.decision.rule?.id ?? null,
          }
        : undefined;

      const sanitizedPayload = deepClone(responsePayload);
      applyRedactionsToPayload(
        sanitizedPayload as unknown as Record<string, unknown>,
        responseEvaluation.redactions,
      );

      sanitizedHttpResponse = sanitizedPayload.http_response ?? responsePayload.http_response;
      durationMs = sanitizedHttpResponse?.duration_ms ?? durationMs;

      if (responseEvaluation.decision.effect === "deny") {
        const reason =
          responseEvaluation.decision.reason ?? "Policy evaluation denied the tool response.";

        await prisma.toolCall.update({
          where: { id: toolCall.id },
          data: {
            status: ToolCallStatus.FAILED,
            response: Prisma.DbNull,
            errorCode: "policy_denied",
            errorMessage: reason,
            durationMs: durationMs ?? null,
            completedAt: new Date(),
          },
        });

        logAuditEventAsync(
          AUDIT_EVENTS.POLICY_EVALUATE_DENY,
          {
            tenantId: toolCall.tenantId,
            agentId: toolCall.agentId,
            success: false,
            errorCode: "policy_denied",
            metadata: {
              phase: "response",
              toolId: toolCall.toolId,
              reason,
              ...(responsePolicyMetadata ?? {}),
            },
          },
          auditContext,
        );

        throw new HttpError(403, "policy_denied", reason);
      }

      const sanitizedResponseRecord = sanitizedHttpResponse
        ? {
            status: sanitizedHttpResponse.status,
            status_text: sanitizedHttpResponse.status_text,
            headers: sanitizedHttpResponse.headers,
            body: (sanitizedHttpResponse.body ?? null) as Prisma.JsonValue,
            body_encoding: sanitizedHttpResponse.body_encoding,
            duration_ms: sanitizedHttpResponse.duration_ms ?? durationMs ?? null,
          }
        : undefined;

      if (responseEvaluation.decision.effect === "require_approval") {
        const reason =
          responseEvaluation.decision.reason ?? "Policy evaluation requires approval before releasing the response.";

        await createApprovalRecord({
          tenantId: toolCall.tenantId,
          agentId: toolCall.agentId,
          toolCallId: toolCall.id,
          toolId: toolCall.toolId,
          kind: ApprovalKind.POST_EXECUTION,
          args: toolCall.args as Prisma.InputJsonValue,
          result: sanitizedResponseRecord as Prisma.InputJsonValue,
          reason,
        });

        await prisma.toolCall.update({
          where: { id: toolCall.id },
          data: {
            status: ToolCallStatus.PENDING,
            response: sanitizedResponseRecord ?? Prisma.DbNull,
            errorCode: "pending_approval",
            errorMessage: reason,
            durationMs: durationMs ?? null,
            completedAt: new Date(),
          },
        });

        logAuditEventAsync(
          AUDIT_EVENTS.POLICY_EVALUATE_REQUIRE_APPROVAL,
          {
            tenantId: toolCall.tenantId,
            agentId: toolCall.agentId,
            success: false,
            errorCode: "pending_approval",
            metadata: {
              phase: "response",
              toolId: toolCall.toolId,
              reason,
              ...(responsePolicyMetadata ?? {}),
            },
          },
          auditContext,
        );

        throw new HttpError(423, "pending_approval", reason);
      }

      if (sanitizedResponseRecord) {
        responseRecord = sanitizedResponseRecord;
      }
    } else if (callKind === "function" && functionResponsePayload) {
      const baseFunctionRequest = functionRequestRecord!;
      const responsePayload: PolicyEvaluationPayload = {
        ...evaluationPayload,
        function_response: {
          name: baseFunctionRequest.name,
          args: baseFunctionRequest.args,
          result: functionResponsePayload.result ?? null,
          duration_ms: functionResponsePayload.duration_ms ?? null,
          error: functionResponsePayload.error ?? null,
        },
      };

      // Check if this is an internal Gateway route or URL call - if so, allow it without policy evaluation
      let responseEvaluation;
      if (isInternalRoute || (httpRequestRecord?.url && isInternalUrl(httpRequestRecord.url))) {
        const reason = isInternalRoute 
          ? "Internal Gateway routes are always allowed"
          : "Internal/localhost URLs are always allowed";
        console.log(`[Gateway] ${reason} - allowing function response without policy evaluation`);
        responseEvaluation = {
          decision: {
            effect: "allow" as const,
            reason,
          },
          redactions: [],
        };
      } else {
        responseEvaluation = evaluatePolicies(activePolicies, {
          tenantId: toolCall.tenantId,
          agentId: toolCall.agentId,
          toolId: toolCall.toolId,
          phase: "response",
          payload: responsePayload as unknown as Record<string, unknown>,
        });
      }

      const responsePolicyMetadata = responseEvaluation.decision.policy
        ? {
            policyId: responseEvaluation.decision.policy.identifier,
            policyVersion: responseEvaluation.decision.policy.version,
            ruleId: responseEvaluation.decision.rule?.id ?? null,
          }
        : undefined;

      const sanitizedPayload = deepClone(responsePayload);
      applyRedactionsToPayload(
        sanitizedPayload as unknown as Record<string, unknown>,
        responseEvaluation.redactions,
      );

      const sanitizedFunctionResponseCandidate =
        sanitizedPayload.function_response && typeof sanitizedPayload.function_response === "object"
          ? (sanitizedPayload.function_response as PolicyEvaluationPayload["function_response"])
          : undefined;

      const effectiveFunctionResponse =
        sanitizedFunctionResponseCandidate ?? responsePayload.function_response!;

      sanitizedFunctionResponse = effectiveFunctionResponse;
      durationMs = sanitizedFunctionResponse?.duration_ms ?? durationMs;

      if (responseEvaluation.decision.effect === "deny") {
        const reason =
          responseEvaluation.decision.reason ?? "Policy evaluation denied the tool response.";

        await prisma.toolCall.update({
          where: { id: toolCall.id },
          data: {
            status: ToolCallStatus.FAILED,
            response: Prisma.DbNull,
            errorCode: "policy_denied",
            errorMessage: reason,
            durationMs: durationMs ?? null,
            completedAt: new Date(),
          },
        });

        logAuditEventAsync(
          AUDIT_EVENTS.POLICY_EVALUATE_DENY,
          {
            tenantId: toolCall.tenantId,
            agentId: toolCall.agentId,
            success: false,
            errorCode: "policy_denied",
            metadata: {
              phase: "response",
              toolId: toolCall.toolId,
              reason,
              ...(responsePolicyMetadata ?? {}),
            },
          },
          auditContext,
        );

        throw new HttpError(403, "policy_denied", reason);
      }

      const argsList = Array.isArray(effectiveFunctionResponse.args)
        ? effectiveFunctionResponse.args
        : responsePayload.function_response!.args;

      const sanitizedFunctionArgs = Array.isArray(argsList) ? argsList : baseFunctionRequest.args;

      const responseObject: Prisma.JsonObject = {
        name:
          typeof effectiveFunctionResponse.name === "string"
            ? effectiveFunctionResponse.name
            : baseFunctionRequest.name,
        args: sanitizedFunctionArgs as unknown as Prisma.JsonValue,
        result: (effectiveFunctionResponse.result ?? null) as Prisma.JsonValue,
        duration_ms: (effectiveFunctionResponse.duration_ms ?? durationMs ?? null) as Prisma.JsonValue,
      };

      if (effectiveFunctionResponse.error !== undefined) {
        responseObject.error =
          effectiveFunctionResponse.error && typeof effectiveFunctionResponse.error === "object"
            ? (effectiveFunctionResponse.error as Prisma.JsonValue)
            : ((effectiveFunctionResponse.error ?? null) as Prisma.JsonValue);
      }

      if (responseEvaluation.decision.effect === "require_approval") {
        const reason =
          responseEvaluation.decision.reason ?? "Policy evaluation requires approval before releasing the response.";

        await createApprovalRecord({
          tenantId: toolCall.tenantId,
          agentId: toolCall.agentId,
          toolCallId: toolCall.id,
          toolId: toolCall.toolId,
          kind: ApprovalKind.POST_EXECUTION,
          args: toolCall.args as Prisma.InputJsonValue,
          result: responseObject as Prisma.InputJsonValue,
          reason,
        });

        await prisma.toolCall.update({
          where: { id: toolCall.id },
          data: {
            status: ToolCallStatus.PENDING,
            response: responseObject as Prisma.InputJsonValue,
            errorCode: "pending_approval",
            errorMessage: reason,
            durationMs: durationMs ?? null,
            completedAt: new Date(),
          },
        });

        logAuditEventAsync(
          AUDIT_EVENTS.POLICY_EVALUATE_REQUIRE_APPROVAL,
          {
            tenantId: toolCall.tenantId,
            agentId: toolCall.agentId,
            success: false,
            errorCode: "pending_approval",
            metadata: {
              phase: "response",
              toolId: toolCall.toolId,
              reason,
              ...(responsePolicyMetadata ?? {}),
            },
          },
          auditContext,
        );

        throw new HttpError(423, "pending_approval", reason);
      }

      responseRecord = responseObject;
    }

    const resultStatus = payload.result.status;
    const errorCode =
      resultStatus === "failed"
        ? payload.result.error_code ??
          (callKind === "http" && payload.result.http_response
            ? `http_status_${payload.result.http_response.status}`
            : null)
        : null;
    const errorMessage =
      resultStatus === "failed"
        ? payload.result.error_message ??
          (callKind === "http"
            ? payload.result.http_response?.status_text ?? null
            : payload.result.function_result?.error?.message ?? null)
        : null;

    await prisma.toolCall.update({
      where: { id: toolCall.id },
      data: {
        status: resultStatus === "succeeded" ? ToolCallStatus.SUCCEEDED : ToolCallStatus.FAILED,
        response: responseRecord,
        errorCode,
        errorMessage,
        durationMs: durationMs ?? null,
        completedAt: new Date(),
      },
    });

    const requestData =
      callKind === "http"
        ? httpRequestRecord!
        : (() => {
            const base = functionRequestRecord!;
            const requestPayload: {
              name: string;
              args: unknown[];
              context?: Record<string, unknown> | null;
            } = {
              name: base.name,
              args: Array.isArray(base.args) ? base.args : [],
            };

            if (Object.prototype.hasOwnProperty.call(base, "context")) {
              requestPayload.context = base.context ?? null;
            }

            return requestPayload;
          })();

    const responseData =
      callKind === "http"
        ? sanitizedHttpResponse
          ? {
              status: sanitizedHttpResponse.status,
              status_text: sanitizedHttpResponse.status_text,
              headers: sanitizedHttpResponse.headers,
              body: sanitizedHttpResponse.body,
              body_encoding: sanitizedHttpResponse.body_encoding,
              duration_ms: sanitizedHttpResponse.duration_ms ?? durationMs ?? null,
            }
          : null
        : sanitizedFunctionResponse
          ? {
              name:
                typeof sanitizedFunctionResponse.name === "string"
                  ? sanitizedFunctionResponse.name
                  : functionRequestRecord!.name,
              args: Array.isArray(sanitizedFunctionResponse.args)
                ? sanitizedFunctionResponse.args
                : functionRequestRecord!.args,
              result: sanitizedFunctionResponse.result ?? null,
              duration_ms: sanitizedFunctionResponse.duration_ms ?? durationMs ?? null,
              error:
                sanitizedFunctionResponse.error && typeof sanitizedFunctionResponse.error === "object"
                  ? sanitizedFunctionResponse.error
                  : sanitizedFunctionResponse.error ?? null,
            }
          : null;

    res.json({
      result: {
        status: resultStatus,
        executed_at: new Date().toISOString(),
        tool_id: toolCall.toolId,
        intent: toolCall.intent ?? null,
        data: {
          request: requestData,
          response: responseData,
        },
        metadata,
        webhook_delivery: null,
      },
    });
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
