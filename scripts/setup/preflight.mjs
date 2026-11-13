#!/usr/bin/env node
// Checks what the agent setup guide needs before `docker compose up`: Node.js, git, a running Docker
// daemon with Compose v2, and free host ports for the gateway and the web UI.
//
//   node scripts/setup/preflight.mjs
//
// Ports come from .env (GATEPOINT_GATEWAY_PORT / GATEPOINT_WEB_PORT) when it exists, else 3000 and 5173.
// Exits 1 if anything fails.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "./env.mjs";
import { ROOT } from "./paths.mjs";

const MIN_NODE_MAJOR = 20;

/** The host ports compose will publish, from .env text (empty values mean the defaults). */
export function configuredPorts(envText) {
  const env = parseEnv(envText ?? "");
  return {
    GATEPOINT_GATEWAY_PORT: Number(env.get("GATEPOINT_GATEWAY_PORT") || 3000),
    GATEPOINT_WEB_PORT: Number(env.get("GATEPOINT_WEB_PORT") || 5173),
  };
}

// Docker publishes on every interface, so a process listening on any one of these blocks it. Probing
// only the default host (::) misses a server bound to 127.0.0.1 alone on Windows and macOS.
const PROBE_HOSTS = ["0.0.0.0", "127.0.0.1", "::"];

function listensOn(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (error) => {
      // No IPv6 on this machine (EADDRNOTAVAIL, EAFNOSUPPORT) says nothing about the port.
      resolve(error.code === "EADDRINUSE" || error.code === "EACCES" ? "taken" : "unknown");
    });
    server.once("listening", () => server.close(() => resolve("free")));
    server.listen(port, host);
  });
}

/** True when nothing listens on `port` on any IPv4 or IPv6 address. */
export async function portIsFree(port) {
  for (const host of PROBE_HOSTS) {
    if ((await listensOn(port, host)) === "taken") return false;
  }
  return true;
}

function output(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

export async function run({ log = console.log } = {}) {
  let ok = true;
  const check = (pass, label, fix) => {
    log(`${pass ? "PASS" : "FAIL"}  ${label}${pass || !fix ? "" : `\n      ${fix}`}`);
    if (!pass) ok = false;
  };

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  check(
    nodeMajor >= MIN_NODE_MAJOR,
    `Node.js ${process.versions.node}`,
    `Install Node.js 24 or newer: https://nodejs.org/en/download`,
  );

  const git = output("git", ["--version"]);
  check(Boolean(git), git ?? "git", "Install git: https://git-scm.com/downloads");

  const docker = output("docker", ["info", "--format", "{{.ServerVersion}}"]);
  check(
    Boolean(docker),
    docker ? `Docker daemon ${docker}` : "Docker daemon",
    "Start Docker Desktop (Windows, macOS) or the docker service (Linux: sudo systemctl start docker), then retry.",
  );

  const compose = output("docker", ["compose", "version", "--short"]);
  check(
    Boolean(compose),
    compose ? `Docker Compose ${compose}` : "Docker Compose v2 (docker compose)",
    "Install the Compose plugin: https://docs.docker.com/compose/install/",
  );

  const envFile = path.join(ROOT, ".env");
  const ports = configuredPorts(existsSync(envFile) ? readFileSync(envFile, "utf8") : "");
  for (const [name, port] of Object.entries(ports)) {
    const free = await portIsFree(port);
    check(
      free,
      `Port ${port} is free (${name})`,
      `Something is listening on ${port}. Stop it, or pick another port: node scripts/setup/env.mjs --set ${name}=${port + 100}`,
    );
  }

  return ok;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run().then((ok) => process.exit(ok ? 0 : 1));
}
