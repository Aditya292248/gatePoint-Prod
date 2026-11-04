import { GatepointClient, type GatepointClientOptions, type GatewayHttpRequest, type HttpToolCallData, type ToolCallResult } from "./client.js";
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
export type HttpCallOptions = InvokeOptions & {
    readonly toolId?: string;
};
export type HttpRequestConfig = Omit<GatewayHttpRequest, "url">;
export type HttpRequestOptions = HttpRequestConfig & HttpCallOptions;
export type HttpAliasOptions = Omit<HttpRequestOptions, "method" | "payload">;
export declare class GatepointAgent {
    private readonly client;
    private readonly autoRegister;
    private readonly autoIssueCertificate;
    private registered;
    private registrationPromise?;
    constructor(options: GatepointAgentOptions);
    private performRegistration;
    private ensureRegistered;
    private ensureReady;
    /**
     * Ensures the agent is registered and has an active certificate. Useful when
     * performing any setup before the agent starts receiving requests.
     */
    ready(): Promise<void>;
    /**
     * Registers the agent with Gatepoint if it has not been registered yet. This is
     * required before invoking any tools when {@link GatepointAgentOptions.autoRegister}
     * is set to `false`.
     */
    register(): Promise<void>;
    /**
     * Direct access to the underlying low-level client for advanced workflows.
     */
    getClient(): GatepointClient;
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
export declare const createGatepointAgent: (options: GatepointAgentOptions) => GatepointAgent;
/** @deprecated use GatepointAgent */
export declare const ConduitAgent: typeof GatepointAgent;
/** @deprecated use GatepointAgent */
export type ConduitAgent = GatepointAgent;
/** @deprecated use GatepointAgentOptions */
export type ConduitAgentOptions = GatepointAgentOptions;
/** @deprecated use createGatepointAgent */
export declare const createConduitAgent: (options: GatepointAgentOptions) => GatepointAgent;
export {};
//# sourceMappingURL=agent.d.ts.map