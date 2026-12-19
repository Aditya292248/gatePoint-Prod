// The smoke test's settings, all from the environment (or e2e/.env.e2e, which git ignores).
// Names only in .env.e2e.example; values never go into the repository or the test output.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

export const DEFAULT_BASE_URL = "https://gatepoint-staging.fly.dev";

/** Loads e2e/.env.e2e when it exists; variables already set in the shell win. */
export function loadE2eEnvFile(): void {
  const file = resolve(here, ".env.e2e");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function settings() {
  const env = process.env;
  return {
    baseURL: (env.E2E_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    basicAuthUser: env.E2E_BASIC_AUTH_USER || "staging",
    basicAuthPassword: env.E2E_BASIC_AUTH_PASSWORD,
    /** owner/name of the throwaway repository the GitHub App is installed on. */
    githubRepo: env.E2E_GITHUB_REPO,
    /** Fine-grained token of the test account, Issues read/write on that repository only. */
    githubToken: env.E2E_GITHUB_TOKEN,
    githubStorageState: resolve(here, env.E2E_GITHUB_STORAGE_STATE || ".auth/github.json"),
  };
}

/** The settings the staging run needs, or an error naming the missing variables (never their values). */
export function requiredSettings() {
  const all = settings();
  const missing = [
    ["E2E_BASIC_AUTH_PASSWORD", all.basicAuthPassword],
    ["E2E_GITHUB_REPO", all.githubRepo],
    ["E2E_GITHUB_TOKEN", all.githubToken],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) throw new Error(`Set ${missing.join(", ")} (see e2e/.env.e2e.example).`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(all.githubRepo!)) throw new Error("E2E_GITHUB_REPO must be owner/name.");
  if (!existsSync(all.githubStorageState)) {
    throw new Error(
      `No saved GitHub session at ${all.githubStorageState}. Run \`pnpm e2e:github-login\` once and sign in as the test account.`,
    );
  }
  return { ...all, githubRepo: all.githubRepo!, githubToken: all.githubToken! };
}
