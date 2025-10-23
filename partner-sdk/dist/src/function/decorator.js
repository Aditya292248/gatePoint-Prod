import { ConduitAgent } from "../agent.js";
import { buildAgentOptionsFromEnv } from "../env.js";
const DEFAULT_INTENT = "function_call";
const fetchDecoratorSymbol = Symbol.for("conduit.fetch.decorator");
const getAgentFromFetchDecorator = () => {
    const state = globalThis[fetchDecoratorSymbol];
    if (state && typeof state === "object" && state !== null) {
        const candidate = state;
        if (candidate.agentPromise && typeof candidate.agentPromise.then === "function") {
            return candidate.agentPromise;
        }
    }
    return undefined;
};
const createAgentSupplier = (options) => {
    if (options.agent) {
        const agent = options.agent;
        return { getAgent: async () => agent };
    }
    let agentPromise;
    const fetchAgentPromise = getAgentFromFetchDecorator();
    const resolveAgent = async () => {
        if (fetchAgentPromise) {
            return fetchAgentPromise;
        }
        if (!agentPromise) {
            const agentOptions = options.agentOptions ?? buildAgentOptionsFromEnv();
            const agent = new ConduitAgent(agentOptions);
            agentPromise = agent.ready().then(() => agent);
        }
        return agentPromise;
    };
    return { getAgent: resolveAgent };
};
const functionCache = new WeakMap();
const sanitizeSegment = (value) => value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
const deriveToolIdFromName = (name, prefix) => {
    const segments = name
        .split(/[\.\s/]+/g)
        .map((segment) => sanitizeSegment(segment))
        .filter(Boolean);
    const suffix = segments.join("_");
    if (!suffix) {
        throw new Error(`Unable to derive Conduit tool identifier from function name "${name}". Specify a toolId explicitly.`);
    }
    const normalizedPrefix = prefix ? sanitizeSegment(prefix) : "fn";
    return `${normalizedPrefix}_${suffix}`;
};
const buildMeta = (base, details) => {
    const payload = {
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
const extractFunctionResult = (call) => {
    const response = call.data?.response;
    if (!response) {
        return undefined;
    }
    if (Object.prototype.hasOwnProperty.call(response, "result")) {
        return response.result;
    }
    return undefined;
};
export class ConduitFunctionError extends Error {
    constructor(message, decision, call) {
        super(message);
        this.decision = decision;
        this.call = call;
        this.name = "ConduitFunctionError";
    }
}
const shouldIncludeProperty = (property, include, exclude) => {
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
const wrapFunction = (original, supplier, property, options) => {
    if (functionCache.has(original)) {
        return functionCache.get(original);
    }
    const wrapped = async function (...args) {
        const agent = await supplier.getAgent();
        const name = options.namespace
            ? `${options.namespace}.${String(property)}`
            : typeof property === "symbol"
                ? property.toString()
                : String(property);
        const toolId = options.toolId ?? deriveToolIdFromName(name, options.toolIdPrefix);
        const intent = options.intent ?? DEFAULT_INTENT;
        const meta = buildMeta(options.meta, { name, property, args });
        const client = agent.getClient();
        const preflight = await client.preflightFunction({ name, args: [...args] }, { toolId, intent, meta });
        if (preflight.type === "result") {
            return extractFunctionResult(preflight.response.result);
        }
        const { decision, complete } = preflight;
        if (decision.status === "denied") {
            const suffix = decision.reason ? `: ${decision.reason}` : ".";
            throw new ConduitFunctionError(`Gateway denied function invocation${suffix}`, decision);
        }
        if (decision.status === "requires_approval") {
            throw new ConduitFunctionError("Gateway requires approval before executing function invocation.", decision);
        }
        if (!decision.execution || decision.execution.kind !== "function") {
            throw new ConduitFunctionError("Gateway did not return function execution instructions for approved invocation.", decision);
        }
        const startedAt = Date.now();
        const finalize = async (payload) => {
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
        }
        catch (error) {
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
const isCallable = (value) => typeof value === "function";
export const createFunctionProxy = (target, options = {}) => {
    const supplier = createAgentSupplier({ agent: options.agent, agentOptions: options.agentOptions });
    const cache = new Map();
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
            const bound = function (...args) {
                const thisArg = this === receiver ? originalTarget : this;
                return wrapped.apply(thisArg, args);
            };
            cache.set(property, bound);
            return bound;
        },
    });
};
