import { ConduitClient, type ConduitClientOptions, type GatewayHttpRequest, type HttpToolCallData, type ToolCallResult } from "./client.js";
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
export type HttpCallOptions = InvokeOptions & {
    readonly toolId?: string;
};
export type HttpRequestConfig = Omit<GatewayHttpRequest, "url">;
export type HttpRequestOptions = HttpRequestConfig & HttpCallOptions;
export type HttpAliasOptions = Omit<HttpRequestOptions, "method" | "payload">;
export declare class ConduitAgent {
    private readonly client;
    private readonly autoRegister;
    private readonly autoIssueCertificate;
    private registered;
    private registrationPromise?;
    constructor(options: ConduitAgentOptions);
    private performRegistration;
    private ensureRegistered;
    private ensureReady;
    /**
     * Ensures the agent is registered and has an active certificate. Useful when
     * performing any setup before the agent starts receiving requests.
     */
    ready(): Promise<void>;
    /**
     * Registers the agent with Conduit if it has not been registered yet. This is
     * required before invoking any tools when {@link ConduitAgentOptions.autoRegister}
     * is set to `false`.
     */
    register(): Promise<void>;
    /**
     * Direct access to the underlying low-level client for advanced workflows.
     */
    getClient(): ConduitClient;
    invokeTool<T = unknown>(toolId: string, args?: unknown, options?: InvokeOptions): Promise<ToolCallResult<T>>;
    http<TData extends HttpToolCallData = HttpToolCallData>(request: GatewayHttpRequest, options?: HttpCallOptions): Promise<ToolCallResult<TData>>;
    http<TData extends HttpToolCallData = HttpToolCallData>(url: string, options?: HttpRequestOptions): Promise<ToolCallResult<TData>>;
    httpJson<TBody = unknown, TData extends HttpToolCallData = HttpToolCallData>(requestOrUrl: GatewayHttpRequest | string, options?: HttpCallOptions | HttpRequestOptions): Promise<{
        call: ToolCallResult<TData>;
        data: TBody;
    }>;
    get<TData extends HttpToolCallData = HttpToolCallData>(url: string, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    delete<TData extends HttpToolCallData = HttpToolCallData>(url: string, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    head<TData extends HttpToolCallData = HttpToolCallData>(url: string, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    options<TData extends HttpToolCallData = HttpToolCallData>(url: string, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    post<TData extends HttpToolCallData = HttpToolCallData>(url: string, data?: unknown, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    put<TData extends HttpToolCallData = HttpToolCallData>(url: string, data?: unknown, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
    patch<TData extends HttpToolCallData = HttpToolCallData>(url: string, data?: unknown, options?: HttpAliasOptions): Promise<ToolCallResult<TData>>;
}
export declare const createConduitAgent: (options: ConduitAgentOptions) => ConduitAgent;
export {};
//# sourceMappingURL=agent.d.ts.map