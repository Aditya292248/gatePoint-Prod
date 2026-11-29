#!/usr/bin/env node
// Starts a command (the gateway), waits until http://localhost:<PORT>/health answers 200, then stops
// it. Fails, with the command's output, if something already answers there, if the command exits,
// or if it does not become healthy in time. CI uses it to check that a clean checkout starts the
// way the README says.
//
//   node scripts/ci/start-and-check.mjs pnpm dev
//
// PORT (default 3000) and START_TIMEOUT_MS (default 120000) come from the environment.
import { spawn, spawnSync } from "node:child_process";

const port = process.env.PORT || "3000";
const url = `http://localhost:${port}/health`;
const timeoutMs = Number(process.env.START_TIMEOUT_MS || 120_000);
const windows = process.platform === "win32";

async function answers() {
  try {
    return (await fetch(url)).ok;
  } catch {
    return false;
  }
}

async function check(command, args) {
  // Something already answering would make the check pass without the command doing anything.
  if (await answers()) {
    console.error(`Something already answers at ${url}; stop it or set PORT to a free port.`);
    return 1;
  }

  // Its own process group (POSIX), so stopping it also stops what pnpm and tsx started under it.
  // Windows needs a shell to find pnpm.cmd, and taskkill /t to stop the tree.
  const options = { stdio: ["ignore", "pipe", "pipe"], detached: !windows };
  const child = windows
    ? spawn([command, ...args].join(" "), { ...options, shell: true })
    : spawn(command, args, options);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let exited = null;
  child.on("exit", (code) => (exited = code ?? "signal"));

  const deadline = Date.now() + timeoutMs;
  let healthy = false;
  while (!healthy && exited === null && Date.now() < deadline) {
    healthy = await answers();
    if (!healthy) await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  try {
    if (windows) spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    // Already gone.
  }
  child.stdout.destroy();
  child.stderr.destroy();

  const name = [command, ...args].join(" ");
  if (!healthy) {
    console.error(output.slice(-4000));
    console.error(
      exited !== null
        ? `"${name}" exited (${exited}) before ${url} answered.`
        : `${url} did not answer within ${timeoutMs} ms.`,
    );
    return 1;
  }
  console.log(`"${name}" started: ${url} answered 200.`);
  return 0;
}

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("Usage: node scripts/ci/start-and-check.mjs <command> [args...]");
  process.exitCode = 1;
} else {
  process.exitCode = await check(command, args);
}
