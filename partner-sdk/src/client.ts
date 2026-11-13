import { randomBytes } from "crypto";
import { TextEncoder } from "util";

import fetch, { type RequestInit, type Response } from "node-fetch";
import { canonicalize } from "json-canonicalize";
import { sign } from "@noble/ed25519";

import { decodePrivateKey, derivePublicKeyB64Url } from "./crypto.js";
import { toBase64Url } from "./utils/base64.js";

const textEncoder = new TextEncoder();

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchLike = (url, init) => fetch(url, init);

export class GatepointHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = "GatepointHttpError";
  }
}

interface AccessTokenState {
  token: string;
  expiresAt: number;
}

export interface GatepointClientOptions {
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

export interface PolicyRecord {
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

export class GatepointClient {
  private readonly fetchImpl: FetchLike;

  private accessToken?: AccessTokenState;

  private cachedPublicKey?: string;

  constructor(public readonly options: GatepointClientOptions) {
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
  }

  private buildUrl(path: string): string {
    return new URL(path, this.options.baseUrl).toString();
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

      throw new GatepointHttpError(
        response.status,
        body,
        `Gatepoint request to ${path} failed with status ${response.status}`,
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

    return verify.access_token;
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
        "x-gatepoint-date": dateHeader,
        "x-gatepoint-nonce": nonce,
        "x-gatepoint-alg": "Ed25519",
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
        "x-gatepoint-date": dateHeader,
        "x-gatepoint-nonce": nonce,
        "x-gatepoint-alg": "Ed25519",
        "x-gatepoint-signature": signature,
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

    return this.signedJsonRequest<CertificateResponse>("/v1/auth/certificate", payload);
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

// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointClient */
export const ConduitClient = GatepointClient;
/** @deprecated use GatepointClient */
export type ConduitClient = GatepointClient;
/** @deprecated use GatepointClientOptions */
export type ConduitClientOptions = GatepointClientOptions;
/** @deprecated use GatepointHttpError */
export const ConduitHttpError = GatepointHttpError;
/** @deprecated use GatepointHttpError */
export type ConduitHttpError = GatepointHttpError;
