import "../load-env.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decorateGlobalFetch } from "./fetch/decorator.js";
import type { ConduitAgentOptions } from "./agent.js";

const readEnv = (key: string, options?: { required?: boolean }): string | undefined => {
  const value = process.env[key];

  if (!value && options?.required) {
    throw new Error(`Missing required environment variable ${key}`);
  }

  return value;
};

const loadPrivateKey = (): string => {
  const inlineKey =
    readEnv("AGENT_PRIVATE_KEY_B64URL") ??
    readEnv("AGENT_PRIVATE_KEY") ??
    readEnv("CONDUIT_AGENT_PRIVATE_KEY_B64URL") ??
    readEnv("CONDUIT_AGENT_PRIVATE_KEY");

  if (inlineKey) {
    return inlineKey.trim();
  }

  const pathEnv =
    readEnv("AGENT_PRIVATE_KEY_PATH") ??
    readEnv("CONDUIT_AGENT_PRIVATE_KEY_PATH") ??
    readEnv("AGENT_PRIVATE_KEY_FILE") ??
    readEnv("CONDUIT_AGENT_PRIVATE_KEY_FILE");

  if (!pathEnv) {
    throw new Error(
      "Missing agent private key. Provide AGENT_PRIVATE_KEY_B64URL or AGENT_PRIVATE_KEY_PATH in the environment.",
    );
  }

  const absolute = resolve(process.cwd(), pathEnv);
  return readFileSync(absolute, "utf8").trim();
};

const buildAgentOptions = (): ConduitAgentOptions => ({
  baseUrl: readEnv("BASE_URL", { required: true })!,
  tenantId: readEnv("TENANT_ID", { required: true })!,
  agentId: readEnv("AGENT_ID", { required: true })!,
  agentPrivateKey: loadPrivateKey(),
  tenantApiKey: readEnv("TENANT_API_KEY", { required: true })!,
  agentPublicKey: readEnv("AGENT_PUBLIC_KEY_B64URL") ?? readEnv("CONDUIT_AGENT_PUBLIC_KEY_B64URL"),
});

const ensureFetchAvailable = (): void => {
  if (typeof fetch !== "function") {
    throw new Error("Global fetch is not available. Ensure you are running on Node 18+ or provide a polyfill.");
  }
};

ensureFetchAvailable();

decorateGlobalFetch({
  agentOptions: buildAgentOptions(),
  defaultMeta: { source: "conduit_fetch_decorator" },
});
