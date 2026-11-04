import { type BodyInit, type RequestInit, type Response } from "node-fetch";
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
export declare const DEFAULT_HTTP_TIMEOUT_MS = 10000;
export declare const prepareHttpRequestBody: (payload: unknown, headers: Record<string, string>, method?: string) => BodyInit | undefined;
export declare const serializeResponseHeaders: (headers: Headers) => Record<string, string>;
export interface HttpResponseLike {
    headers: Headers;
    arrayBuffer(): Promise<ArrayBuffer>;
}
export declare const readHttpResponse: (response: HttpResponseLike) => Promise<{
    body: unknown;
    encoding: "json" | "text" | "base64";
}>;
export declare class GatepointHttpError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(status: number, body: unknown, message: string);
}
export interface GatepointClientOptions {
    readonly baseUrl: string;
    readonly tenantId: string;
    readonly agentId: string;
    readonly agentPrivateKey: string;
    readonly agentPublicKey?: string;
    readonly tenantApiKey: string;
    readonly fetchImpl?: FetchLike;
}
interface RegisterAgentResponse {
    agent_id: string;
}
interface ChallengeResponse {
    nonce: string;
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
export type ToolCallDecisionStatus = "approved" | "denied" | "requires_approval";
interface ToolCallDecisionBase {
    status: ToolCallDecisionStatus;
    tool_call_id: string;
    tool_id: string;
    intent: string | null;
    metadata: Record<string, unknown> | null;
    reason?: string | null;
}
export interface ToolCallDecisionHttp extends ToolCallDecisionBase {
    execution?: {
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
        [key: string]: unknown;
    };
}
export interface ToolCallDecisionFunction extends ToolCallDecisionBase {
    execution?: {
        kind: "function";
        name: string;
        args: unknown[];
    };
    data: {
        request: {
            name: string;
            args: unknown[];
            context?: Record<string, unknown> | null;
        };
        [key: string]: unknown;
    };
}
export type ToolCallDecision = ToolCallDecisionHttp | ToolCallDecisionFunction;
export type ToolCallSubmissionResponse<T = unknown> = {
    result: ToolCallResult<T>;
} | {
    decision: ToolCallDecision;
};
export interface ToolCallCompletionPayload {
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
    function_result?: {
        name: string;
        args: unknown[];
        result?: unknown;
        duration_ms?: number | null;
        error?: {
            name?: string | null;
            message?: string | null;
            stack?: string | null;
        } | null;
    };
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
export interface GatewayFunctionInvocation {
    name: string;
    args: unknown[];
    context?: Record<string, unknown> | null;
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
export interface FunctionToolCallData {
    request: {
        name: string;
        args: unknown[];
        context?: Record<string, unknown> | null;
    };
    response?: {
        result?: unknown;
        duration_ms?: number | null;
        error?: {
            name?: string | null;
            message?: string | null;
            stack?: string | null;
        } | null;
    };
}
export declare function deriveToolIdFromUrl(url: string): string;
export declare function deriveToolIdFromFunctionName(name: string): string;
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
export type PolicyRuleOperator = "equals" | "not_equals" | "in" | "not_in" | "prefix" | "suffix" | "regex" | "exists" | "not_exists" | "greater_than" | "greater_than_or_equal" | "less_than" | "less_than_or_equal" | "length_greater_than" | "length_less_than" | "contains" | "contains_any" | "hostname_in";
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
export declare class GatepointClient {
    readonly options: GatepointClientOptions;
    private readonly fetchImpl;
    private accessToken?;
    private agentCertificate?;
    private cachedPublicKey?;
    constructor(options: GatepointClientOptions);
    private buildUrl;
    private hasHeader;
    private prepareHttpRequestBody;
    private serializeResponseHeaders;
    private readHttpResponse;
    private derivePublicKey;
    private fetchJson;
    registerAgent(): Promise<RegisterAgentResponse>;
    private requestChallenge;
    private signAuthenticationPayload;
    private verifyChallenge;
    getAccessToken(): Promise<string>;
    private shouldRefreshCertificate;
    private getAgentCertificate;
    private signRequest;
    private signedJsonRequest;
    issueCertificate(subjectPublicKeyB64Url: string, expiresInSeconds?: number): Promise<CertificateResponse>;
    private completeToolCall;
    private executeDecision;
    private submitToolCall;
    callTool<T = unknown>(request: ToolCallRequest): Promise<ToolCallResponse<T>>;
    completeToolCallDecision<T = unknown>(decision: ToolCallDecision, certificateState: AgentCertificateState, result: ToolCallCompletionPayload): Promise<ToolCallResponse<T>>;
    preflightHttp<T = HttpToolCallData>(request: GatewayHttpRequest, options?: {
        toolId?: string;
        intent?: string;
        meta?: Record<string, unknown>;
    }): Promise<{
        type: "result";
        response: ToolCallResponse<T>;
    } | {
        type: "decision";
        decision: ToolCallDecisionHttp;
        complete: (result: ToolCallCompletionPayload) => Promise<ToolCallResponse<T>>;
    }>;
    callHttp<T = HttpToolCallData>(request: GatewayHttpRequest, options?: {
        toolId?: string;
        intent?: string;
        meta?: Record<string, unknown>;
    }): Promise<ToolCallResponse<T>>;
    preflightFunction<T = FunctionToolCallData>(invocation: GatewayFunctionInvocation, options?: {
        toolId?: string;
        intent?: string;
        meta?: Record<string, unknown>;
    }): Promise<{
        type: "result";
        response: ToolCallResponse<T>;
    } | {
        type: "decision";
        decision: ToolCallDecisionFunction;
        complete: (result: ToolCallCompletionPayload) => Promise<ToolCallResponse<T>>;
    }>;
    submitIntent<T = unknown>(intent: string, toolId: string, args?: unknown, meta?: Record<string, unknown>): Promise<ToolCallResponse<T>>;
    listPolicies(options?: ListPoliciesOptions): Promise<ListPoliciesResponse>;
    listKeys(): Promise<ListKeysResponse>;
    revokeKey(keyId: string, reason: string): Promise<RevokeKeyResponse>;
    getChallenge(): Promise<ChallengeResponse>;
}
/** @deprecated use GatepointClient */
export declare const ConduitClient: typeof GatepointClient;
/** @deprecated use GatepointClient */
export type ConduitClient = GatepointClient;
/** @deprecated use GatepointClientOptions */
export type ConduitClientOptions = GatepointClientOptions;
/** @deprecated use GatepointHttpError */
export declare const ConduitHttpError: typeof GatepointHttpError;
/** @deprecated use GatepointHttpError */
export type ConduitHttpError = GatepointHttpError;
export {};
//# sourceMappingURL=client.d.ts.map