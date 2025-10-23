import { ConduitAgent, type ConduitAgentOptions } from "../agent.js";
import { type HttpToolCallData, type ToolCallResult } from "../client.js";
export interface ConduitFetchMetadata {
    readonly bypass?: boolean;
    readonly toolId?: string;
    readonly intent?: string;
    readonly meta?: Record<string, unknown>;
    readonly timeoutMs?: number;
}
export type ConduitFetchInit = RequestInit & {
    conduit?: ConduitFetchMetadata;
};
export interface ConduitFetchDecision {
    readonly call: ToolCallResult<HttpToolCallData>;
}
export type ConduitFetchResponse = Response & {
    readonly conduit: ConduitFetchDecision;
};
export declare class ConduitFetchError extends Error {
    readonly call?: ToolCallResult<HttpToolCallData> | undefined;
    constructor(message: string, call?: ToolCallResult<HttpToolCallData> | undefined);
}
export interface DecorateFetchOptions {
    readonly agent?: ConduitAgent;
    readonly agentOptions?: ConduitAgentOptions;
    readonly defaultIntent?: string;
    readonly defaultMeta?: Record<string, unknown>;
    readonly shouldBypass?: (input: RequestInfo | URL, init?: ConduitFetchInit) => boolean;
}
export declare const decorateGlobalFetch: (options: DecorateFetchOptions) => void;
export declare const getOriginalFetch: () => typeof fetch | undefined;
export declare const resetConduitFetch: () => void;
export declare const isFetchDecorated: () => boolean;
//# sourceMappingURL=decorator.d.ts.map