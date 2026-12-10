#!/usr/bin/env node
// Checks what the agent setup guide needs before `docker compose up`: Node.js, git, a running Docker
// daemon with Compose v2, and free host ports for the gateway and the web UI. It also prints a WARN (which
// does not fail the run) for a Docker Engine whose loopback ports are reachable from the LAN.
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
import { DEFAULT_PORTS, ROOT } from "./paths.mjs";

const MIN_NODE_MAJOR = 20;

/** The host ports compose will publish, from .env text (empty values mean the defaults). */
export function configuredPorts(envText) {
  const env = parseEnv(envText ?? "");
  return {
    GATEPOINT_GATEWAY_PORT: Number(env.get("GATEPOINT_GATEWAY_PORT") || DEFAULT_PORTS.GATEPOINT_GATEWAY_PORT),
    GATEPOINT_WEB_PORT: Number(env.get("GATEPOINT_WEB_PORT") || DEFAULT_PORTS.GATEPOINT_WEB_PORT),
  };
}

// A process listening on any one of these blocks the stack's ports (which compose binds to 127.0.0.1): a
// dev server on [::1] clashes with it silently, and `localhost` may resolve to either. Probing only the
// default host (::) misses a server bound to 127.0.0.1 alone on Windows and macOS.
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

const FIRST_PRIVATE_LOOPBACK_ENGINE = 28;

/**
 * The warning for Docker Engine older than 28 on Linux, or null. There a machine on the same network
 * segment can reach ports published on 127.0.0.1 (moby/moby#45610), so the compose file's loopback
 * binding does not keep the stack off the LAN. Docker Desktop (Windows, macOS) is not affected.
 */
export function engineExposureWarning(serverVersion, platform = process.platform) {
  const major = Number.parseInt(String(serverVersion ?? ""), 10);
  if (platform !== "linux" || !Number.isInteger(major) || major >= FIRST_PRIVATE_LOOPBACK_ENGINE) return null;
  return (
    `Docker Engine ${serverVersion} publishes 127.0.0.1 ports to hosts on the same network segment; ` +
    `Engine ${FIRST_PRIVATE_LOOPBACK_ENGINE} or newer keeps them private. Upgrade it, or firewall the ports the stack publishes ` +
    "and keep untrusted hosts off this machine's network segment. See https://github.com/moby/moby/issues/45610"
  );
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

  const warning = docker ? engineExposureWarning(docker) : null;
  if (warning) log(`WARN  ${warning}`);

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
