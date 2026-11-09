// POST /v1/call and POST /v1/call/complete: policy checks, approvals and redaction
import express, { Request } from "express";
import { verify as verifyEd25519 } from "@noble/ed25519";
import { canonicalize } from "json-canonicalize";
import { Prisma, ToolCallStatus, ApprovalKind } from "@prisma/client";
import { z } from "zod";

import { env } from "../../env";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { toBase64Url } from "../../utils/base64";
import { evaluatePolicies, applyRedactionsToPayload } from "@gatepoint/policy";
import { loadActivePolicies } from "../../policies/load";
import { createApprovalRecord } from "../../policies/approvals";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import {
  textEncoder,
  decodeBase64Url,
  decodeBase64Flexible,
  assertPublicKeyLength,
  assertSignatureLength,
} from "../../lib/ed25519";
import { tenantIdValidator, agentIdValidator } from "../../lib/schemas";
import { authenticateAgent, enforceSignedRequest } from "../../middleware/agentAuth";

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

const agentCertificateSchema = z
  .object({
    tenant_id: z
      .string()
      .min(3)
      .max(128)
      .regex(/^[a-zA-Z0-9_-]+$/, "tenant_id must contain only alphanumeric characters, underscores, and hyphens"),
    agent_id: z
      .string()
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

const toolCallSchema = z
  .object({
    tenant_id: z
      .string()
      .min(3, "Tenant ID must be at least 3 characters")
      .max(128, "Tenant ID must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
      .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
        message: "Tenant ID cannot contain path traversal patterns or null bytes",
      }),
    agent_id: z
      .string()
      .min(3, "Agent ID must be at least 3 characters")
      .max(128, "Agent ID must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "Agent ID must contain only alphanumeric characters, underscores, and hyphens")
      .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
        message: "Agent ID cannot contain path traversal patterns or null bytes",
      }),
    tool_id: z
      .string()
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
    timeout_ms: z.number({ coerce: true }).int().min(1_000).max(60_000).optional(),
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
    context: z.record(z.unknown()).optional().nullable(),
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
    throw new HttpError(
      401,
      "certificate_identity_mismatch",
      "Certificate identity does not match authenticated agent.",
    );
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

const router = express.Router();

router.post(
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

    console.log(`[Gateway] Tool call received: tool=${payload.tool_id}, intent=${payload.intent || "none"}`);

    if (payload.tenant_id !== req.auth.tenantId || payload.agent_id !== req.auth.agentId) {
      throw new HttpError(
        400,
        "identity_mismatch",
        "Body tenant/agent identifiers must match the authenticated agent.",
      );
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
        meta: payload.meta !== undefined ? (payload.meta as Prisma.InputJsonValue) : Prisma.DbNull,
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

    // All agent requests go through policy evaluation
    // This includes internal URLs (localhost) so environment-based restrictions (production vs staging) can be enforced
    const activePolicies = await loadActivePolicies(req.auth.tenantId, req.auth.agentId, payload.tool_id);

    console.log(`[Gateway] Loaded ${activePolicies.length} active policy(ies)`);

    const requestEvaluation = evaluatePolicies(activePolicies, {
      tenantId: req.auth.tenantId,
      agentId: req.auth.agentId,
      toolId: payload.tool_id,
      surface: "legacy",
      phase: "request",
      payload: evaluationPayload as unknown as Record<string, unknown>,
    });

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
      const reason = requestEvaluation.decision.reason ?? "Policy evaluation requires human approval before execution.";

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
    applyRedactionsToPayload(sanitizedPayload as unknown as Record<string, unknown>, requestEvaluation.redactions);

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
          : (baseHttpRequest.payload ?? null);

      sanitizedArgs = {
        url: typeof effectiveHttpRequest.url === "string" ? effectiveHttpRequest.url : baseHttpRequest.url,
        method: typeof effectiveHttpRequest.method === "string" ? effectiveHttpRequest.method : baseHttpRequest.method,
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
          typeof effectiveFunctionRequest.name === "string" ? effectiveFunctionRequest.name : baseFunctionRequest.name,
        args: effectiveArgs as unknown as Prisma.JsonValue,
      } satisfies Prisma.JsonObject;

      if (sanitizedFunctionRequest && Object.prototype.hasOwnProperty.call(sanitizedFunctionRequest, "context")) {
        sanitizedArgs.context = (sanitizedFunctionRequest.context ?? null) as Prisma.JsonValue;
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
          ? (sanitizedHttpRequest.payload ?? null)
          : (baseHttpRequest.payload ?? null);

      const decisionRequest = {
        url: typeof effectiveHttpRequest.url === "string" ? effectiveHttpRequest.url : baseHttpRequest.url,
        method: typeof effectiveHttpRequest.method === "string" ? effectiveHttpRequest.method : baseHttpRequest.method,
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
          typeof effectiveFunctionRequest.name === "string" ? effectiveFunctionRequest.name : baseFunctionRequest.name,
        args: Array.isArray(effectiveArgs) ? effectiveArgs : [],
      };

      if (includeContext) {
        const contextValue =
          sanitizedFunctionRequest && Object.prototype.hasOwnProperty.call(sanitizedFunctionRequest, "context")
            ? (sanitizedFunctionRequest.context ?? null)
            : (baseFunctionRequest.context ?? null);
        decisionRequest.context =
          contextValue && typeof contextValue === "object" && !Array.isArray(contextValue)
            ? (contextValue as Record<string, unknown>)
            : (contextValue ?? null);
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

router.post(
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
      (Object.prototype.hasOwnProperty.call(argsRecord, "name") && typeof argsRecord["name"] === "string");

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
      metaRaw === null || metaRaw === undefined || metaRaw === Prisma.DbNull ? null : (metaRaw as Prisma.JsonValue);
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
      callKind === "http" ? (httpResponsePayload?.duration_ms ?? null) : (functionResponsePayload?.duration_ms ?? null);

    if (callKind === "http" && httpResponsePayload) {
      const responsePayload: PolicyEvaluationPayload = {
        ...evaluationPayload,
        http_response: httpResponsePayload,
      };

      // All responses go through policy evaluation for environment checks and redactions
      const responseEvaluation = evaluatePolicies(activePolicies, {
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        surface: "legacy",
        phase: "response",
        payload: responsePayload as unknown as Record<string, unknown>,
      });

      const responsePolicyMetadata = responseEvaluation.decision.policy
        ? {
            policyId: responseEvaluation.decision.policy.identifier,
            policyVersion: responseEvaluation.decision.policy.version,
            ruleId: responseEvaluation.decision.rule?.id ?? null,
          }
        : undefined;

      const sanitizedPayload = deepClone(responsePayload);
      applyRedactionsToPayload(sanitizedPayload as unknown as Record<string, unknown>, responseEvaluation.redactions);

      sanitizedHttpResponse = sanitizedPayload.http_response ?? responsePayload.http_response;
      durationMs = sanitizedHttpResponse?.duration_ms ?? durationMs;

      if (responseEvaluation.decision.effect === "deny") {
        const reason = responseEvaluation.decision.reason ?? "Policy evaluation denied the tool response.";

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

      // All function responses go through policy evaluation for environment checks and redactions
      const responseEvaluation = evaluatePolicies(activePolicies, {
        tenantId: toolCall.tenantId,
        agentId: toolCall.agentId,
        toolId: toolCall.toolId,
        surface: "legacy",
        phase: "response",
        payload: responsePayload as unknown as Record<string, unknown>,
      });

      const responsePolicyMetadata = responseEvaluation.decision.policy
        ? {
            policyId: responseEvaluation.decision.policy.identifier,
            policyVersion: responseEvaluation.decision.policy.version,
            ruleId: responseEvaluation.decision.rule?.id ?? null,
          }
        : undefined;

      const sanitizedPayload = deepClone(responsePayload);
      applyRedactionsToPayload(sanitizedPayload as unknown as Record<string, unknown>, responseEvaluation.redactions);

      const sanitizedFunctionResponseCandidate =
        sanitizedPayload.function_response && typeof sanitizedPayload.function_response === "object"
          ? (sanitizedPayload.function_response as PolicyEvaluationPayload["function_response"])
          : undefined;

      const effectiveFunctionResponse = sanitizedFunctionResponseCandidate ?? responsePayload.function_response!;

      sanitizedFunctionResponse = effectiveFunctionResponse;
      durationMs = sanitizedFunctionResponse?.duration_ms ?? durationMs;

      if (responseEvaluation.decision.effect === "deny") {
        const reason = responseEvaluation.decision.reason ?? "Policy evaluation denied the tool response.";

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
        ? (payload.result.error_code ??
          (callKind === "http" && payload.result.http_response
            ? `http_status_${payload.result.http_response.status}`
            : null))
        : null;
    const errorMessage =
      resultStatus === "failed"
        ? (payload.result.error_message ??
          (callKind === "http"
            ? (payload.result.http_response?.status_text ?? null)
            : (payload.result.function_result?.error?.message ?? null)))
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
                  : (sanitizedFunctionResponse.error ?? null),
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

export { router as agentCallRoutes };
