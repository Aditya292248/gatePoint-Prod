import "../load-env.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const readFirstEnv = (keys, options) => {
    for (const key of keys) {
        const value = process.env[key];
        if (value && value.trim()) {
            return value.trim();
        }
    }
    if (options?.required) {
        throw new Error(`Missing required environment variable: ${keys.join(" or ")}`);
    }
    return undefined;
};
const PRIVATE_KEY_ENV_KEYS = [
    "AGENT_PRIVATE_KEY_B64URL",
    "AGENT_PRIVATE_KEY",
    "CONDUIT_AGENT_PRIVATE_KEY_B64URL",
    "CONDUIT_AGENT_PRIVATE_KEY",
];
const PRIVATE_KEY_PATH_KEYS = [
    "AGENT_PRIVATE_KEY_PATH",
    "CONDUIT_AGENT_PRIVATE_KEY_PATH",
    "AGENT_PRIVATE_KEY_FILE",
    "CONDUIT_AGENT_PRIVATE_KEY_FILE",
];
const loadPrivateKeyFromFile = (filePath) => {
    const absolute = resolve(process.cwd(), filePath);
    return readFileSync(absolute, "utf8").trim();
};
const resolveAgentPrivateKey = () => {
    const inline = readFirstEnv(PRIVATE_KEY_ENV_KEYS);
    if (inline) {
        return inline;
    }
    const filePath = readFirstEnv(PRIVATE_KEY_PATH_KEYS);
    if (!filePath) {
        throw new Error("Missing agent private key. Provide AGENT_PRIVATE_KEY_B64URL or AGENT_PRIVATE_KEY_PATH in the environment.");
    }
    return loadPrivateKeyFromFile(filePath);
};
const BASE_URL_KEYS = ["BASE_URL", "CONDUIT_BASE_URL"];
const TENANT_ID_KEYS = ["TENANT_ID", "CONDUIT_TENANT_ID"];
const AGENT_ID_KEYS = ["AGENT_ID", "CONDUIT_AGENT_ID"];
const TENANT_API_KEY_KEYS = ["TENANT_API_KEY", "CONDUIT_TENANT_API_KEY"];
const AGENT_PUBLIC_KEY_KEYS = ["AGENT_PUBLIC_KEY_B64URL", "CONDUIT_AGENT_PUBLIC_KEY_B64URL"];
export const buildAgentOptionsFromEnv = () => ({
    baseUrl: readFirstEnv(BASE_URL_KEYS, { required: true }),
    tenantId: readFirstEnv(TENANT_ID_KEYS, { required: true }),
    agentId: readFirstEnv(AGENT_ID_KEYS, { required: true }),
    agentPrivateKey: resolveAgentPrivateKey(),
    tenantApiKey: readFirstEnv(TENANT_API_KEY_KEYS, { required: true }),
    agentPublicKey: readFirstEnv(AGENT_PUBLIC_KEY_KEYS),
});
