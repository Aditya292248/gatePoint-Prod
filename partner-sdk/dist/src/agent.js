import { GatepointClient, GatepointHttpError, DEFAULT_HTTP_TIMEOUT_MS, prepareHttpRequestBody, readHttpResponse, serializeResponseHeaders, } from "./client.js";
import { derivePublicKeyB64Url } from "./crypto.js";
export class GatepointAgent {
    constructor(options) {
        this.registered = false;
        this.client = new GatepointClient(options);
        this.autoRegister = options.autoRegister ?? true;
        this.autoIssueCertificate = options.autoIssueCertificate ?? true;
    }
    async performRegistration() {
        if (this.registered) {
            return;
        }
        try {
            await this.client.registerAgent();
        }
        catch (error) {
            if (error instanceof GatepointHttpError && error.status === 409) {
                // Already registered – continue with the existing agent record.
            }
            else {
                throw error;
            }
        }
        if (this.autoIssueCertificate) {
            const publicKey = await derivePublicKeyB64Url(this.client.options.agentPrivateKey);
            await this.client.issueCertificate(publicKey);
        }
        this.registered = true;
    }
    async ensureRegistered() {
        if (this.registered) {
            return;
        }
        if (!this.registrationPromise) {
            if (!this.autoRegister) {
                throw new Error("Agent must be registered before it can interact with Gatepoint. Call agent.register() first.");
            }
            this.registrationPromise = this.performRegistration();
        }
        await this.registrationPromise;
    }
    async ensureReady() {
        await this.ensureRegistered();
    }
    /**
     * Ensures the agent is registered and has an active certificate. Useful when
     * performing any setup before the agent starts receiving requests.
     */
    async ready() {
        await this.ensureReady();
    }
    /**
     * Registers the agent with Gatepoint if it has not been registered yet. This is
     * required before invoking any tools when {@link GatepointAgentOptions.autoRegister}
     * is set to `false`.
     */
    async register() {
        if (!this.registrationPromise || this.registered) {
            this.registrationPromise = this.performRegistration();
        }
        await this.registrationPromise;
    }
    /**
     * Direct access to the underlying low-level client for advanced workflows.
     */
    getClient() {
        return this.client;
    }
    async invokeTool(toolId, args, options = {}) {
        await this.ensureReady();
        const response = await this.client.callTool({
            tool_id: toolId,
            args,
            intent: options.intent,
            meta: options.meta,
        });
        return response.result;
    }
    async http(requestOrUrl, options) {
        await this.ensureReady();
        let request;
        let callOptions;
        if (typeof requestOrUrl === "string") {
            const { toolId, intent, meta, ...requestConfig } = (options ?? {});
            request = { url: requestOrUrl, ...requestConfig };
            callOptions = { toolId, intent, meta };
        }
        else {
            request = requestOrUrl;
            callOptions = options;
        }
        const preflight = await this.client.preflightHttp(request, {
            toolId: callOptions?.toolId,
            intent: callOptions?.intent,
            meta: callOptions?.meta,
        });
        if (preflight.type === "result") {
            return preflight.response.result;
        }
        const { decision, complete } = preflight;
        if (decision.status === "denied") {
            const suffix = decision.reason ? `: ${decision.reason}` : ".";
            throw new Error(`Gateway denied HTTP request${suffix}`);
        }
        if (decision.status === "requires_approval") {
            throw new Error("Gateway requires approval before executing HTTP request.");
        }
        if (!decision.execution || decision.execution.kind !== "http") {
            throw new Error("Gateway did not provide HTTP execution instructions for approved request.");
        }
        const executionRequest = decision.execution.request;
        const headers = { ...executionRequest.headers };
        const method = executionRequest.method || "GET";
        const timeoutMs = typeof executionRequest.timeout_ms === "number"
            ? executionRequest.timeout_ms
            : DEFAULT_HTTP_TIMEOUT_MS;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        const startedAt = Date.now();
        const finalize = async (result) => {
            const completion = await complete(result);
            return completion.result;
        };
        try {
            if (typeof fetch !== "function") {
                throw new Error("Global fetch is not available. Provide a fetch implementation when using GatepointAgent.http().");
            }
            const body = prepareHttpRequestBody(executionRequest.payload, headers, method);
            const response = await fetch(executionRequest.url, {
                method,
                headers,
                body: body,
                signal: controller.signal,
            });
            const durationMs = Date.now() - startedAt;
            const responseHeaders = serializeResponseHeaders(response.headers);
            const responseBody = await readHttpResponse(response);
            return finalize({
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
        }
        catch (error) {
            const durationMs = Date.now() - startedAt;
            let errorCode = "upstream_error";
            let errorMessage = error instanceof Error ? error.message : String(error);
            if (error instanceof Error && error.name === "AbortError") {
                errorCode = "upstream_timeout";
                errorMessage = `Request to ${executionRequest.url} timed out after ${timeoutMs}ms.`;
            }
            return finalize({
                status: "failed",
                error_code: errorCode,
                error_message: errorMessage,
                http_response: {
                    status: 0,
                    status_text: errorMessage,
                    headers: {},
                    body: null,
                    body_encoding: "text",
                    duration_ms: durationMs,
                },
            });
        }
        finally {
            clearTimeout(timeoutId);
        }
    }
    async httpJson(requestOrUrl, options) {
        const call = typeof requestOrUrl === 'string'
            ? await this.http(requestOrUrl, options)
            : await this.http(requestOrUrl, options);
        if (call.status !== "succeeded") {
            const upstreamStatus = call.data?.response?.status;
            const stage = (() => {
                if (!options || typeof options !== "object") {
                    return undefined;
                }
                const meta = 'meta' in options ? options.meta : undefined;
                return meta && typeof meta === "object" && typeof meta.stage === "string"
                    ? meta.stage
                    : undefined;
            })();
            const stageSuffix = stage ? ` for stage "${stage}"` : '';
            const upstreamSuffix = typeof upstreamStatus === "number"
                ? ` (upstream ${upstreamStatus})`
                : '';
            throw new Error(`Gateway HTTP call failed${upstreamSuffix}${stageSuffix}.`);
        }
        const response = call.data.response;
        if (!response) {
            const stage = (() => {
                if (!options || typeof options !== "object") {
                    return undefined;
                }
                const meta = "meta" in options ? options.meta : undefined;
                return meta && typeof meta === "object" && typeof meta.stage === "string"
                    ? meta.stage
                    : undefined;
            })();
            const stageSuffix = stage ? ` for stage "${stage}"` : "";
            throw new Error(`Gateway response${stageSuffix} is unavailable.`);
        }
        const encoding = response.body_encoding;
        if (encoding !== "json") {
            const stage = (() => {
                if (!options || typeof options !== "object") {
                    return undefined;
                }
                const meta = 'meta' in options ? options.meta : undefined;
                return meta && typeof meta === "object" && typeof meta.stage === "string"
                    ? meta.stage
                    : undefined;
            })();
            const stageSuffix = stage ? ` for stage "${stage}"` : '';
            throw new Error(`Gateway response body${stageSuffix} is not JSON (received ${encoding}).`);
        }
        return { call, data: response.body };
    }
    async get(url, options) {
        return this.http(url, options);
    }
    async delete(url, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "DELETE",
            toolId,
            intent,
            meta,
        });
    }
    async head(url, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "HEAD",
            toolId,
            intent,
            meta,
        });
    }
    async options(url, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "OPTIONS",
            toolId,
            intent,
            meta,
        });
    }
    async post(url, data, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "POST",
            payload: data,
            toolId,
            intent,
            meta,
        });
    }
    async put(url, data, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "PUT",
            payload: data,
            toolId,
            intent,
            meta,
        });
    }
    async patch(url, data, options) {
        const { toolId, intent, meta, ...requestConfig } = options ?? {};
        return this.http(url, {
            ...requestConfig,
            method: "PATCH",
            payload: data,
            toolId,
            intent,
            meta,
        });
    }
}
export const createGatepointAgent = (options) => new GatepointAgent(options);
// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointAgent */
export const ConduitAgent = GatepointAgent;
/** @deprecated use createGatepointAgent */
export const createConduitAgent = createGatepointAgent;
