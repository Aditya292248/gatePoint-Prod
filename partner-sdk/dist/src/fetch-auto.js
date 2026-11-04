import { decorateGlobalFetch } from "./fetch/decorator.js";
import { buildAgentOptionsFromEnv } from "./env.js";
const ensureFetchAvailable = () => {
    if (typeof fetch !== "function") {
        throw new Error("Global fetch is not available. Ensure you are running on Node 18+ or provide a polyfill.");
    }
};
ensureFetchAvailable();
decorateGlobalFetch({
    agentOptions: buildAgentOptionsFromEnv(),
    defaultMeta: { source: "gatepoint_fetch_decorator" },
});
