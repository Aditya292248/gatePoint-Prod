import { GatepointAgent, type GatepointAgentOptions } from "../agent.js";
import {
  deriveToolIdFromUrl,
  readHttpResponse,
  serializeResponseHeaders,
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallDecisionHttp,
  type ToolCallResult,
  type ToolCallCompletionPayload,
} from "../client.js";

const DEFAULT_INTENT = "http_request";

export interface GatepointFetchMetadata {
  readonly toolId?: string;
  readonly intent?: string;
  readonly meta?: Record<string, unknown>;
  readonly timeoutMs?: number;
}

export type GatepointFetchInit = RequestInit & {
  /** Policy metadata for this call. */
  gatepoint?: GatepointFetchMetadata;
  /** @deprecated use `gatepoint`. Ignored when `gatepoint` is also set. */
  conduit?: GatepointFetchMetadata;
};

/** Reads the per-request metadata, preferring `gatepoint` over the deprecated `conduit` key. */
const readFetchMetadata = (init?: GatepointFetchInit): GatepointFetchMetadata | undefined =>
  init?.gatepoint ?? init?.conduit;

export interface GatepointFetchDecision {
  readonly decision?: ToolCallDecisionHttp;
  readonly call?: ToolCallResult<HttpToolCallData>;
}

export type GatepointFetchResponse = Response & {
  readonly gatepoint: GatepointFetchDecision;
  /** @deprecated use `gatepoint`. */
  readonly conduit: GatepointFetchDecision;
};

export class GatepointFetchError extends Error {
  constructor(
    message: string,
    public readonly call?: ToolCallResult<HttpToolCallData>,
    public readonly decision?: ToolCallDecisionHttp,
  ) {
    super(message);
    this.name = "GatepointFetchError";
  }
}

export interface DecorateFetchOptions {
  readonly agent?: GatepointAgent;
  readonly agentOptions?: GatepointAgentOptions;
  readonly defaultIntent?: string;
  readonly defaultMeta?: Record<string, unknown>;
}

interface DecoratorState {
  originalFetch: typeof fetch;
  decoratedFetch: typeof fetch;
  agentPromise: Promise<GatepointAgent>;
  defaultIntent: string;
  defaultMeta: Record<string, unknown>;
}

// Kept as "conduit.*" so SDK copies from before the rename, loaded in the same process,
// share one decorator state instead of decorating fetch twice.
const globalStateSymbol = Symbol.for("conduit.fetch.decorator");

type ToolCallResponseBody = NonNullable<HttpToolCallData["response"]>;

const responseBodyFromToolCall = (response: ToolCallResponseBody): BodyInit | null => {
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

const headersToRecord = (headers: HeadersInit | undefined): Record<string, string> => {
  if (!headers) {
    return {};
  }

  if (headers instanceof Headers) {
    const result: Record<string, string> = {};
    headers.forEach((value, key) => {
      result[key] = value;
    });
    return result;
  }

  if (Array.isArray(headers)) {
    return headers.reduce<Record<string, string>>((acc, [key, value]) => {
      acc[key] = String(value);
      return acc;
    }, {});
  }

  return Object.entries(headers).reduce<Record<string, string>>((acc, [key, value]) => {
    if (typeof value === "undefined") {
      return acc;
    }
    acc[key] = Array.isArray(value) ? value.join(", ") : String(value);
    return acc;
  }, {});
};

const mergeHeaders = (base: Record<string, string>, overrides: Record<string, string>): Record<string, string> => {
  const result: Record<string, string> = { ...base };

  for (const [key, value] of Object.entries(overrides)) {
    result[key] = value;
  }

  return result;
};

const getHeaderValue = (headers: Record<string, string>, name: string): string | undefined => {
  const target = name.toLowerCase();

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return value;
    }
  }

  return undefined;
};

const coerceFormValue = (value: string): string | number => {
  const trimmed = value.trim();

  if (!trimmed) {
    return value;
  }

  const numeric = Number(trimmed);
  return Number.isFinite(numeric) ? numeric : value;
};

const buildAutoMetadata = (
  headers: Record<string, string>,
  body: unknown,
  method: string,
): Record<string, unknown> => {
  const meta: Record<string, unknown> = { http_method: method };
  const contentType = getHeaderValue(headers, "content-type");

  if (typeof body === "string" && contentType?.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(body);
    const parsed: Record<string, string | number> = {};

    for (const [key, value] of params.entries()) {
      parsed[key] = coerceFormValue(value);
    }

    if (Object.keys(parsed).length > 0) {
      meta.form_payload = parsed;
    }
  }

  return meta;
};

const isRequestObject = (input: RequestInfo | URL): input is Request =>
  typeof Request !== "undefined" && input instanceof Request;

const normalizeUrl = (input: RequestInfo | URL): string => {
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

const cloneRequestBody = async (
  request: Request,
  init?: GatepointFetchInit,
): Promise<BodyInit | undefined> => {
  if (init?.body !== undefined) {
    return init.body as BodyInit;
  }

  if (!request.bodyUsed) {
    try {
      const clone = request.clone();
      const arrayBuffer = await clone.arrayBuffer();
      if (arrayBuffer.byteLength === 0) {
        return undefined;
      }
      return Buffer.from(arrayBuffer);
    } catch {
      return undefined;
    }
  }

  return undefined;
};

const serializePayload = async (body: BodyInit | undefined): Promise<unknown> => {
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

const buildGatewayRequest = async (
  input: RequestInfo | URL,
  init?: GatepointFetchInit,
): Promise<GatewayHttpRequest & { meta?: Record<string, unknown> }> => {
  const url = normalizeUrl(input);
  let method = init?.method ?? "GET";
  let headers: Record<string, string> = {};
  let body: unknown | undefined;

  if (isRequestObject(input)) {
    method = input.method || method;
    headers = mergeHeaders(headers, headersToRecord(input.headers));
    body = await serializePayload(await cloneRequestBody(input, init));
  }

  const initHeaders = headersToRecord(init?.headers);
  headers = mergeHeaders(headers, initHeaders);

  if (init?.body !== undefined) {
    body = await serializePayload(init.body as BodyInit);
  }

  const normalizedMethod = (method || "GET").toUpperCase();
  const metadata = readFetchMetadata(init)?.meta;
  const timeoutMs = readFetchMetadata(init)?.timeoutMs;
  const autoMeta = buildAutoMetadata(headers, body, normalizedMethod);
  const combinedMeta = metadata ? { ...autoMeta, ...metadata } : autoMeta;

  return {
    url,
    method: normalizedMethod as GatewayHttpRequest["method"],
    headers,
    payload: body,
    ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
    ...(Object.keys(combinedMeta).length > 0 ? { meta: combinedMeta } : {}),
  };
};

const attachGatepointMetadata = (
  response: Response,
  decision?: ToolCallDecisionHttp,
  call?: ToolCallResult<HttpToolCallData>,
): GatepointFetchResponse => {
  const gatepointResponse = response as GatepointFetchResponse;

  const value: GatepointFetchDecision = {
    ...(decision ? { decision } : {}),
    ...(call ? { call } : {}),
  };

  // `conduit` is the deprecated name of the same metadata, kept for existing callers.
  for (const key of ["gatepoint", "conduit"] as const) {
    Object.defineProperty(gatepointResponse, key, {
      value,
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }

  return gatepointResponse;
};

const buildResponse = (call: ToolCallResult<HttpToolCallData>): GatepointFetchResponse => {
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

const getState = (): DecoratorState | undefined =>
  (globalThis as unknown as Record<string | symbol, unknown>)[globalStateSymbol] as
    | DecoratorState
    | undefined;

const setState = (state: DecoratorState | undefined): void => {
  (globalThis as unknown as Record<string | symbol, unknown>)[globalStateSymbol] = state;
};

const resolveAgent = async (
  state: DecoratorState,
  options: DecorateFetchOptions,
): Promise<GatepointAgent> => {
  if (options.agent) {
    return options.agent;
  }

  return state.agentPromise;
};

export const decorateGlobalFetch = (options: DecorateFetchOptions): void => {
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
      throw new Error(
        "decorateGlobalFetch requires agentOptions or a preconstructed agent when invoked directly.",
      );
    }

    return new GatepointAgent({
      ...options.agentOptions,
    });
  })();

  let decoratorState: DecoratorState;

  const decorated: typeof fetch = async (input: RequestInfo | URL, init?: GatepointFetchInit) => {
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
    const preflight = await client.preflightHttp<HttpToolCallData>(
      {
        url: request.url,
        method: request.method as GatewayHttpRequest["method"],
        headers: request.headers,
        payload: request.payload,
        timeoutMs: request.timeoutMs,
      },
      {
        toolId,
        intent,
        meta,
      },
    );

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
      throw new GatepointFetchError(
        "Gateway requires approval before executing HTTP request.",
        undefined,
        decision,
      );
    }

    if (!decision.execution || decision.execution.kind !== "http") {
      throw new GatepointFetchError(
        "Gateway did not provide HTTP execution instructions for approved request.",
        undefined,
        decision,
      );
    }

    const startedAt = Date.now();
    let upstreamResponse: Response;

    try {
      upstreamResponse = await decoratorState.originalFetch(input, init);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      let errorCode = "upstream_error";
      let errorMessage = error instanceof Error ? error.message : String(error);

      if (error instanceof Error && error.name === "AbortError") {
        errorCode = "upstream_timeout";
        const timeoutValue =
          typeof request.timeoutMs === "number"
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

    const completionPayload: ToolCallCompletionPayload = {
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
  } catch {
    overrideApplied = false;
  }

  if (!overrideApplied) {
    try {
      (globalThis as Record<string, unknown>).fetch = decorated;
      overrideApplied = globalThis.fetch === decorated;
    } catch {
      overrideApplied = false;
    }
  }

  if (!overrideApplied) {
    throw new Error("Gatepoint fetch decorator could not override the global fetch implementation.");
  }

  setState(decoratorState);
};

export const getOriginalFetch = (): typeof fetch | undefined => getState()?.originalFetch;

export const resetGatepointFetch = (): void => {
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
  } else {
    (globalThis as Record<string, unknown>).fetch = state.originalFetch;
  }

  setState(undefined);
};

export const isFetchDecorated = (): boolean => {
  const state = getState();

  return Boolean(state && globalThis.fetch === state.decoratedFetch);
};

// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointFetchError */
export const ConduitFetchError = GatepointFetchError;
/** @deprecated use GatepointFetchError */
export type ConduitFetchError = GatepointFetchError;
/** @deprecated use GatepointFetchInit */
export type ConduitFetchInit = GatepointFetchInit;
/** @deprecated use GatepointFetchMetadata */
export type ConduitFetchMetadata = GatepointFetchMetadata;
/** @deprecated use GatepointFetchDecision */
export type ConduitFetchDecision = GatepointFetchDecision;
/** @deprecated use GatepointFetchResponse */
export type ConduitFetchResponse = GatepointFetchResponse;
/** @deprecated use resetGatepointFetch */
export const resetConduitFetch = resetGatepointFetch;
