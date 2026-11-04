import { GatepointAgent, type GatepointAgentOptions } from "../agent.js";
import { type HttpToolCallData, type ToolCallDecisionHttp, type ToolCallResult } from "../client.js";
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
export interface GatepointFetchDecision {
    readonly decision?: ToolCallDecisionHttp;
    readonly call?: ToolCallResult<HttpToolCallData>;
}
export type GatepointFetchResponse = Response & {
    readonly gatepoint: GatepointFetchDecision;
    /** @deprecated use `gatepoint`. */
    readonly conduit: GatepointFetchDecision;
};
export declare class GatepointFetchError extends Error {
    readonly call?: ToolCallResult<HttpToolCallData> | undefined;
    readonly decision?: ToolCallDecisionHttp | undefined;
    constructor(message: string, call?: ToolCallResult<HttpToolCallData> | undefined, decision?: ToolCallDecisionHttp | undefined);
}
export interface DecorateFetchOptions {
    readonly agent?: GatepointAgent;
    readonly agentOptions?: GatepointAgentOptions;
    readonly defaultIntent?: string;
    readonly defaultMeta?: Record<string, unknown>;
}
export declare const decorateGlobalFetch: (options: DecorateFetchOptions) => void;
export declare const getOriginalFetch: () => typeof fetch | undefined;
export declare const resetGatepointFetch: () => void;
export declare const isFetchDecorated: () => boolean;
/** @deprecated use GatepointFetchError */
export declare const ConduitFetchError: typeof GatepointFetchError;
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
export declare const resetConduitFetch: () => void;
//# sourceMappingURL=decorator.d.ts.map