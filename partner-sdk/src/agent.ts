import {
  ConduitClient,
  ConduitHttpError,
  type ConduitClientOptions,
  type GatewayHttpRequest,
  type HttpToolCallData,
  type ToolCallResult,
} from "./client.js";
import { derivePublicKeyB64Url } from "./crypto.js";

export interface ConduitAgentOptions extends ConduitClientOptions {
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

export class ConduitAgent {
  private readonly client: ConduitClient;

  private readonly autoRegister: boolean;

  private readonly autoIssueCertificate: boolean;

  private registered = false;

  private registrationPromise?: Promise<void>;

  constructor(options: ConduitAgentOptions) {
    this.client = new ConduitClient(options);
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
      if (error instanceof ConduitHttpError && error.status === 409) {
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
          "Agent must be registered before it can interact with Conduit. Call agent.register() first.",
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
   * Registers the agent with Conduit if it has not been registered yet. This is
   * required before invoking any tools when {@link ConduitAgentOptions.autoRegister}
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
  getClient(): ConduitClient {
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

  /**
   * Execute an HTTP tool call explicitly through the Conduit gateway.
   *
   * Prefer this helper when you either cannot (or do not want to) decorate the
   * global {@link fetch} implementation – for example, when an agent relies on
   * a different HTTP client, when you need to opt-in on a per-call basis, or
   * when you want direct access to the `ToolCallResult` before converting it
   * into a `Response` instance. The decorator internally calls this method, so
   * capabilities are identical.
   */
  async invokeHttp<TData extends HttpToolCallData = HttpToolCallData>(
    request: GatewayHttpRequest,
    options: HttpCallOptions = {},
  ): Promise<ToolCallResult<TData>> {
    return this.http<TData>(request, options);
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

    const response = await this.client.callHttp<TData>(request, {
      toolId: callOptions?.toolId,
      intent: callOptions?.intent,
      meta: callOptions?.meta,
    });

    return response.result;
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

export const createConduitAgent = (options: ConduitAgentOptions): ConduitAgent =>
  new ConduitAgent(options);
