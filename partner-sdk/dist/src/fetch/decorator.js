import { GatepointAgent } from "../agent.js";
import { deriveToolIdFromUrl, readHttpResponse, serializeResponseHeaders, } from "../client.js";
const DEFAULT_INTENT = "http_request";
/** Reads the per-request metadata, preferring `gatepoint` over the deprecated `conduit` key. */
const readFetchMetadata = (init) => init?.gatepoint ?? init?.conduit;
export class GatepointFetchError extends Error {
    constructor(message, call, decision) {
        super(message);
        this.call = call;
        this.decision = decision;
        this.name = "GatepointFetchError";
    }
}
// Kept as "conduit.*" so SDK copies from before the rename, loaded in the same process,
// share one decorator state instead of decorating fetch twice.
const globalStateSymbol = Symbol.for("conduit.fetch.decorator");
const responseBodyFromToolCall = (response) => {
    const body = response.body;
    switch (response.body_encoding) {
        case "json":
            return body == null ? "null" : JSON.stringify(body);
        case "text":
            return typeof body === "string" ? body : body == null ? "" : String(body);
        case "base64":
            if (typeof body !== "string") {
                return Buffer.alloc(0);
            }
            return Buffer.from(body, "base64");
        default:
            return body == null ? null : String(body);
    }
};
const headersToRecord = (headers) => {
    if (!headers) {
        return {};
    }
    if (headers instanceof Headers) {
        const result = {};
        headers.forEach((value, key) => {
            result[key] = value;
        });
        return result;
    }
    if (Array.isArray(headers)) {
        return headers.reduce((acc, [key, value]) => {
            acc[key] = String(value);
            return acc;
        }, {});
    }
    return Object.entries(headers).reduce((acc, [key, value]) => {
        if (typeof value === "undefined") {
            return acc;
        }
        acc[key] = Array.isArray(value) ? value.join(", ") : String(value);
        return acc;
    }, {});
};
const mergeHeaders = (base, overrides) => {
    const result = { ...base };
    for (const [key, value] of Object.entries(overrides)) {
        result[key] = value;
    }
    return result;
};
const getHeaderValue = (headers, name) => {
    const target = name.toLowerCase();
    for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() === target) {
            return value;
        }
    }
    return undefined;
};
const coerceFormValue = (value) => {
    const trimmed = value.trim();
    if (!trimmed) {
        return value;
    }
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) ? numeric : value;
};
const buildAutoMetadata = (headers, body, method) => {
    const meta = { http_method: method };
    const contentType = getHeaderValue(headers, "content-type");
    if (typeof body === "string" && contentType?.includes("application/x-www-form-urlencoded")) {
        const params = new URLSearchParams(body);
        const parsed = {};
        for (const [key, value] of params.entries()) {
            parsed[key] = coerceFormValue(value);
        }
        if (Object.keys(parsed).length > 0) {
            meta.form_payload = parsed;
        }
    }
    return meta;
};
const isRequestObject = (input) => typeof Request !== "undefined" && input instanceof Request;
const normalizeUrl = (input) => {
    if (typeof input === "string") {
        return input;
    }
    if (input instanceof URL) {
        return input.toString();
    }
    if (isRequestObject(input)) {
        return input.url;
    }
    return String(input);
};
const cloneRequestBody = async (request, init) => {
    if (init?.body !== undefined) {
        return init.body;
    }
    if (!request.bodyUsed) {
        try {
            const clone = request.clone();
            const arrayBuffer = await clone.arrayBuffer();
            if (arrayBuffer.byteLength === 0) {
                return undefined;
            }
            return Buffer.from(arrayBuffer);
        }
        catch {
            return undefined;
        }
    }
    return undefined;
};
const serializePayload = async (body) => {
    if (body === undefined || body === null) {
        return undefined;
    }
    if (typeof body === "string") {
        return body;
    }
    if (body instanceof URLSearchParams) {
        return body.toString();
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) {
        const buffer = Buffer.from(await body.arrayBuffer());
        return buffer;
    }
    if (Buffer.isBuffer(body)) {
        return body;
    }
    if (body instanceof ArrayBuffer) {
        return Buffer.from(body);
    }
    if (ArrayBuffer.isView(body)) {
        return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    }
    return body;
};
const buildGatewayRequest = async (input, init) => {
    const url = normalizeUrl(input);
    let method = init?.method ?? "GET";
    let headers = {};
    let body;
    if (isRequestObject(input)) {
        method = input.method || method;
        headers = mergeHeaders(headers, headersToRecord(input.headers));
        body = await serializePayload(await cloneRequestBody(input, init));
    }
    const initHeaders = headersToRecord(init?.headers);
    headers = mergeHeaders(headers, initHeaders);
    if (init?.body !== undefined) {
        body = await serializePayload(init.body);
    }
    const normalizedMethod = (method || "GET").toUpperCase();
    const metadata = readFetchMetadata(init)?.meta;
    const timeoutMs = readFetchMetadata(init)?.timeoutMs;
    const autoMeta = buildAutoMetadata(headers, body, normalizedMethod);
    const combinedMeta = metadata ? { ...autoMeta, ...metadata } : autoMeta;
    return {
        url,
        method: normalizedMethod,
        headers,
        payload: body,
        ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
        ...(Object.keys(combinedMeta).length > 0 ? { meta: combinedMeta } : {}),
    };
};
const attachGatepointMetadata = (response, decision, call) => {
    const gatepointResponse = response;
    const value = {
        ...(decision ? { decision } : {}),
        ...(call ? { call } : {}),
    };
    // `conduit` is the deprecated name of the same metadata, kept for existing callers.
    for (const key of ["gatepoint", "conduit"]) {
        Object.defineProperty(gatepointResponse, key, {
            value,
            enumerable: false,
            configurable: false,
            writable: false,
        });
    }
    return gatepointResponse;
};
const buildResponse = (call) => {
    const response = call.data?.response;
    if (!response) {
        throw new GatepointFetchError("Gateway did not return an HTTP response.", call);
    }
    const body = responseBodyFromToolCall(response);
    const headers = new Headers(response.headers);
    const rawResponse = new Response(body, {
        status: response.status || 0,
        statusText: response.status_text || "",
        headers,
    });
    return attachGatepointMetadata(rawResponse, undefined, call);
};
const getState = () => globalThis[globalStateSymbol];
const setState = (state) => {
    globalThis[globalStateSymbol] = state;
};
const resolveAgent = async (state, options) => {
    if (options.agent) {
        return options.agent;
    }
    return state.agentPromise;
};
export const decorateGlobalFetch = (options) => {
    if (typeof fetch !== "function") {
        throw new Error("Global fetch is not available in this environment.");
    }
    const existingState = getState();
    if (existingState) {
        return;
    }
    const originalFetch = fetch.bind(globalThis);
    const defaultIntent = options.defaultIntent ?? DEFAULT_INTENT;
    const defaultMeta = options.defaultMeta ?? {};
    const agentPromise = (async () => {
        if (options.agent) {
            return options.agent;
        }
        if (!options.agentOptions) {
            throw new Error("decorateGlobalFetch requires agentOptions or a preconstructed agent when invoked directly.");
        }
        return new GatepointAgent({
            ...options.agentOptions,
        });
    })();
    let decoratorState;
    const decorated = async (input, init) => {
        const signal = init?.signal ?? (isRequestObject(input) ? input.signal : undefined);
        if (signal?.aborted) {
            throw new DOMException(signal.reason ?? "The operation was aborted.", "AbortError");
        }
        const gatepointMeta = readFetchMetadata(init);
        const agent = await resolveAgent(decoratorState, options);
        const request = await buildGatewayRequest(input, init);
        const toolId = gatepointMeta?.toolId ?? deriveToolIdFromUrl(request.url);
        const intent = gatepointMeta?.intent ?? decoratorState.defaultIntent;
        const meta = { ...decoratorState.defaultMeta, ...(request.meta ?? {}) };
        const client = agent.getClient();
        const preflight = await client.preflightHttp({
            url: request.url,
            method: request.method,
            headers: request.headers,
            payload: request.payload,
            timeoutMs: request.timeoutMs,
        }, {
            toolId,
            intent,
            meta,
        });
        if (preflight.type === "result") {
            const call = preflight.response.result;
            if (call.status !== "succeeded") {
                throw new GatepointFetchError(`Tool call did not succeed (status: ${call.status}).`, call);
            }
            return buildResponse(call);
        }
        const { decision, complete } = preflight;
        if (decision.status === "denied") {
            const suffix = decision.reason ? `: ${decision.reason}` : ".";
            throw new GatepointFetchError(`Gateway denied HTTP request${suffix}`, undefined, decision);
        }
        if (decision.status === "requires_approval") {
            throw new GatepointFetchError("Gateway requires approval before executing HTTP request.", undefined, decision);
        }
        if (!decision.execution || decision.execution.kind !== "http") {
            throw new GatepointFetchError("Gateway did not provide HTTP execution instructions for approved request.", undefined, decision);
        }
        const startedAt = Date.now();
        let upstreamResponse;
        try {
            upstreamResponse = await decoratorState.originalFetch(input, init);
        }
        catch (error) {
            const durationMs = Date.now() - startedAt;
            let errorCode = "upstream_error";
            let errorMessage = error instanceof Error ? error.message : String(error);
            if (error instanceof Error && error.name === "AbortError") {
                errorCode = "upstream_timeout";
                const timeoutValue = typeof request.timeoutMs === "number"
                    ? request.timeoutMs
                    : typeof decision.execution.request.timeout_ms === "number"
                        ? decision.execution.request.timeout_ms
                        : undefined;
                errorMessage =
                    typeof timeoutValue === "number"
                        ? `Request to ${request.url} timed out after ${timeoutValue}ms.`
                        : `Request to ${request.url} timed out.`;
            }
            await complete({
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
            throw error;
        }
        const responseClone = upstreamResponse.clone();
        const responseHeaders = serializeResponseHeaders(responseClone.headers);
        const responseBody = await readHttpResponse(responseClone);
        const durationMs = Date.now() - startedAt;
        const completionPayload = {
            status: upstreamResponse.ok ? "succeeded" : "failed",
            http_response: {
                status: upstreamResponse.status,
                status_text: upstreamResponse.statusText,
                headers: responseHeaders,
                body: responseBody.body ?? null,
                body_encoding: responseBody.encoding,
                duration_ms: durationMs,
            },
            error_code: upstreamResponse.ok ? undefined : `http_status_${upstreamResponse.status}`,
            error_message: upstreamResponse.ok ? undefined : upstreamResponse.statusText,
        };
        const completion = await complete(completionPayload);
        const call = completion.result;
        return attachGatepointMetadata(upstreamResponse, decision, call);
    };
    decoratorState = {
        originalFetch,
        decoratedFetch: decorated,
        agentPromise,
        defaultIntent,
        defaultMeta,
    };
    let overrideApplied = false;
    try {
        Object.defineProperty(globalThis, "fetch", {
            value: decorated,
            configurable: true,
            writable: true,
        });
        overrideApplied = globalThis.fetch === decorated;
    }
    catch {
        overrideApplied = false;
    }
    if (!overrideApplied) {
        try {
            globalThis.fetch = decorated;
            overrideApplied = globalThis.fetch === decorated;
        }
        catch {
            overrideApplied = false;
        }
    }
    if (!overrideApplied) {
        throw new Error("Gatepoint fetch decorator could not override the global fetch implementation.");
    }
    setState(decoratorState);
};
export const getOriginalFetch = () => getState()?.originalFetch;
export const resetGatepointFetch = () => {
    const state = getState();
    if (!state) {
        return;
    }
    if (globalThis.fetch === state.decoratedFetch) {
        Object.defineProperty(globalThis, "fetch", {
            value: state.originalFetch,
            configurable: true,
            writable: true,
        });
    }
    else {
        globalThis.fetch = state.originalFetch;
    }
    setState(undefined);
};
export const isFetchDecorated = () => {
    const state = getState();
    return Boolean(state && globalThis.fetch === state.decoratedFetch);
};
// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointFetchError */
export const ConduitFetchError = GatepointFetchError;
/** @deprecated use resetGatepointFetch */
export const resetConduitFetch = resetGatepointFetch;
