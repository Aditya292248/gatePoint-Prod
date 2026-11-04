import {
  GatepointClient,
  GatepointHttpError,
  DEFAULT_HTTP_TIMEOUT_MS,
  type GatepointClientOptions,
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallCompletionPayload,
  type ToolCallResult,
  prepareHttpRequestBody,
  readHttpResponse,
  serializeResponseHeaders,
} from "./client.js";
import { derivePublicKeyB64Url } from "./crypto.js";

export interface GatepointAgentOptions extends GatepointClientOptions {
  /**
   * Automatically register the agent with the gateway the first time it is used.
   * Defaults to `true`.
   */
  readonly autoRegister?: boolean;

  /**
   * Automatically issue a short-lived certificate for tool calls after registration.
   * Defaults to `true`.
   */
  readonly autoIssueCertificate?: boolean;
}

interface InvokeOptions {
  readonly intent?: string;
  readonly meta?: Record<string, unknown>;
}

export type HttpCallOptions = InvokeOptions & { readonly toolId?: string };

export type HttpRequestConfig = Omit<GatewayHttpRequest, "url">;

export type HttpRequestOptions = HttpRequestConfig & HttpCallOptions;

export type HttpAliasOptions = Omit<HttpRequestOptions, "method" | "payload">;

export class GatepointAgent {
  private readonly client: GatepointClient;

  private readonly autoRegister: boolean;

  private readonly autoIssueCertificate: boolean;

  private registered = false;

  private registrationPromise?: Promise<void>;

  constructor(options: GatepointAgentOptions) {
    this.client = new GatepointClient(options);
    this.autoRegister = options.autoRegister ?? true;
    this.autoIssueCertificate = options.autoIssueCertificate ?? true;
  }

  private async performRegistration(): Promise<void> {
    if (this.registered) {
      return;
    }

    try {
      await this.client.registerAgent();
    } catch (error) {
      if (error instanceof GatepointHttpError && error.status === 409) {
        // Already registered – continue with the existing agent record.
      } else {
        throw error;
      }
    }

    if (this.autoIssueCertificate) {
      const publicKey = await derivePublicKeyB64Url(this.client.options.agentPrivateKey);
      await this.client.issueCertificate(publicKey);
    }

    this.registered = true;
  }

  private async ensureRegistered(): Promise<void> {
    if (this.registered) {
      return;
    }

    if (!this.registrationPromise) {
      if (!this.autoRegister) {
        throw new Error(
          "Agent must be registered before it can interact with Gatepoint. Call agent.register() first.",
        );
      }

      this.registrationPromise = this.performRegistration();
    }

    await this.registrationPromise;
  }

  private async ensureReady(): Promise<void> {
    await this.ensureRegistered();
  }

  /**
   * Ensures the agent is registered and has an active certificate. Useful when
   * performing any setup before the agent starts receiving requests.
   */
  async ready(): Promise<void> {
    await this.ensureReady();
  }

  /**
   * Registers the agent with Gatepoint if it has not been registered yet. This is
   * required before invoking any tools when {@link GatepointAgentOptions.autoRegister}
   * is set to `false`.
   */
  async register(): Promise<void> {
    if (!this.registrationPromise || this.registered) {
      this.registrationPromise = this.performRegistration();
    }

    await this.registrationPromise;
  }

  /**
   * Direct access to the underlying low-level client for advanced workflows.
   */
  getClient(): GatepointClient {
    return this.client;
  }

  async invokeTool<T = unknown>(
    toolId: string,
    args?: unknown,
    options: InvokeOptions = {},
  ): Promise<ToolCallResult<T>> {
    await this.ensureReady();

    const response = await this.client.callTool<T>({
      tool_id: toolId,
      args,
      intent: options.intent,
      meta: options.meta,
    });

    return response.result;
  }

  async http<TData extends HttpToolCallData = HttpToolCallData>(
    request: GatewayHttpRequest,
    options?: HttpCallOptions,
  ): Promise<ToolCallResult<TData>>;
  async http<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    options?: HttpRequestOptions,
  ): Promise<ToolCallResult<TData>>;
  async http<TData extends HttpToolCallData = HttpToolCallData>(
    requestOrUrl: GatewayHttpRequest | string,
    options?: HttpCallOptions | HttpRequestOptions,
  ): Promise<ToolCallResult<TData>> {
    await this.ensureReady();

    let request: GatewayHttpRequest;
    let callOptions: HttpCallOptions | undefined;

    if (typeof requestOrUrl === "string") {
      const { toolId, intent, meta, ...requestConfig } = (options ?? {}) as HttpRequestOptions;
      request = { url: requestOrUrl, ...requestConfig };
      callOptions = { toolId, intent, meta };
    } else {
      request = requestOrUrl;
      callOptions = options as HttpCallOptions | undefined;
    }

    const preflight = await this.client.preflightHttp<TData>(request, {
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
    const timeoutMs =
      typeof executionRequest.timeout_ms === "number"
        ? executionRequest.timeout_ms
        : DEFAULT_HTTP_TIMEOUT_MS;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();

    const finalize = async (result: ToolCallCompletionPayload): Promise<ToolCallResult<TData>> => {
      const completion = await complete(result);
      return completion.result;
    };

    try {
      if (typeof fetch !== "function") {
        throw new Error(
          "Global fetch is not available. Provide a fetch implementation when using GatepointAgent.http().",
        );
      }

      const body = prepareHttpRequestBody(executionRequest.payload, headers, method);
      const response = await fetch(executionRequest.url, {
        method,
        headers,
        body: body as BodyInit | null | undefined,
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
    } catch (error) {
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
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async httpJson<
    TBody = unknown,
    TData extends HttpToolCallData = HttpToolCallData,
  >(
    requestOrUrl: GatewayHttpRequest | string,
    options?: HttpCallOptions | HttpRequestOptions,
  ): Promise<{ call: ToolCallResult<TData>; data: TBody }> {
    const call = typeof requestOrUrl === 'string'
      ? await this.http<TData>(requestOrUrl, options as HttpRequestOptions | undefined)
      : await this.http<TData>(requestOrUrl, options as HttpCallOptions | undefined);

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

    return { call, data: response.body as TBody };
  }

  async get<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    return this.http<TData>(url, options);
  }

  async delete<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "DELETE",
      toolId,
      intent,
      meta,
    });
  }

  async head<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "HEAD",
      toolId,
      intent,
      meta,
    });
  }

  async options<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "OPTIONS",
      toolId,
      intent,
      meta,
    });
  }

  async post<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    data?: unknown,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "POST",
      payload: data,
      toolId,
      intent,
      meta,
    });
  }

  async put<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    data?: unknown,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "PUT",
      payload: data,
      toolId,
      intent,
      meta,
    });
  }

  async patch<TData extends HttpToolCallData = HttpToolCallData>(
    url: string,
    data?: unknown,
    options?: HttpAliasOptions,
  ): Promise<ToolCallResult<TData>> {
    const { toolId, intent, meta, ...requestConfig } = options ?? {};
    return this.http<TData>(url, {
      ...requestConfig,
      method: "PATCH",
      payload: data,
      toolId,
      intent,
      meta,
    });
  }
}

export const createGatepointAgent = (options: GatepointAgentOptions): GatepointAgent =>
  new GatepointAgent(options);

// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointAgent */
export const ConduitAgent = GatepointAgent;
/** @deprecated use GatepointAgent */
export type ConduitAgent = GatepointAgent;
/** @deprecated use GatepointAgentOptions */
export type ConduitAgentOptions = GatepointAgentOptions;
/** @deprecated use createGatepointAgent */
export const createConduitAgent = createGatepointAgent;
