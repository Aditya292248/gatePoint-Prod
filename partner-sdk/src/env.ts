import "../load-env.js";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GatepointAgentOptions } from "./agent.js";
import { warnLegacyEnv } from "./legacy-env.js";

// Each list is checked in order: unprefixed name, GATEPOINT_*, then the deprecated CONDUIT_*.
const readFirstEnv = (keys: readonly string[], options?: { required?: boolean }): string | undefined => {
  for (const key of keys) {
    const value = process.env[key];

    if (value && value.trim()) {
      warnLegacyEnv(key);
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
  "GATEPOINT_AGENT_PRIVATE_KEY_B64URL",
  "GATEPOINT_AGENT_PRIVATE_KEY",
  "CONDUIT_AGENT_PRIVATE_KEY_B64URL",
  "CONDUIT_AGENT_PRIVATE_KEY",
];

const PRIVATE_KEY_PATH_KEYS = [
  "AGENT_PRIVATE_KEY_PATH",
  "GATEPOINT_AGENT_PRIVATE_KEY_PATH",
  "CONDUIT_AGENT_PRIVATE_KEY_PATH",
  "AGENT_PRIVATE_KEY_FILE",
  "GATEPOINT_AGENT_PRIVATE_KEY_FILE",
  "CONDUIT_AGENT_PRIVATE_KEY_FILE",
];

const loadPrivateKeyFromFile = (filePath: string): string => {
  const absolute = resolve(process.cwd(), filePath);
  return readFileSync(absolute, "utf8").trim();
};

const resolveAgentPrivateKey = (): string => {
  const inline = readFirstEnv(PRIVATE_KEY_ENV_KEYS);

  if (inline) {
    return inline;
  }

  const filePath = readFirstEnv(PRIVATE_KEY_PATH_KEYS);

  if (!filePath) {
    throw new Error(
      "Missing agent private key. Provide AGENT_PRIVATE_KEY_B64URL or AGENT_PRIVATE_KEY_PATH in the environment.",
    );
  }

  return loadPrivateKeyFromFile(filePath);
};

const BASE_URL_KEYS = ["BASE_URL", "GATEPOINT_BASE_URL", "CONDUIT_BASE_URL"] as const;
const TENANT_ID_KEYS = ["TENANT_ID", "GATEPOINT_TENANT_ID", "CONDUIT_TENANT_ID"] as const;
const AGENT_ID_KEYS = ["AGENT_ID", "GATEPOINT_AGENT_ID", "CONDUIT_AGENT_ID"] as const;
const TENANT_API_KEY_KEYS = ["TENANT_API_KEY", "GATEPOINT_TENANT_API_KEY", "CONDUIT_TENANT_API_KEY"] as const;
const AGENT_PUBLIC_KEY_KEYS = [
  "AGENT_PUBLIC_KEY_B64URL",
  "GATEPOINT_AGENT_PUBLIC_KEY_B64URL",
  "CONDUIT_AGENT_PUBLIC_KEY_B64URL",
] as const;

const truthy = new Set(["1", "true", "yes", "on", "enable", "enabled"]);
const falsy = new Set(["0", "false", "no", "off", "disable", "disabled"]);

const FUNCTION_PROXY_KEYS = [
  "GATEPOINT_FUNCTION_PROXY",
  "GATEPOINT_ENABLE_FUNCTION_PROXY",
  "GATEPOINT_FUNCTION_TOOLS",
  "CONDUIT_FUNCTION_PROXY",
  "CONDUIT_ENABLE_FUNCTION_PROXY",
  "CONDUIT_FUNCTION_TOOLS",
] as const;

export const buildAgentOptionsFromEnv = (): GatepointAgentOptions => ({
  baseUrl: readFirstEnv(BASE_URL_KEYS, { required: true })!,
  tenantId: readFirstEnv(TENANT_ID_KEYS, { required: true })!,
  agentId: readFirstEnv(AGENT_ID_KEYS, { required: true })!,
  agentPrivateKey: resolveAgentPrivateKey(),
  tenantApiKey: readFirstEnv(TENANT_API_KEY_KEYS, { required: true })!,
  agentPublicKey: readFirstEnv(AGENT_PUBLIC_KEY_KEYS),
});

const normalizeBoolean = (value: string): boolean | undefined => {
  const normalized = value.trim().toLowerCase();

  if (truthy.has(normalized)) {
    return true;
  }

  if (falsy.has(normalized)) {
    return false;
  }

  return undefined;
};

export const isFunctionProxyEnabled = (): boolean => {
  const value = readFirstEnv(FUNCTION_PROXY_KEYS);

  if (!value) {
    return false;
  }

  const normalized = normalizeBoolean(value);

  if (typeof normalized === "boolean") {
    return normalized;
  }

  return value.trim().length > 0;
};
