import { GatepointAgent, type GatepointAgentOptions } from "../agent.js";
import {
  GatepointHttpError,
  type FunctionToolCallData,
  type ToolCallCompletionPayload,
  type ToolCallDecisionFunction,
  type ToolCallResponse,
  type ToolCallResult,
} from "../client.js";
import { readGatepointEnv } from "../legacy-env.js";
import { buildAgentOptionsFromEnv, isFunctionProxyEnabled } from "../env.js";

const DEFAULT_INTENT = "function_call";

type AnyFunction = (...args: readonly unknown[]) => unknown;

interface AgentSupplier {
  getAgent(): Promise<GatepointAgent>;
}

// Registry key shared with the fetch decorator. Kept as "conduit.*" so SDK copies from
// before the rename, loaded in the same process, still find each other's state.
const fetchDecoratorSymbol = Symbol.for("conduit.fetch.decorator");

const getAgentFromFetchDecorator = (): Promise<GatepointAgent> | undefined => {
  const state = (globalThis as Record<string | symbol, unknown>)[fetchDecoratorSymbol];

  if (state && typeof state === "object" && state !== null) {
    const candidate = state as { agentPromise?: Promise<GatepointAgent> };

    if (candidate.agentPromise && typeof candidate.agentPromise.then === "function") {
      return candidate.agentPromise;
    }
  }

  return undefined;
};

const createAgentSupplier = (options: {
  agent?: GatepointAgent;
  agentOptions?: GatepointAgentOptions;
}): AgentSupplier => {
  if (options.agent) {
    const agent = options.agent;
    return { getAgent: async () => agent };
  }

  let agentPromise: Promise<GatepointAgent> | undefined;

  const fetchAgentPromise = getAgentFromFetchDecorator();

  const resolveAgent = async (): Promise<GatepointAgent> => {
    if (fetchAgentPromise) {
      return fetchAgentPromise;
    }

    if (!agentPromise) {
      const agentOptions = options.agentOptions ?? buildAgentOptionsFromEnv();
      const agent = new GatepointAgent(agentOptions);
      agentPromise = agent.ready().then(() => agent);
    }

    return agentPromise;
  };

  return { getAgent: resolveAgent };
};

const functionCache = new WeakMap<AnyFunction, AnyFunction>();

type FunctionProxySupportState = "unknown" | "supported" | "unsupported";

let functionProxySupportState: FunctionProxySupportState = "unknown";
let hasLoggedUnsupportedWarning = false;
let hasLoggedAgentWarning = false;
let hasLoggedConfigDisabled = false;

const shouldLogProxyErrorDetails = (): boolean => {
  const globalProcess = (globalThis as { process?: { env?: Record<string, string | undefined> } })?.process;
  const env = globalProcess?.env;

  if (!env) {
    return false;
  }

  const flag = readGatepointEnv("DEBUG", env) ?? readGatepointEnv("LOG_LEVEL", env) ?? env.DEBUG;

  if (flag && flag !== "0" && flag.toLowerCase() !== "false") {
    return true;
  }

  for (const [key, value] of Object.entries(env)) {
    if (!value) {
      continue;
    }

    if (key.endsWith("_DEBUG") && value !== "0" && value.toLowerCase() !== "false") {
      return true;
    }
  }

  return false;
};

const sanitizeSegment = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const deriveToolIdFromName = (name: string, prefix?: string): string => {
  const segments = name
    .split(/[\.\s/]+/g)
    .map((segment) => sanitizeSegment(segment))
    .filter(Boolean);

  const suffix = segments.join("_");

  if (!suffix) {
    throw new Error(
      `Unable to derive Gatepoint tool identifier from function name "${name}". Specify a toolId explicitly.`,
    );
  }

  const normalizedPrefix = prefix ? sanitizeSegment(prefix) : "fn";
  return `${normalizedPrefix}_${suffix}`;
};

const buildMeta = (
  base: Record<string, unknown> | undefined,
  details: { name: string; property: PropertyKey; args: readonly unknown[] },
): Record<string, unknown> => {
  const payload: Record<string, unknown> = {
    function_name: details.name,
    property: typeof details.property === "symbol" ? details.property.toString() : String(details.property),
    argument_count: details.args.length,
  };

  if (base) {
    for (const [key, value] of Object.entries(base)) {
      payload[key] = value;
    }
  }

  return payload;
};

const extractFunctionResult = (call: ToolCallResult<FunctionToolCallData>): unknown => {
  const response = call.data?.response;

  if (!response) {
    return undefined;
  }

  if (Object.prototype.hasOwnProperty.call(response, "result")) {
    return response.result;
  }

  return undefined;
};

const isUnsupportedGatewayError = (error: unknown): error is GatepointHttpError => {
  if (!(error instanceof GatepointHttpError)) {
    return false;
  }

  if (error.status !== 400) {
    return false;
  }

  const details = (error.body as { error?: { details?: unknown } })?.error?.details;

  if (!details || typeof details !== "object") {
    return false;
  }

  const record = details as {
    formErrors?: unknown;
    fieldErrors?: Record<string, unknown> | undefined;
  };

  const hasUnknownFields = Array.isArray(record.formErrors)
    ? record.formErrors.includes("Unknown fields are not allowed")
    : false;

  const urlErrors = record.fieldErrors?.url;
  const hasUrlError = Array.isArray(urlErrors)
    ? urlErrors.some((message) => typeof message === "string")
    : false;

  return hasUnknownFields || hasUrlError;
};

const disableFunctionProxy = (message: string, error?: unknown): void => {
  if (functionProxySupportState === "unsupported") {
    return;
  }

  functionProxySupportState = "unsupported";

  if (!hasLoggedUnsupportedWarning) {
    hasLoggedUnsupportedWarning = true;
    const prefix = "[Gatepoint] Function proxy disabled";
    const suffix = ". Falling back to local execution.";
    console.warn(`${prefix}: ${message}${suffix}`);

    if (error && shouldLogProxyErrorDetails()) {
      console.warn(error);
    }
  }
};

const logAgentInitializationError = (error: unknown): void => {
  if (hasLoggedAgentWarning) {
    return;
  }

  hasLoggedAgentWarning = true;
  console.warn("[Gatepoint] Failed to initialize agent for function proxy.");
  console.warn(error);
};

const logConfigDisabled = (): void => {
  if (hasLoggedConfigDisabled) {
    return;
  }

  hasLoggedConfigDisabled = true;

  if (shouldLogProxyErrorDetails()) {
    console.warn(
      "[Gatepoint] Function proxy disabled by configuration. Set GATEPOINT_FUNCTION_PROXY=1 to enable.",
    );
  }
};

export class GatepointFunctionError extends Error {
  constructor(
    message: string,
    public readonly decision?: ToolCallDecisionFunction,
    public readonly call?: ToolCallResult<FunctionToolCallData>,
  ) {
    super(message);
    this.name = "GatepointFunctionError";
  }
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

const shouldIncludeProperty = (
  property: PropertyKey,
  include?: readonly string[],
  exclude?: readonly string[],
): boolean => {
  const name = typeof property === "symbol" ? property.toString() : property;

  if (Array.isArray(include) && include.length > 0) {
    if (!include.includes(String(name))) {
      return false;
    }
  }

  if (Array.isArray(exclude) && exclude.includes(String(name))) {
    return false;
  }

  return true;
};

const wrapFunction = (
  original: AnyFunction,
  supplier: AgentSupplier,
  property: PropertyKey,
  options: FunctionInvocationOptions,
): AnyFunction => {
  if (functionCache.has(original)) {
    return functionCache.get(original)!;
  }

  const wrapped = async function (this: unknown, ...args: unknown[]): Promise<unknown> {
    if (functionProxySupportState === "unsupported") {
      return Promise.resolve(original.apply(this, args));
    }

    let agent: GatepointAgent;

    try {
      agent = await supplier.getAgent();
    } catch (error) {
      logAgentInitializationError(error);
      disableFunctionProxy("Unable to create Gatepoint agent for function proxy.", error);
      return Promise.resolve(original.apply(this, args));
    }

    const name = options.namespace
      ? `${options.namespace}.${String(property)}`
      : typeof property === "symbol"
        ? property.toString()
        : String(property);

    const toolId = options.toolId ?? deriveToolIdFromName(name, options.toolIdPrefix);
    const intent = options.intent ?? DEFAULT_INTENT;
    const meta = buildMeta(options.meta, { name, property, args });

    const client = agent.getClient();

    let preflight:
      | { type: "result"; response: ToolCallResponse<FunctionToolCallData> }
      | {
          type: "decision";
          decision: ToolCallDecisionFunction;
          complete: (result: ToolCallCompletionPayload) => Promise<ToolCallResponse<FunctionToolCallData>>;
        };

    try {
      preflight = await client.preflightFunction(
        { name, args: [...args] },
        { toolId, intent, meta },
      );
      functionProxySupportState = "supported";
    } catch (error) {
      if (isUnsupportedGatewayError(error)) {
        disableFunctionProxy("Gateway rejected function intent payload.", error);
        return Promise.resolve(original.apply(this, args));
      }

      throw error;
    }

    if (preflight.type === "result") {
      return extractFunctionResult(preflight.response.result);
    }

    const { decision, complete } = preflight;

    if (decision.status === "denied") {
      const suffix = decision.reason ? `: ${decision.reason}` : ".";
      throw new GatepointFunctionError(`Gateway denied function invocation${suffix}`, decision);
    }

    if (decision.status === "requires_approval") {
      throw new GatepointFunctionError(
        "Gateway requires approval before executing function invocation.",
        decision,
      );
    }

    if (!decision.execution || decision.execution.kind !== "function") {
      throw new GatepointFunctionError(
        "Gateway did not return function execution instructions for approved invocation.",
        decision,
      );
    }

    const startedAt = Date.now();

    const finalize = async (payload: ToolCallCompletionPayload): Promise<void> => {
      await complete(payload);
    };

    try {
      const result = await Promise.resolve(original.apply(this, args));

      await finalize({
        status: "succeeded",
        function_result: {
          name,
          args: [...args],
          result,
          duration_ms: Date.now() - startedAt,
        },
      });

      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);

      await finalize({
        status: "failed",
        error_code: "function_error",
        error_message: message,
        function_result: {
          name,
          args: [...args],
          duration_ms: Date.now() - startedAt,
          error: {
            message,
            name: error instanceof Error ? error.name : "Error",
            stack: error instanceof Error ? error.stack ?? null : null,
          },
        },
      });

      throw error;
    }
  };

  functionCache.set(original, wrapped);

  return wrapped;
};

const isCallable = (value: unknown): value is AnyFunction => typeof value === "function";

export const createFunctionProxy = <T extends Record<string, unknown>>(
  target: T,
  options: FunctionInvocationOptions = {},
): T => {
  if (!isFunctionProxyEnabled()) {
    logConfigDisabled();
    return target;
  }

  const supplier = createAgentSupplier({ agent: options.agent, agentOptions: options.agentOptions });
  const cache = new Map<PropertyKey, unknown>();

  return new Proxy(target, {
    get(originalTarget, property, receiver) {
      if (cache.has(property)) {
        return cache.get(property);
      }

      const value = Reflect.get(originalTarget, property, receiver);

      if (!isCallable(value)) {
        cache.set(property, value);
        return value;
      }

      if (!shouldIncludeProperty(property, options.include, options.exclude)) {
        cache.set(property, value);
        return value;
      }

      const wrapped = wrapFunction(value, supplier, property, options);

      const bound = function (this: unknown, ...args: unknown[]) {
        const thisArg = this === receiver ? originalTarget : this;
        return wrapped.apply(thisArg, args);
      };

      cache.set(property, bound);
      return bound;
    },
  });
};

type AbstractConstructor<T> = abstract new (...args: readonly unknown[]) => T;

const decoratedPrototypes = new WeakSet<object>();

export const registerFunctionProxy = <T extends object>(
  constructor: AbstractConstructor<T>,
  options: FunctionInvocationOptions = {},
): void => {
  if (!isFunctionProxyEnabled()) {
    logConfigDisabled();
    return;
  }

  const prototype = constructor?.prototype;

  if (!prototype || typeof prototype !== "object") {
    throw new Error("registerFunctionProxy expects a class constructor.");
  }

  if (decoratedPrototypes.has(prototype)) {
    return;
  }

  const supplier = createAgentSupplier({ agent: options.agent, agentOptions: options.agentOptions });

  const properties = Reflect.ownKeys(prototype);

  for (const property of properties) {
    if (property === "constructor") {
      continue;
    }

    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);

    if (!descriptor || typeof descriptor.value !== "function") {
      continue;
    }

    if (!shouldIncludeProperty(property, options.include, options.exclude)) {
      continue;
    }

    const wrapped = wrapFunction(descriptor.value, supplier, property, options);

    Object.defineProperty(prototype, property, {
      ...descriptor,
      value: function (this: unknown, ...args: unknown[]) {
        return wrapped.apply(this, args);
      },
    });
  }

  decoratedPrototypes.add(prototype);
};

// Deprecated names from before the Conduit -> Gatepoint rename. Kept so existing code keeps working.
/** @deprecated use GatepointFunctionError */
export const ConduitFunctionError = GatepointFunctionError;
/** @deprecated use GatepointFunctionError */
export type ConduitFunctionError = GatepointFunctionError;
