import { randomBytes } from "crypto";
import { TextEncoder } from "util";
import fetch from "node-fetch";
import { canonicalize } from "json-canonicalize";
import { sign } from "@noble/ed25519";
import { decodePrivateKey, derivePublicKeyB64Url } from "./crypto.js";
import { toBase64Url } from "./utils/base64.js";
const textEncoder = new TextEncoder();
const defaultFetch = (url, init) => fetch(url, init);
export const DEFAULT_HTTP_TIMEOUT_MS = 10000;
const hasHeader = (headers, name) => {
    const target = name.toLowerCase();
    return Object.keys(headers).some((key) => key.toLowerCase() === target);
};
export const prepareHttpRequestBody = (payload, headers, method) => {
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
        if (payload instanceof Uint8Array) {
            if (!hasHeader(headers, "content-type")) {
                headers["content-type"] = "application/octet-stream";
            }
            return Buffer.from(payload);
        }
        if (Buffer.isBuffer(payload)) {
            if (!hasHeader(headers, "content-type")) {
                headers["content-type"] = "application/octet-stream";
            }
            return payload;
        }
        if (payload instanceof ArrayBuffer) {
            if (!hasHeader(headers, "content-type")) {
                headers["content-type"] = "application/octet-stream";
            }
            return Buffer.from(payload);
        }
        if (ArrayBuffer.isView(payload)) {
            if (!hasHeader(headers, "content-type")) {
                headers["content-type"] = "application/octet-stream";
            }
            return Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
        }
        if (!hasHeader(headers, "content-type")) {
            headers["content-type"] = "application/json";
        }
        try {
            return JSON.stringify(payload);
        }
        catch {
            throw new Error("Payload must be JSON-serializable.");
        }
    }
    throw new Error("Unsupported payload type provided.");
};
export const serializeResponseHeaders = (headers) => {
    const record = {};
    headers.forEach((value, key) => {
        record[key] = value;
    });
    return record;
};
export const readHttpResponse = async (response) => {
    const contentType = response.headers.get("content-type") ?? "";
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0) {
        return { body: null, encoding: contentType.includes("json") ? "json" : "text" };
    }
    const text = buffer.toString("utf-8");
    if (contentType.includes("json")) {
        try {
            return { body: JSON.parse(text), encoding: "json" };
        }
        catch {
            return { body: text, encoding: "text" };
        }
    }
    if (contentType.startsWith("text/") || contentType.includes("charset")) {
        return { body: text, encoding: "text" };
    }
    return { body: buffer.toString("base64"), encoding: "base64" };
};
export class ConduitHttpError extends Error {
    constructor(status, body, message) {
        super(message);
        this.status = status;
        this.body = body;
        this.name = "ConduitHttpError";
    }
}
export function deriveToolIdFromUrl(url) {
    let parsed;
    try {
        parsed = new URL(url);
    }
    catch (error) {
        throw new Error(`Unable to derive tool ID from request URL "${url}". Provide options.toolId explicitly.`);
    }
    const sanitize = (value) => value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
    const hostPart = sanitize(parsed.hostname);
    const portPart = parsed.port ? sanitize(parsed.port) : "";
    const segments = [hostPart, portPart].filter(Boolean);
    const candidate = segments.join("_").replace(/_{2,}/g, "_").replace(/-{2,}/g, "-");
    if (!candidate) {
        throw new Error(`Unable to derive tool ID from request URL "${url}". Provide options.toolId explicitly.`);
    }
    return candidate;
}
export function deriveToolIdFromFunctionName(name) {
    const segments = name
        .split(/[\.\s/]+/g)
        .map((segment) => segment
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, ""))
        .filter(Boolean);
    const suffix = segments.join("_");
    if (!suffix) {
        throw new Error(`Unable to derive tool ID from function name "${name}". Provide options.toolId explicitly.`);
    }
    return `fn_${suffix}`;
}
export class ConduitClient {
    constructor(options) {
        this.options = options;
        this.fetchImpl = options.fetchImpl ?? defaultFetch;
    }
    buildUrl(path) {
        return new URL(path, this.options.baseUrl).toString();
    }
    hasHeader(headers, name) {
        return hasHeader(headers, name);
    }
    prepareHttpRequestBody(payload, headers) {
        return prepareHttpRequestBody(payload, headers);
    }
    serializeResponseHeaders(headers) {
        return serializeResponseHeaders(headers);
    }
    async readHttpResponse(response) {
        return readHttpResponse(response);
    }
    async derivePublicKey() {
        if (this.options.agentPublicKey) {
            return this.options.agentPublicKey;
        }
        if (this.cachedPublicKey) {
            return this.cachedPublicKey;
        }
        this.cachedPublicKey = await derivePublicKeyB64Url(this.options.agentPrivateKey);
        return this.cachedPublicKey;
    }
    async fetchJson(path, init) {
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
            let body = text;
            if (text) {
                try {
                    body = JSON.parse(text);
                }
                catch {
                    body = text;
                }
            }
            throw new ConduitHttpError(response.status, body, `Conduit request to ${path} failed with status ${response.status}`);
        }
        return (await response.json());
    }
    async registerAgent() {
        const publicKey = await this.derivePublicKey();
        return this.fetchJson("/v1/agents/register", {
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
    async requestChallenge() {
        return this.fetchJson("/v1/auth/challenge", {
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
    async signAuthenticationPayload(payload) {
        const message = JSON.stringify(payload);
        const privateKey = decodePrivateKey(this.options.agentPrivateKey);
        const signature = await sign(textEncoder.encode(message), privateKey);
        return toBase64Url(signature);
    }
    async verifyChallenge(nonce, timestamp) {
        const signature = await this.signAuthenticationPayload({
            tenant_id: this.options.tenantId,
            agent_id: this.options.agentId,
            nonce,
            ts: timestamp,
        });
        return this.fetchJson("/v1/auth/verify", {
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
    async getAccessToken() {
        if (this.accessToken && Date.now() < this.accessToken.expiresAt - 30000) {
            return this.accessToken.token;
        }
        const challenge = await this.requestChallenge();
        const timestamp = new Date().toISOString();
        const verify = await this.verifyChallenge(challenge.nonce, timestamp);
        const expiresAt = Date.parse(verify.expires_at);
        this.accessToken = {
            token: verify.access_token,
            expiresAt: Number.isNaN(expiresAt) ? Date.now() + 10 * 60000 : expiresAt,
        };
        // Certificates are bound to the token nonce. Refresh after obtaining a new token.
        this.agentCertificate = undefined;
        return verify.access_token;
    }
    shouldRefreshCertificate(error) {
        if (typeof error.body !== "object" || error.body === null) {
            return false;
        }
        const code = error.body.error?.code;
        if (typeof code !== "string") {
            return false;
        }
        return code.startsWith("certificate_") && code !== "certificate_identity_mismatch";
    }
    async getAgentCertificate(forceRefresh = false) {
        if (!forceRefresh &&
            this.agentCertificate &&
            Date.now() < this.agentCertificate.expiresAt - 30000) {
            return this.agentCertificate;
        }
        const publicKey = await this.derivePublicKey();
        await this.issueCertificate(publicKey);
        if (!this.agentCertificate) {
            throw new Error("Failed to cache issued certificate state.");
        }
        return this.agentCertificate;
    }
    async signRequest(method, url, body, dateHeader, nonce) {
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
    async signedJsonRequest(path, body, options = {}) {
        const method = options.method ?? "POST";
        const url = new URL(path, this.options.baseUrl);
        const token = await this.getAccessToken();
        const dateHeader = new Date().toISOString();
        const nonce = toBase64Url(randomBytes(16));
        const signature = await this.signRequest(method, url, body, dateHeader, nonce);
        return this.fetchJson(path, {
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
    async issueCertificate(subjectPublicKeyB64Url, expiresInSeconds) {
        const payload = {
            subject_pubkey_b64url: subjectPublicKeyB64Url,
        };
        if (typeof expiresInSeconds === "number") {
            payload.expires_in_seconds = expiresInSeconds;
        }
        const response = await this.signedJsonRequest("/v1/auth/certificate", payload);
        const parsedExpiry = Date.parse(response.certificate.expires_at);
        const fallbackTtl = typeof expiresInSeconds === "number" ? expiresInSeconds * 1000 : 15 * 60 * 1000;
        this.agentCertificate = {
            certificate: response.certificate,
            signature: response.signature_b64url,
            expiresAt: Number.isNaN(parsedExpiry) ? Date.now() + fallbackTtl : parsedExpiry,
        };
        return response;
    }
    async completeToolCall(toolCallId, certificateState, result) {
        let attempt = 0;
        let currentCertificate = certificateState;
        while (attempt < 2) {
            const resultPayload = { status: result.status };
            if (result.http_response) {
                resultPayload.http_response = result.http_response;
            }
            if (result.error_code !== undefined) {
                resultPayload.error_code = result.error_code;
            }
            if (result.error_message !== undefined) {
                resultPayload.error_message = result.error_message;
            }
            const body = {
                tenant_id: this.options.tenantId,
                agent_id: this.options.agentId,
                tool_call_id: toolCallId,
                certificate: currentCertificate.certificate,
                certificate_signature_b64url: currentCertificate.signature,
                result: resultPayload,
            };
            try {
                return await this.signedJsonRequest("/v1/call/complete", body);
            }
            catch (error) {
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
    async executeDecision(decision, certificateState) {
        switch (decision.execution?.kind) {
            case "http":
                throw new Error("HTTP decisions must now be executed by the caller.");
            default:
                throw new Error(`Unsupported execution kind: ${decision.execution?.kind ?? "unknown"}`);
        }
    }
    async submitToolCall(request) {
        let attempt = 0;
        while (attempt < 2) {
            const certificate = await this.getAgentCertificate(attempt > 0);
            const body = {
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
                const response = await this.signedJsonRequest("/v1/call", body);
                return { response, certificate };
            }
            catch (error) {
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
    async callTool(request) {
        const { response, certificate } = await this.submitToolCall(request);
        if ("result" in response) {
            return response;
        }
        return this.executeDecision(response.decision, certificate);
    }
    async completeToolCallDecision(decision, certificateState, result) {
        return this.completeToolCall(decision.tool_call_id, certificateState, result);
    }
    async preflightHttp(request, options) {
        const args = { url: request.url };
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
        const { response, certificate } = await this.submitToolCall({
            tool_id: toolId,
            intent: options?.intent ?? "http_request",
            args,
            meta: options?.meta,
        });
        if ("result" in response) {
            return { type: "result", response };
        }
        const decision = response.decision;
        return {
            type: "decision",
            decision,
            complete: (resultPayload) => this.completeToolCall(decision.tool_call_id, certificate, resultPayload),
        };
    }
    async callHttp(request, options) {
        const args = { url: request.url };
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
        return this.callTool({
            tool_id: toolId,
            intent: options?.intent ?? "http_request",
            args,
            meta: options?.meta,
        });
    }
    async preflightFunction(invocation, options) {
        const args = {
            name: invocation.name,
            args: invocation.args,
        };
        if (invocation.context) {
            args.context = invocation.context;
        }
        const toolId = options?.toolId ?? deriveToolIdFromFunctionName(invocation.name);
        const { response, certificate } = await this.submitToolCall({
            tool_id: toolId,
            intent: options?.intent ?? "function_call",
            args,
            meta: options?.meta,
        });
        if ("result" in response) {
            return { type: "result", response };
        }
        const decision = response.decision;
        return {
            type: "decision",
            decision,
            complete: (resultPayload) => this.completeToolCall(decision.tool_call_id, certificate, resultPayload),
        };
    }
    async submitIntent(intent, toolId, args, meta) {
        return this.callTool({
            tool_id: toolId,
            intent,
            args,
            meta,
        });
    }
    async submitPolicy(policy, options = {}) {
        const certificateState = await this.getAgentCertificate();
        const canonicalPolicy = canonicalize(policy);
        const privateKey = decodePrivateKey(this.options.agentPrivateKey);
        const signature = await sign(textEncoder.encode(canonicalPolicy), privateKey);
        const body = {
            policy,
            certificate: certificateState.certificate,
            certificate_signature_b64url: certificateState.signature,
            policy_signature_b64url: toBase64Url(signature),
        };
        if (typeof options.isEnabled === "boolean") {
            body.is_enabled = options.isEnabled;
        }
        return this.signedJsonRequest("/v1/policies/submit", body, { expectStatus: 201 });
    }
    async listPolicies(options = {}) {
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
        return this.signedJsonRequest(path, null, { method: "GET" });
    }
    async setPolicyEnabled(policyRecordId, isEnabled) {
        return this.signedJsonRequest(`/v1/policies/${policyRecordId}`, { is_enabled: isEnabled }, { method: "PATCH" });
    }
    // Key management methods
    async listKeys() {
        return this.signedJsonRequest("/v1/agent/keys", null, { method: "GET" });
    }
    async revokeKey(keyId, reason) {
        return this.signedJsonRequest(`/v1/agent/keys/${keyId}/revoke`, { reason });
    }
    // Convenience methods for testing
    async getChallenge() {
        return this.requestChallenge();
    }
}
