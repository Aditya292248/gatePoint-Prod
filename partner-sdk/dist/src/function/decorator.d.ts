import { GatepointAgent, type GatepointAgentOptions } from "../agent.js";
import { type FunctionToolCallData, type ToolCallDecisionFunction, type ToolCallResult } from "../client.js";
export declare class GatepointFunctionError extends Error {
    readonly decision?: ToolCallDecisionFunction | undefined;
    readonly call?: ToolCallResult<FunctionToolCallData> | undefined;
    constructor(message: string, decision?: ToolCallDecisionFunction | undefined, call?: ToolCallResult<FunctionToolCallData> | undefined);
}
export interface FunctionInvocationOptions {
    readonly agent?: GatepointAgent;
    readonly agentOptions?: GatepointAgentOptions;
    readonly toolId?: string;
    readonly toolIdPrefix?: string;
    readonly intent?: string;
    readonly meta?: Record<string, unknown>;
    readonly namespace?: string;
    readonly include?: readonly string[];
    readonly exclude?: readonly string[];
}
export declare const createFunctionProxy: <T extends Record<string, unknown>>(target: T, options?: FunctionInvocationOptions) => T;
type AbstractConstructor<T> = abstract new (...args: readonly unknown[]) => T;
export declare const registerFunctionProxy: <T extends object>(constructor: AbstractConstructor<T>, options?: FunctionInvocationOptions) => void;
/** @deprecated use GatepointFunctionError */
export declare const ConduitFunctionError: typeof GatepointFunctionError;
/** @deprecated use GatepointFunctionError */
export type ConduitFunctionError = GatepointFunctionError;
export {};
//# sourceMappingURL=decorator.d.ts.map