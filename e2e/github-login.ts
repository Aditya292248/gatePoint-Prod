// One-time setup: `pnpm e2e:github-login` opens a browser on github.com. Sign in as the test GitHub
// account (password, 2FA, device check: whatever GitHub asks); the session is then saved to
// E2E_GITHUB_STORAGE_STATE (default e2e/.auth/github.json, git-ignored) for the smoke test.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { expect, test } from "@playwright/test";

import { settings } from "./env.js";

test("save the test account's GitHub session", async ({ page, context }) => {
  const target = settings().githubStorageState;
  await page.goto("https://github.com/login");
  console.log("Sign in to GitHub as the test account in the browser window. Waiting up to 10 minutes.");
  // Signed in: GitHub's pages name the account in <meta name="user-login">.
  await expect(page.locator('meta[name="user-login"]')).toHaveAttribute("content", /.+/, { timeout: 10 * 60_000 });
  const login = await page.locator('meta[name="user-login"]').getAttribute("content");
  mkdirSync(dirname(target), { recursive: true });
  await context.storageState({ path: target });
  console.log(`Saved the GitHub session of ${login} to ${target}. Keep that file private.`);
});
