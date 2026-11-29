// The dev stack publishes on loopback only and production publishes only Caddy's 80 and 443
// (compose-exposure.mjs). The first group pins the checker with fixtures, including the 0.0.0.0 case that
// must fail; the second runs it against the real files when Docker Compose is installed (CI always has it).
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

/** The merged config as JSON, or null when Docker Compose is not installed. */
function mergedConfig(files, args = []) {
  const argv = [...files.flatMap((file) => ["-f", file]), ...args, "config", "--format", "json"];
  const env = {
    ...process.env,
    GATEPOINT_DOMAIN: "gatepoint.example.com",
    GATEPOINT_POSTGRES_PASSWORD: "test",
    GATEPOINT_ROOT_ADMIN_TOKEN: "test",
    GATEPOINT_VAULT_KEK_V1: "test",
  };
  const result = spawnSync("docker", ["compose", ...argv], { cwd: ROOT, env, encoding: "utf8" });
  return result.status === 0 ? JSON.parse(result.stdout) : null;
}

describe("the real compose files", () => {
  const dev = mergedConfig(["docker-compose.yml"], ["--profile", "tunnel"]);
  const prod = mergedConfig(["docker-compose.yml", "docker-compose.prod.yml"], ["--profile", "cloudflare-named"]);
  const skip = dev && prod ? false : "docker compose is not available";

  // Locally a missing Docker only skips the checks below; CI has Docker, and must not skip them silently.
  it("docker compose can merge both files in CI", { skip: !process.env.CI }, () => {
    assert.ok(dev && prod, "docker compose config failed, so the real-file checks below did not run");
  });

  it("dev publishes only the gateway and web, on loopback", { skip }, () => {
    assert.deepEqual(exposureProblems(dev, "dev"), []);
    const published = Object.entries(dev.services).filter(([, service]) => service.ports?.length);
    assert.deepEqual(published.map(([name]) => name).sort(), ["gateway", "web"]);
  });

  it("dev would fail if a port lost its 127.0.0.1 prefix", { skip }, () => {
    const lan = structuredClone(dev);
    delete lan.services.gateway.ports[0].host_ip;
    assert.equal(exposureProblems(lan, "dev").length, 1);
  });

  it("the tunnel and Postgres publish nothing in dev, so the tunnel does not depend on a host port", { skip }, () => {
    assert.equal(dev.services.tunnel.ports, undefined);
    assert.equal(dev.services.postgres.ports, undefined);
    assert.deepEqual(dev.services.tunnel.command.slice(-2), ["--url", "http://web:80"]);
  });

  it("prod publishes only Caddy's 80 and 443", { skip }, () => {
    assert.deepEqual(exposureProblems(prod, "prod"), []);
  });
});
