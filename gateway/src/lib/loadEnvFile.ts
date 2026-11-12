// Loads gateway/.env into process.env without overriding variables that are already set.
//
// Skipped under vitest (the runner sets VITEST): each test file sets the environment it needs,
// and a developer's local .env would otherwise put back variables a test removed on purpose
// (a vault key, a Google client), so the same test would pass in CI and fail on that machine.
import { config } from "dotenv";

export function loadEnvFile(): void {
  if (process.env.VITEST) {
    return;
  }
  config();
}

loadEnvFile();
