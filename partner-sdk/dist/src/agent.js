import { ConduitClient, ConduitHttpError, } from "./client.js";
import { derivePublicKeyB64Url } from "./crypto.js";
export class ConduitAgent {
    constructor(options) {
        this.registered = false;
        this.client = new ConduitClient(options);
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
            if (error instanceof ConduitHttpError && error.status === 409) {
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
                throw new Error("Agent must be registered before it can interact with Conduit. Call agent.register() first.");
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
     * Registers the agent with Conduit if it has not been registered yet. This is
     * required before invoking any tools when {@link ConduitAgentOptions.autoRegister}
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
        const response = await this.client.callHttp(request, {
            toolId: callOptions?.toolId,
            intent: callOptions?.intent,
            meta: callOptions?.meta,
        });
        return response.result;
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
export const createConduitAgent = (options) => new ConduitAgent(options);
