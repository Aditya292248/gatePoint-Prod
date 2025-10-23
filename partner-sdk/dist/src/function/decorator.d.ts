import { ConduitAgent, type ConduitAgentOptions } from "../agent.js";
import { type FunctionToolCallData, type ToolCallDecisionFunction, type ToolCallResult } from "../client.js";
export declare class ConduitFunctionError extends Error {
    readonly decision?: ToolCallDecisionFunction | undefined;
    readonly call?: ToolCallResult<FunctionToolCallData> | undefined;
    constructor(message: string, decision?: ToolCallDecisionFunction | undefined, call?: ToolCallResult<FunctionToolCallData> | undefined);
}
export interface FunctionInvocationOptions {
    readonly agent?: ConduitAgent;
    readonly agentOptions?: ConduitAgentOptions;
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
export {};
//# sourceMappingURL=decorator.d.ts.map