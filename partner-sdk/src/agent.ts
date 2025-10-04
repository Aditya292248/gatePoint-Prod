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

export class ConduitAgent {
  private readonly client: ConduitClient;

  private readonly autoRegister: boolean;

  private readonly autoIssueCertificate: boolean;

  private registered = false;

  constructor(options: ConduitAgentOptions) {
    this.client = new ConduitClient(options);
    this.autoRegister = options.autoRegister ?? true;
    this.autoIssueCertificate = options.autoIssueCertificate ?? true;
  }

  private async registerAgent(): Promise<void> {
    if (!this.autoRegister || this.registered) {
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

  private async ensureReady(): Promise<void> {
    await this.registerAgent();
  }

  /**
   * Ensures the agent is registered and has an active certificate. Useful when
   * performing any setup before the agent starts receiving requests.
   */
  async ready(): Promise<void> {
    await this.ensureReady();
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

  async invokeHttp<TData extends HttpToolCallData = HttpToolCallData>(
    request: GatewayHttpRequest,
    options: InvokeOptions & { readonly toolId?: string } = {},
  ): Promise<ToolCallResult<TData>> {
    await this.ensureReady();

    const response = await this.client.callHttp<TData>(request, {
      toolId: options.toolId,
      intent: options.intent,
      meta: options.meta,
    });

    return response.result;
  }
}

export const createConduitAgent = (options: ConduitAgentOptions): ConduitAgent =>
  new ConduitAgent(options);
