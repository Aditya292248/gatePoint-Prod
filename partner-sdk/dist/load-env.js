import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readGatepointEnv } from "./src/legacy-env.js";
const rawBaseDir = fileURLToPath(new URL(".", import.meta.url));
const baseDir = basename(rawBaseDir) === "dist" ? resolve(rawBaseDir, "..") : rawBaseDir;
const loadEnvFile = (candidate) => {
    const absolute = resolve(baseDir, candidate);
    if (!existsSync(absolute)) {
        throw new Error(`Env file not found at ${absolute}`);
    }
    const contents = readFileSync(absolute, "utf8");
    for (const line of contents.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) {
            continue;
        }
        const index = trimmed.indexOf("=");
        if (index === -1) {
            continue;
        }
        const key = trimmed.slice(0, index).trim();
        const value = trimmed.slice(index + 1);
        if (key && typeof process.env[key] === "undefined") {
            process.env[key] = value;
        }
    }
};
const explicitEnvFile = readGatepointEnv("ENV_FILE");
if (explicitEnvFile) {
    loadEnvFile(explicitEnvFile);
}
else {
    const fallbackEnv = resolve(baseDir, ".env");
    if (existsSync(fallbackEnv)) {
        loadEnvFile(".env");
    }
}
