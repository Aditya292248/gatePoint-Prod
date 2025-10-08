import "../../../load-env.js";

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

import * as ed from "@noble/ed25519";

import { runSmartHomeAutomation, type SmartHomePlan } from "./agent.js";

ed.hashes.sha512 = (message: Uint8Array | Uint8Array[]): Uint8Array => {
  const hash = createHash("sha512");

  if (Array.isArray(message)) {
    for (const chunk of message) {
      hash.update(chunk);
    }
  } else {
    hash.update(message);
  }

  return new Uint8Array(hash.digest());
};

const requireEnv = (key: string): string => {
  const value = process.env[key];

  if (!value) {
    throw new Error(`Missing required env var: ${key}`);
  }

  return value;
};

const loadPlanOverride = (): Partial<SmartHomePlan> | undefined => {
  const planFile = process.env.SMART_HOME_PLAN_FILE;

  if (!planFile) {
    return undefined;
  }

  const absolute = resolve(planFile);

  if (!existsSync(absolute)) {
    throw new Error(`Plan override file not found at ${absolute}`);
  }

  const raw = readFileSync(absolute, "utf8");

  return JSON.parse(raw) as Partial<SmartHomePlan>;
};

const coerceBoolean = (value: string | undefined): boolean | undefined => {
  if (typeof value === "undefined") {
    return undefined;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  throw new Error(
    `Expected SMART_HOME_DRY_RUN to be "true" or "false" when set. Received "${value}" instead.`,
  );
};

const configOverrides = {
  apiBaseUrl: process.env.SMART_HOME_API_BASE_URL,
  currency: process.env.SMART_HOME_CURRENCY,
  dryRun: coerceBoolean(process.env.SMART_HOME_DRY_RUN),
} as const;

const planOverride = loadPlanOverride();

const summary = await runSmartHomeAutomation({
  baseUrl: requireEnv("BASE_URL"),
  tenantId: requireEnv("TENANT_ID"),
  agentId: requireEnv("AGENT_ID"),
  agentPrivateKey: requireEnv("AGENT_PRIVATE_KEY_B64URL"),
  tenantApiKey: requireEnv("TENANT_API_KEY"),
  config: configOverrides,
  plan: planOverride,
});

console.log(JSON.stringify(summary, null, 2));
