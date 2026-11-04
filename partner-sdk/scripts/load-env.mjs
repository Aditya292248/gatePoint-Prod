import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { readGatepointEnv } from "../dist/src/legacy-env.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const loadEnvFile = (candidate) => {
  const absolute = resolve(__dirname, "..", candidate);

  if (!existsSync(absolute)) {
    throw new Error(`Env file not found at ${absolute}`);
  }

  const contents = readFileSync(absolute, "utf8");

  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const eqIndex = trimmed.indexOf("=");

    if (eqIndex === -1) {
      continue;
    }

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1);

    if (key && typeof process.env[key] === "undefined") {
      process.env[key] = value;
    }
  }
};

const explicitEnvFile = readGatepointEnv("ENV_FILE");

if (explicitEnvFile) {
  loadEnvFile(explicitEnvFile);
} else {
  const fallback = resolve(__dirname, "../.env");

  if (existsSync(fallback)) {
    loadEnvFile(".env");
  }
}
