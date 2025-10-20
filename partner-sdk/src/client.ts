import { randomBytes } from "crypto";
import { TextEncoder } from "util";

import fetch, { type BodyInit, type RequestInit, type Response } from "node-fetch";
import { canonicalize } from "json-canonicalize";
import { sign } from "@noble/ed25519";

import { decodePrivateKey, derivePublicKeyB64Url } from "./crypto.js";
import { toBase64Url } from "./utils/base64.js";

const textEncoder = new TextEncoder();

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

const DEFAULT_HTTP_TIMEOUT_MS = 10_000;

export class ConduitHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "ConduitHttpError";
  }
}

interface AccessTokenState {
  token: string;
  expiresAt: number;
}

export interface ConduitClientOptions {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly agentPrivateKey: string;
  readonly agentPublicKey?: string;
  readonly tenantApiKey: string; // Required for agent registration
  readonly fetchImpl?: FetchLike;
}

interface RegisterAgentResponse {
  agent_id: string;
}

interface ChallengeResponse {
  nonce: string;
  expires_at: string;
}

interface VerifyResponse {
  access_token: string;
  token_type: string;
  expires_at: string;
}

interface CertificateResponse {
  certificate: {
    tenant_id: string;
    agent_id: string;
    token_nonce: string;
    issued_at: string;
    expires_at: string;
    subject_pubkey_b64url: string;
    issuer_pubkey_b64url: string;
  };
  signature_b64url: string;
}

export interface ToolCallResponse<T = unknown> {
  result: ToolCallResult<T>;
}

export interface ToolCallDecisionHttp {
  status: "approved";
  tool_call_id: string;
  tool_id: string;
  intent: string | null;
  execution: {
    kind: "http";
    request: {
      url: string;
      method: string;
      headers: Record<string, string>;
      payload: unknown;
      timeout_ms: number;
    };
  };
  data: {
    request: {
      url: string;
      method: string;
      headers: Record<string, string>;
      payload: unknown;
      timeout_ms: number;
    };
  };
  metadata: Record<string, unknown> | null;
}

export type ToolCallDecision = ToolCallDecisionHttp;

export type ToolCallSubmissionResponse<T = unknown> =
  | { result: ToolCallResult<T> }
  | { decision: ToolCallDecision };

interface ToolCallCompletionPayload {
  status: "succeeded" | "failed";
  http_response?: {
    status: number;
    status_text: string;
    headers: Record<string, string>;
    body: unknown;
    body_encoding: "json" | "text" | "base64";
    duration_ms: number | null;
  };
  error_code?: string | null;
  error_message?: string | null;
}

export interface ToolCallRequest {
  tool_id: string;
  args?: unknown;
  meta?: Record<string, unknown>;
  intent?: string;
}

export interface GatewayHttpRequest {
  url: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
  headers?: Record<string, string>;
  payload?: unknown;
  timeoutMs?: number;
}

export interface HttpToolCallData {
  request: {
    url: string;
    method: string;
    headers: Record<string, string>;
    payload: unknown;
    timeout_ms: number;
  };
  response: {
    status: number;
    status_text: string;
    headers: Record<string, string>;
    body: unknown;
    body_encoding: "json" | "text" | "base64";
    duration_ms: number;
  };
}

export function deriveToolIdFromUrl(url: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch (error) {
    throw new Error(
      `Unable to derive tool ID from request URL "${url}". Provide options.toolId explicitly.`,
    );
  }

  const sanitize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const hostPart = sanitize(parsed.hostname);
  const portPart = parsed.port ? sanitize(parsed.port) : "";

  const segments = [hostPart, portPart].filter(Boolean);
  const candidate = segments.join("_").replace(/_{2,}/g, "_").replace(/-{2,}/g, "-");

  if (!candidate) {
    throw new Error(
      `Unable to derive tool ID from request URL "${url}". Provide options.toolId explicitly.`,
    );
  }

  return candidate;
}

interface KeyInfo {
  id: string;
  pubkeyB64url: string;
  createdAt: string;
  isActive: boolean;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: string | null;
}

interface ListKeysResponse {
  keys: KeyInfo[];
}

interface RevokeKeyResponse {
  success: boolean;
}

export type PolicyRuleOperator =
  | "equals"
  | "not_equals"
  | "in"
  | "not_in"
  | "prefix"
  | "suffix"
  | "regex"
  | "exists"
  | "not_exists"
  | "greater_than"
  | "greater_than_or_equal"
  | "less_than"
  | "less_than_or_equal"
  | "length_greater_than"
  | "length_less_than"
  | "contains"
  | "contains_any"
  | "hostname_in";

export type PolicyRulePhase = "request" | "response" | "both";

export type PolicyRuleEffect = "allow" | "deny" | "require_approval" | "redact";

export interface PolicyRuleRedaction {
  jsonpath: string;
  replacement?: unknown;
}

export interface PolicyRuleMatchCondition {
  jsonpath: string;
  operator: PolicyRuleOperator;
  value?: unknown;
  values?: unknown[];
  flags?: string;
}

export interface PolicyRule {
  id: string;
  description?: string;
  phase?: PolicyRulePhase;
  match: PolicyRuleMatchCondition[];
  effect: PolicyRuleEffect;
  reason?: string;
  redactions?: PolicyRuleRedaction[];
}

export interface PolicyScope {
  tenant_id: string;
  agent_id?: string;
  tool_id?: string;
}

export type PolicyDefaultEffect = "allow" | "deny" | "require_approval";

export interface PolicyDocument {
  policy_id: string;
  schema_version: string;
  name: string;
  description?: string;
  scope: PolicyScope;
  default_effect: PolicyDefaultEffect;
  rules?: PolicyRule[];
  metadata?: Record<string, unknown>;
}

export interface SubmitPolicyResponse {
  record_id: string;
  policy_id: string;
  version: number;
  is_enabled: boolean;
  policy_hash: string;
  name: string;
  schema_version: string;
  scope: PolicyScope;
  created_at: string;
  updated_at: string;
}

export interface PolicyRecord extends SubmitPolicyResponse {
  description?: string;
  policy: PolicyDocument;
}

export interface ListPoliciesResponse {
  policies: PolicyRecord[];
}

export interface ListPoliciesOptions {
  policyId?: string;
  toolId?: string;
  agentId?: string;
  includeDisabled?: boolean;
}

export interface SubmitPolicyOptions {
  isEnabled?: boolean;
}

export interface ToolCallResult<TData = unknown> {
  status: string;
  tool_id: string;
  executed_at: string;
  intent: string | null;
  data: TData;
  metadata: Record<string, unknown> | null;
  webhook_delivery: {
    attempted: boolean;
    url: string;
    status_code: number | null;
    error: string | null;
  } | null;
}

interface AgentCertificateState {
  certificate: CertificateResponse["certificate"];
  signature: string;
  expiresAt: number;
}

export class ConduitClient {
  private readonly fetchImpl: FetchLike;

  private accessToken?: AccessTokenState;

  private agentCertificate?: AgentCertificateState;

  private cachedPublicKey?: string;

  constructor(public readonly options: ConduitClientOptions) {
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
  }

  private buildUrl(path: string): string {
    return new URL(path, this.options.baseUrl).toString();
  }

  private hasHeader(headers: Record<string, string>, name: string): boolean {
    const target = name.toLowerCase();
    return Object.keys(headers).some((key) => key.toLowerCase() === target);
  }

  private prepareHttpRequestBody(payload: unknown, headers: Record<string, string>): BodyInit | undefined {
    if (payload === undefined) {
      return undefined;
    }

    if (payload === null) {
      if (!this.hasHeader(headers, "content-type")) {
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
      if (payload instanceof Uint8Array) {
        if (!this.hasHeader(headers, "content-type")) {
          headers["content-type"] = "application/octet-stream";
        }

        return Buffer.from(payload);
      }

      if (Buffer.isBuffer(payload)) {
        if (!this.hasHeader(headers, "content-type")) {
          headers["content-type"] = "application/octet-stream";
        }

        return payload;
      }

      if (payload instanceof ArrayBuffer) {
        if (!this.hasHeader(headers, "content-type")) {
          headers["content-type"] = "application/octet-stream";
        }

        return Buffer.from(payload);
      }

      if (ArrayBuffer.isView(payload)) {
        if (!this.hasHeader(headers, "content-type")) {
          headers["content-type"] = "application/octet-stream";
        }

        return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
      }

      if (!this.hasHeader(headers, "content-type")) {
        headers["content-type"] = "application/json";
      }

      try {
        return JSON.stringify(payload);
      } catch {
        throw new Error("Payload must be JSON-serializable.");
      }
    }

    throw new Error("Unsupported payload type provided.");
  }

  private serializeResponseHeaders(headers: Response["headers"]): Record<string, string> {
    const record: Record<string, string> = {};
    headers.forEach((value, key) => {
      record[key] = value;
    });

    return record;
  }

  private async readHttpResponse(
    response: Response,
  ): Promise<{ body: unknown; encoding: "json" | "text" | "base64" }> {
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

  private async derivePublicKey(): Promise<string> {
    if (this.options.agentPublicKey) {
      return this.options.agentPublicKey;
    }

    if (this.cachedPublicKey) {
      return this.cachedPublicKey;
    }

    this.cachedPublicKey = await derivePublicKeyB64Url(this.options.agentPrivateKey);
    return this.cachedPublicKey;
  }

  private async fetchJson<T>(path: string, init: RequestInit & { expectStatus?: number | number[] }): Promise<T> {
    const { expectStatus, ...rest } = init;
    const response = await this.fetchImpl(this.buildUrl(path), {
      ...rest,
      headers: {
        accept: "application/json",
        ...(rest.headers ?? {}),
      },
    });

    const okStatuses = expectStatus ? (Array.isArray(expectStatus) ? expectStatus : [expectStatus]) : [200, 201];

    if (!okStatuses.includes(response.status)) {
      const text = await response.text();
      let body: unknown = text;

      if (text) {
        try {
          body = JSON.parse(text) as unknown;
        } catch {
          body = text;
        }
      }

      throw new ConduitHttpError(
        response.status,
        body,
        `Conduit request to ${path} failed with status ${response.status}`,
      );
    }

    return (await response.json()) as T;
  }

  async registerAgent(): Promise<RegisterAgentResponse> {
    const publicKey = await this.derivePublicKey();

    return this.fetchJson<RegisterAgentResponse>("/v1/agents/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-api-key": this.options.tenantApiKey,
      },
      body: JSON.stringify({
        tenant_id: this.options.tenantId,
        agent_id: this.options.agentId,
        agent_pubkey_b64url: publicKey,
      }),
      expectStatus: [200, 201],
    });
  }

  private async requestChallenge(): Promise<ChallengeResponse> {
    return this.fetchJson<ChallengeResponse>("/v1/auth/challenge", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        tenant_id: this.options.tenantId,
        agent_id: this.options.agentId,
      }),
      expectStatus: 200,
    });
  }

  private async signAuthenticationPayload(payload: {
    tenant_id: string;
    agent_id: string;
    nonce: string;
    ts: string;
  }): Promise<string> {
    const message = JSON.stringify(payload);
    const privateKey = decodePrivateKey(this.options.agentPrivateKey);
    const signature = await sign(textEncoder.encode(message), privateKey);

    return toBase64Url(signature);
  }

  private async verifyChallenge(nonce: string, timestamp: string): Promise<VerifyResponse> {
    const signature = await this.signAuthenticationPayload({
      tenant_id: this.options.tenantId,
      agent_id: this.options.agentId,
      nonce,
      ts: timestamp,
    });

    return this.fetchJson<VerifyResponse>("/v1/auth/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        tenant_id: this.options.tenantId,
        agent_id: this.options.agentId,
        nonce,
        ts: timestamp,
        sig_b64: signature,
      }),
      expectStatus: 200,
    });
  }

  async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.accessToken.expiresAt - 30_000) {
      return this.accessToken.token;
    }

    const challenge = await this.requestChallenge();
    const timestamp = new Date().toISOString();
    const verify = await this.verifyChallenge(challenge.nonce, timestamp);

    const expiresAt = Date.parse(verify.expires_at);

    this.accessToken = {
      token: verify.access_token,
      expiresAt: Number.isNaN(expiresAt) ? Date.now() + 10 * 60_000 : expiresAt,
    };

    // Certificates are bound to the token nonce. Refresh after obtaining a new token.
    this.agentCertificate = undefined;

    return verify.access_token;
  }

  private shouldRefreshCertificate(error: ConduitHttpError): boolean {
    if (typeof error.body !== "object" || error.body === null) {
      return false;
    }

    const code = (error.body as { error?: { code?: unknown } }).error?.code;

    if (typeof code !== "string") {
      return false;
    }

    return code.startsWith("certificate_") && code !== "certificate_identity_mismatch";
  }

  private async getAgentCertificate(forceRefresh = false): Promise<AgentCertificateState> {
    if (
      !forceRefresh &&
      this.agentCertificate &&
      Date.now() < this.agentCertificate.expiresAt - 30_000
    ) {
      return this.agentCertificate;
    }

    const publicKey = await this.derivePublicKey();
    await this.issueCertificate(publicKey);

    if (!this.agentCertificate) {
      throw new Error("Failed to cache issued certificate state.");
    }

    return this.agentCertificate;
  }

  private async signRequest(
    method: string,
    url: URL,
    body: unknown,
    dateHeader: string,
    nonce: string,
  ): Promise<string> {
    const canonicalPayload = canonicalize({
      tenant_id: this.options.tenantId,
      agent_id: this.options.agentId,
      method: method.toUpperCase(),
      path: url.pathname,
      query: url.searchParams.size > 0 ? Object.fromEntries(url.searchParams.entries()) : undefined,
      headers: {
        "x-conduit-date": dateHeader,
        "x-conduit-nonce": nonce,
        "x-conduit-alg": "Ed25519",
      },
      body: typeof body === "undefined" ? null : body,
    });

    const privateKey = decodePrivateKey(this.options.agentPrivateKey);
    const signature = await sign(textEncoder.encode(canonicalPayload), privateKey);

    return toBase64Url(signature);
  }

  private async signedJsonRequest<T>(
    path: string,
    body: unknown,
    options: { method?: string; expectStatus?: number | number[] } = {},
  ): Promise<T> {
    const method = options.method ?? "POST";
    const url = new URL(path, this.options.baseUrl);
    const token = await this.getAccessToken();
    const dateHeader = new Date().toISOString();
    const nonce = toBase64Url(randomBytes(16));
    const signature = await this.signRequest(method, url, body, dateHeader, nonce);

    return this.fetchJson<T>(path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "x-conduit-date": dateHeader,
        "x-conduit-nonce": nonce,
        "x-conduit-alg": "Ed25519",
        "x-conduit-signature": signature,
      },
      body: JSON.stringify(body ?? null),
      expectStatus: options.expectStatus ?? 200,
    });
  }

  async issueCertificate(subjectPublicKeyB64Url: string, expiresInSeconds?: number): Promise<CertificateResponse> {
    const payload: Record<string, unknown> = {
      subject_pubkey_b64url: subjectPublicKeyB64Url,
    };

    if (typeof expiresInSeconds === "number") {
      payload.expires_in_seconds = expiresInSeconds;
    }

    const response = await this.signedJsonRequest<CertificateResponse>("/v1/auth/certificate", payload);

    const parsedExpiry = Date.parse(response.certificate.expires_at);
    const fallbackTtl = typeof expiresInSeconds === "number" ? expiresInSeconds * 1000 : 15 * 60 * 1000;

    this.agentCertificate = {
      certificate: response.certificate,
      signature: response.signature_b64url,
      expiresAt: Number.isNaN(parsedExpiry) ? Date.now() + fallbackTtl : parsedExpiry,
    };

    return response;
  }

  private async completeToolCall<T>(
    toolCallId: string,
    certificateState: AgentCertificateState,
    result: ToolCallCompletionPayload,
  ): Promise<ToolCallResponse<T>> {
    let attempt = 0;
    let currentCertificate = certificateState;

    while (attempt < 2) {
      const resultPayload: Record<string, unknown> = { status: result.status };

      if (result.http_response) {
        resultPayload.http_response = result.http_response;
      }

      if (result.error_code !== undefined) {
        resultPayload.error_code = result.error_code;
      }

      if (result.error_message !== undefined) {
        resultPayload.error_message = result.error_message;
      }

      const body: Record<string, unknown> = {
        tenant_id: this.options.tenantId,
        agent_id: this.options.agentId,
        tool_call_id: toolCallId,
        certificate: currentCertificate.certificate,
        certificate_signature_b64url: currentCertificate.signature,
        result: resultPayload,
      };

      try {
        return await this.signedJsonRequest<ToolCallResponse<T>>("/v1/call/complete", body);
      } catch (error) {
        if (error instanceof ConduitHttpError && this.shouldRefreshCertificate(error) && attempt === 0) {
          currentCertificate = await this.getAgentCertificate(true);
          attempt += 1;
          continue;
        }

        throw error;
      }
    }

    throw new Error("Failed to submit tool call completion after refreshing certificate.");
  }

  private async executeHttpDecision<T>(
    decision: ToolCallDecisionHttp,
    certificateState: AgentCertificateState,
  ): Promise<ToolCallResponse<T>> {
    const request = decision.execution.request;
    const headers = { ...request.headers };
    const method = request.method || "GET";
    const timeoutMs = typeof request.timeout_ms === "number" ? request.timeout_ms : DEFAULT_HTTP_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();

    try {
      const body = this.prepareHttpRequestBody(request.payload, headers);
      const response = await this.fetchImpl(request.url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;
      const responseHeaders = this.serializeResponseHeaders(response.headers);
      const responseBody = await this.readHttpResponse(response);

      return this.completeToolCall<T>(decision.tool_call_id, certificateState, {
        status: response.ok ? "succeeded" : "failed",
        http_response: {
          status: response.status,
          status_text: response.statusText,
          headers: responseHeaders,
          body: responseBody.body ?? null,
          body_encoding: responseBody.encoding,
          duration_ms: durationMs,
        },
        error_code: response.ok ? undefined : `http_status_${response.status}`,
        error_message: response.ok ? undefined : response.statusText,
      });
    } catch (error) {
      let errorCode = "upstream_error";
      let errorMessage = error instanceof Error ? error.message : String(error);

      if (error instanceof Error && error.name === "AbortError") {
        errorCode = "upstream_timeout";
        errorMessage = `Request to ${request.url} timed out after ${timeoutMs}ms.`;
      }

      return this.completeToolCall<T>(decision.tool_call_id, certificateState, {
        status: "failed",
        error_code: errorCode,
        error_message: errorMessage,
        http_response: {
          status: 0,
          status_text: errorMessage,
          headers: {},
          body: null,
          body_encoding: "text",
          duration_ms: Date.now() - startedAt,
        },
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private async executeDecision<T>(
    decision: ToolCallDecision,
    certificateState: AgentCertificateState,
  ): Promise<ToolCallResponse<T>> {
    switch (decision.execution.kind) {
      case "http":
        return this.executeHttpDecision<T>(decision, certificateState);
      default:
        throw new Error(`Unsupported execution kind: ${decision.execution.kind}`);
    }
  }

  async callTool<T = unknown>(request: ToolCallRequest): Promise<ToolCallResponse<T>> {
    let attempt = 0;

    while (attempt < 2) {
      const certificate = await this.getAgentCertificate(attempt > 0);

      const body: Record<string, unknown> = {
        tenant_id: this.options.tenantId,
        agent_id: this.options.agentId,
        tool_id: request.tool_id,
        args: request.args ?? null,
        certificate: certificate.certificate,
        certificate_signature_b64url: certificate.signature,
      };

      if (request.meta) {
        body.meta = request.meta;
      }

      if (request.intent) {
        body.intent = request.intent;
      }

      try {
        const response = await this.signedJsonRequest<ToolCallSubmissionResponse<T>>("/v1/call", body);

        if ("result" in response) {
          return response;
        }

        return await this.executeDecision<T>(response.decision, certificate);
      } catch (error) {
        if (error instanceof ConduitHttpError && this.shouldRefreshCertificate(error) && attempt === 0) {
          this.agentCertificate = undefined;
          attempt += 1;
          continue;
        }

        throw error;
      }
    }

    throw new Error("Failed to submit tool call after refreshing certificate.");
  }

  async callHttp<T = HttpToolCallData>(
    request: GatewayHttpRequest,
    options?: {
      toolId?: string;
      intent?: string;
      meta?: Record<string, unknown>;
    },
  ): Promise<ToolCallResponse<T>> {
    const args: Record<string, unknown> = { url: request.url };

    if (request.method) {
      args.method = request.method;
    }

    if (request.headers) {
      args.headers = request.headers;
    }

    if (request.payload !== undefined) {
      args.payload = request.payload;
    }

    if (typeof request.timeoutMs === "number") {
      args.timeout_ms = request.timeoutMs;
    }

    const toolId = options?.toolId ?? deriveToolIdFromUrl(request.url);

    return this.callTool<T>({
      tool_id: toolId,
      intent: options?.intent ?? "http_request",
      args,
      meta: options?.meta,
    });
  }

  async submitIntent<T = unknown>(
    intent: string,
    toolId: string,
    args?: unknown,
    meta?: Record<string, unknown>,
  ): Promise<ToolCallResponse<T>> {
    return this.callTool<T>({
      tool_id: toolId,
      intent,
      args,
      meta,
    });
  }

  async submitPolicy(policy: PolicyDocument, options: SubmitPolicyOptions = {}): Promise<SubmitPolicyResponse> {
    const certificateState = await this.getAgentCertificate();
    const canonicalPolicy = canonicalize(policy);
    const privateKey = decodePrivateKey(this.options.agentPrivateKey);
    const signature = await sign(textEncoder.encode(canonicalPolicy), privateKey);

    const body: Record<string, unknown> = {
      policy,
      certificate: certificateState.certificate,
      certificate_signature_b64url: certificateState.signature,
      policy_signature_b64url: toBase64Url(signature),
    };

    if (typeof options.isEnabled === "boolean") {
      body.is_enabled = options.isEnabled;
    }

    return this.signedJsonRequest<SubmitPolicyResponse>("/v1/policies/submit", body, { expectStatus: 201 });
  }

  async listPolicies(options: ListPoliciesOptions = {}): Promise<ListPoliciesResponse> {
    const params = new URLSearchParams();

    if (options.policyId) {
      params.set("policy_id", options.policyId);
    }

    if (options.toolId) {
      params.set("tool_id", options.toolId);
    }

    if (options.agentId) {
      params.set("agent_id", options.agentId);
    }

    if (typeof options.includeDisabled === "boolean") {
      params.set("include_disabled", String(options.includeDisabled));
    }

    const path = params.size > 0 ? `/v1/policies?${params.toString()}` : "/v1/policies";

    return this.signedJsonRequest<ListPoliciesResponse>(path, null, { method: "GET" });
  }

  async setPolicyEnabled(policyRecordId: string, isEnabled: boolean): Promise<PolicyRecord> {
    return this.signedJsonRequest<PolicyRecord>(
      `/v1/policies/${policyRecordId}`,
      { is_enabled: isEnabled },
      { method: "PATCH" },
    );
  }

  // Key management methods
  async listKeys(): Promise<ListKeysResponse> {
    return this.signedJsonRequest<ListKeysResponse>("/v1/agent/keys", null, { method: "GET" });
  }

  async revokeKey(keyId: string, reason: string): Promise<RevokeKeyResponse> {
    return this.signedJsonRequest<RevokeKeyResponse>(`/v1/agent/keys/${keyId}/revoke`, { reason });
  }

  // Convenience methods for testing
  async getChallenge(): Promise<ChallengeResponse> {
    return this.requestChallenge();
  }

}
