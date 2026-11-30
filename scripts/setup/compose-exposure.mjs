// Checks which host ports the compose files publish, from the merged `docker compose config --format json`:
//
//   docker compose --profile tunnel config --format json | node scripts/setup/compose-exposure.mjs dev
//   docker compose -f docker-compose.yml -f docker-compose.prod.yml config --format json \
//     | node scripts/setup/compose-exposure.mjs prod
//
// dev:  every published port is bound to loopback (127.0.0.1 or ::1), so the placeholder-secret dev stack
//       is not reachable from the LAN. A port with no host address means 0.0.0.0, and fails; so does a
//       mapping with no host port (random, on every interface) and network_mode: host.
// prod: only Caddy publishes anything, and only 80, 443 and 443/udp. The gateway, web and Postgres do not.
//
// CI runs it (.github/workflows/ci.yml, "production compose files"); compose-exposure.test.mjs covers the
// checker, including the 0.0.0.0 case.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const LOOPBACK = new Set(["127.0.0.1", "::1"]);
const PROD_PUBLIC = ["443/tcp", "443/udp", "80/tcp"];

const label = (service, port) =>
  `${service}: ${port.host_ip ?? "0.0.0.0"}:${port.published || "<random>"}->${port.target}/${port.protocol}`;

/**
 * Every host port mapping in the merged config, one `{ service, port }` each. A mapping with no host port
 * (`- "5432"`) counts: Docker publishes it on a random port on every interface.
 */
function published(config) {
  return Object.entries(config.services ?? {}).flatMap(([service, definition]) =>
    (definition.ports ?? []).map((port) => ({ service, port })),
  );
}

/** Services on the host network, which bypass `ports` and listen on every host interface. */
const hostNetwork = (config) =>
  Object.entries(config.services ?? {})
    .filter(([, service]) => service.network_mode === "host")
    .map(([name]) => `${name}: network_mode: host exposes every port it listens on`);

/** Problems with a merged config's published ports, as strings; empty when it is fine. */
export function exposureProblems(config, mode) {
  const ports = published(config);
  if (mode === "dev") {
    return [
      ...ports
        .filter(({ port }) => !LOOPBACK.has(port.host_ip))
        .map(({ service, port }) => `${label(service, port)} is published beyond loopback; bind it to 127.0.0.1`),
      ...hostNetwork(config),
    ];
  }
  if (mode === "prod") {
    const problems = [
      ...ports
        .filter(({ service }) => service !== "caddy")
        .map(({ service, port }) => `${label(service, port)} is published; only caddy may be`),
      ...hostNetwork(config),
    ];
    const caddy = ports
      .filter(({ service }) => service === "caddy")
      .map(({ port }) => `${port.published}/${port.protocol}`)
      .sort();
    if (JSON.stringify(caddy) !== JSON.stringify(PROD_PUBLIC)) {
      problems.push(`caddy publishes [${caddy.join(", ")}]; expected exactly [${PROD_PUBLIC.join(", ")}]`);
    }
    return problems;
  }
  throw new Error(`unknown mode "${mode}": use dev or prod`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  const config = JSON.parse(readFileSync(0, "utf8"));
  const problems = exposureProblems(config, mode);
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`compose ${mode} exposure ok:`);
  for (const { service, port } of published(config)) console.log(`  ${label(service, port)}`);
}
