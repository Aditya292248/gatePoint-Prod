import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

import { loadE2eEnvFile, settings } from "./env.js";

loadE2eEnvFile();
const { baseURL, basicAuthUser, basicAuthPassword, githubStorageState } = settings();

export default defineConfig({
  testDir: ".",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results",
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    // Traces and videos would record the basic-auth header, cookies and the sign-up form: keep them off.
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      // `pnpm e2e:github-login`: sign in to GitHub by hand once; the session is saved for the smoke test.
      name: "github-login",
      testMatch: "github-login.ts",
      timeout: 10 * 60_000,
    },
    {
      // `pnpm e2e:staging`
      name: "staging",
      testMatch: "staging.spec.ts",
      // One journey: sign-up, GitHub, rules, an approval hold of up to a minute, logs, cleanup.
      timeout: 8 * 60_000,
      use: {
        baseURL,
        // Sent only to the Gatepoint origin, never to github.com.
        httpCredentials: {
          username: basicAuthUser,
          password: basicAuthPassword ?? "",
          origin: new URL(baseURL).origin,
          send: "always",
        },
        storageState: existsSync(githubStorageState) ? githubStorageState : undefined,
      },
    },
  ],
});
