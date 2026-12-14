// The dev stack publishes on loopback only and production publishes only Caddy's 80 and 443
// (compose-exposure.mjs). The first group pins the checker with fixtures, including the 0.0.0.0 case that
// must fail; the second runs it against the real files. Without Docker Compose that group is skipped
// locally and fails in CI; with Compose older than 2.24.4 (no `!reset`) it fails everywhere.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, it } from "node:test";
import { exposureProblems } from "./compose-exposure.mjs";
import { ROOT } from "./paths.mjs";

const port = (target, published, extra = {}) => ({ mode: "ingress", target, published, protocol: "tcp", ...extra });
const config = (services) => ({
  services: Object.fromEntries(Object.entries(services).map(([k, ports]) => [k, { ports }])),
});

describe("compose-exposure checker", () => {
  it("dev: accepts loopback ports and services that publish nothing", () => {
    const ok = config({
      gateway: [port(3000, "3000", { host_ip: "127.0.0.1" })],
      web: [port(80, "5173", { host_ip: "::1" })],
      postgres: undefined,
    });
    assert.deepEqual(exposureProblems(ok, "dev"), []);
  });

  it("dev: rejects a port published on 0.0.0.0, spelled out or left to default", () => {
    const explicit = config({ gateway: [port(3000, "3000", { host_ip: "0.0.0.0" })] });
    const implicit = config({ web: [port(80, "5173")] });
    const lan = config({ gateway: [port(3000, "3000", { host_ip: "192.168.1.5" })] });
    assert.equal(exposureProblems(explicit, "dev").length, 1);
    assert.match(exposureProblems(implicit, "dev")[0], /web: 0\.0\.0\.0:5173->80\/tcp is published beyond loopback/);
    assert.equal(exposureProblems(lan, "dev").length, 1);
  });

  it("dev: rejects a Postgres port with no host address", () => {
    assert.equal(exposureProblems(config({ postgres: [port(5432, "5432")] }), "dev").length, 1);
  });

  it("a mapping with no host port (random, on every interface) and host networking both fail", () => {
    const random = config({ postgres: [{ mode: "ingress", target: 5432, protocol: "tcp" }] });
    assert.match(exposureProblems(random, "dev")[0], /^postgres: 0\.0\.0\.0:<random>->5432\/tcp /);
    assert.equal(exposureProblems(random, "prod").length, 2, "the mapping, and caddy publishing nothing");
    const host = { services: { tunnel: { network_mode: "host" } } };
    assert.match(exposureProblems(host, "dev")[0], /tunnel: network_mode: host/);
    assert.match(exposureProblems(host, "prod")[0], /tunnel: network_mode: host/);
  });

  it("dev: rejects the IPv6 wildcard, which is every interface just like 0.0.0.0", () => {
    const problems = exposureProblems(config({ web: [port(80, "5173", { host_ip: "::" })] }), "dev");
    assert.ok(problems[0].startsWith("web: :::5173->80/tcp is published beyond loopback"), problems[0]);
  });

  it("dev: a port range counts as published, and needs loopback like any other port", () => {
    const loopback = config({ gateway: [port(3000, "3000-3002", { host_ip: "127.0.0.1" })] });
    assert.deepEqual(exposureProblems(loopback, "dev"), []);
    const open = config({ gateway: [port(3000, "3000-3002")] });
    assert.ok(exposureProblems(open, "dev")[0].startsWith("gateway: 0.0.0.0:3000-3002->3000/tcp "));
  });

  it("a published port is a string in Compose's output, a number must not slip through", () => {
    const numeric = config({ gateway: [port(3000, 3000, { host_ip: "127.0.0.1" })] });
    assert.deepEqual(exposureProblems(numeric, "dev"), []);
    assert.equal(exposureProblems(config({ gateway: [port(3000, 3000)] }), "dev").length, 1);
  });

  it("expose-only services and services with null or empty ports publish nothing", () => {
    const quiet = {
      services: {
        postgres: { expose: ["5432"] },
        gateway: { ports: null },
        web: { ports: [] },
        caddy: { ports: [port(80, "80"), port(443, "443"), port(443, "443", { protocol: "udp" })] },
      },
    };
    assert.deepEqual(exposureProblems(quiet, "prod"), []);
    delete quiet.services.caddy;
    assert.deepEqual(exposureProblems(quiet, "dev"), []);
  });

  it("prod: accepts exactly Caddy's 80, 443 and 443/udp", () => {
    const ok = config({
      caddy: [port(80, "80"), port(443, "443"), port(443, "443", { protocol: "udp" })],
      gateway: undefined,
      web: [],
    });
    assert.deepEqual(exposureProblems(ok, "prod"), []);
  });

  it("prod: rejects a published gateway, web or Postgres port, and a missing or extra Caddy port", () => {
    const caddy = [port(80, "80"), port(443, "443"), port(443, "443", { protocol: "udp" })];
    for (const service of ["gateway", "web", "postgres"]) {
      const problems = exposureProblems(config({ caddy, [service]: [port(3000, "3000")] }), "prod");
      assert.equal(problems.length, 1, service);
      assert.match(problems[0], new RegExp(`^${service}: `));
    }
    assert.equal(exposureProblems(config({ caddy: caddy.slice(0, 2) }), "prod").length, 1);
    assert.equal(exposureProblems(config({ caddy: [...caddy, port(2019, "2019")] }), "prod").length, 1);
    assert.equal(exposureProblems(config({}), "prod").length, 1);
  });

  it("rejects an unknown mode", () => {
    assert.throws(() => exposureProblems(config({}), "staging"), /unknown mode/);
  });
});

const COMPOSE_ENV = {
  GATEPOINT_DOMAIN: "gatepoint.example.com",
  GATEPOINT_POSTGRES_PASSWORD: "test",
  GATEPOINT_ROOT_ADMIN_TOKEN: "test",
  GATEPOINT_VAULT_KEK_V1: "test",
};

/** What `docker compose` says about itself: its version, or null when it is not installed. */
const composeVersion = () => {
  const result = spawnSync("docker", ["compose", "version", "--short"], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
};

/** The merged config as JSON. Throws, with Compose's own message, when Compose is installed but refuses the files. */
function mergedConfig(files, args = []) {
  const argv = [...files.flatMap((file) => ["-f", file]), ...args, "config", "--format", "json"];
  const result = spawnSync("docker", ["compose", ...argv], {
    cwd: ROOT,
    env: { ...process.env, ...COMPOSE_ENV },
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(
      `docker compose ${composeVersion()} could not merge ${files.join(" + ")}: ${result.stderr.trim()}\n` +
        "docker-compose.prod.yml needs Docker Compose 2.24.4 or newer (`!reset`).",
    );
  }
  return JSON.parse(result.stdout);
}

describe("the real compose files", () => {
  const version = composeVersion();
  // Locally a missing Docker only skips this group; CI has Docker and must not skip it silently.
  const skip = version || process.env.CI ? false : "docker compose is not installed";
  // Every profile, so a service added under a new profile is checked too. A failure here is loud: it
  // throws inside the test, so an old Compose fails the group instead of skipping it.
  const merged = (files) => () => mergedConfig(files, ["--profile", "*"]);
  const dev = lazy(merged(["docker-compose.yml"]));
  const prod = lazy(merged(["docker-compose.yml", "docker-compose.prod.yml"]));
  const demo = lazy(merged(["docker-compose.yml", "docker-compose.prod.yml", "docker-compose.demo.yml"]));

  it("Docker Compose is installed and merges the files", { skip }, () => {
    assert.ok(version, "docker compose is not installed, so the checks below cannot run");
    assert.ok(dev() && prod() && demo());
  });

  it("dev publishes only the gateway and web, on loopback, with every profile on", { skip }, () => {
    assert.deepEqual(exposureProblems(dev(), "dev"), []);
    const published = Object.entries(dev().services).filter(([, service]) => service.ports?.length);
    assert.deepEqual(published.map(([name]) => name).sort(), ["gateway", "web"]);
  });

  it("dev would fail if a port lost its 127.0.0.1 prefix", { skip }, () => {
    const lan = structuredClone(dev());
    delete lan.services.gateway.ports[0].host_ip;
    assert.equal(exposureProblems(lan, "dev").length, 1);
  });

  it("the tunnel and Postgres publish nothing in dev, so the tunnel does not depend on a host port", { skip }, () => {
    assert.equal(dev().services.tunnel.ports, undefined);
    assert.equal(dev().services.postgres.ports, undefined);
    assert.deepEqual(dev().services.tunnel.command.slice(-2), ["--url", "http://web:80"]);
  });

  it("prod publishes only Caddy's 80 and 443, with every profile on", { skip }, () => {
    assert.deepEqual(exposureProblems(prod(), "prod"), []);
  });

  it("the hosted demo (prod plus docker-compose.demo.yml) publishes only Caddy's 80 and 443", { skip }, () => {
    assert.deepEqual(exposureProblems(demo(), "prod"), []);
  });
});

/** Runs `fn` once, on first use. */
function lazy(fn) {
  let value;
  return () => (value ??= fn());
}
