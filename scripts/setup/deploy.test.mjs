// Keeps production packaging honest: env.mjs --prod refuses what must never run on a public server and
// never prints a secret, docker-compose.prod.yml / deploy/Caddyfile keep their promises (one public
// entry point, forced production values, a pinned Caddy), and the Fly.io apps in deploy/fly/ keep theirs
// (an always-on, private gateway behind the web app's nginx). CI also validates the merged compose files
// with `docker compose config` (.github/workflows/ci.yml).
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { parse as parseToml } from "smol-toml";
import { GENERATED_SECRETS, PROD_GENERATED_SECRETS, checkProd, parseDomain, prodUrls } from "./env.mjs";
import { ROOT } from "./paths.mjs";
import { read, setup, withTempRoot as withTempRootIn } from "./testing.mjs";

const ALL_SECRETS = Object.keys({ ...GENERATED_SECRETS, ...PROD_GENERATED_SECRETS });
const withTempRoot = (fn) => withTempRootIn(fn, "gatepoint-prod-");
const DOMAIN = "gatepoint.example.com";

describe("env.mjs --prod", () => {
  it("derives every URL from the domain, forces real mode, and prints the two Google redirect URIs", () => {
    withTempRoot((root) => {
      const { out, env } = setup(root, ["--prod", "--domain", DOMAIN]);
      assert.equal(env.get("GATEPOINT_DOMAIN"), DOMAIN);
      assert.equal(env.get("GATEPOINT_PUBLIC_BASE_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_WEB_APP_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_GOOGLE_REDIRECT_URI"), `https://${DOMAIN}/v1/connections/google/callback`);
      assert.equal(env.get("GATEPOINT_GOOGLE_SIGNIN_REDIRECT_URI"), `https://${DOMAIN}/v1/portal/google/callback`);
      assert.equal(env.get("GATEPOINT_CONNECTOR_MODE"), "real");
      assert.equal(env.get("GATEPOINT_GOOGLE_SIGNIN_FAKE"), "false");
      assert.match(out, new RegExp(`^\\s+https://${DOMAIN}/v1/connections/google/callback$`, "m"));
      assert.match(out, new RegExp(`^\\s+https://${DOMAIN}/v1/portal/google/callback$`, "m"));
      assert.match(out, /docs\/deploy\.md/);
    });
  });

  it("generates every secret into .env and never prints one, on any run or on --check", () => {
    withTempRoot((root) => {
      const first = setup(root, ["--prod", "--domain", DOMAIN, "--set", "GATEPOINT_SIGNUP_ALLOWED_EMAILS=a@b.co"]);
      const second = setup(root, ["--prod", "--domain", DOMAIN]);
      const check = setup(root, ["--prod", "--check"]);
      for (const name of ALL_SECRETS) {
        const value = first.env.get(name);
        assert.ok(value && value.length >= 32, `${name} was not generated`);
        for (const { out } of [first, second, check]) assert.ok(!out.includes(value), `${name}'s value was printed`);
      }
      assert.match(first.out, /Generated \(not shown\):.*GATEPOINT_POSTGRES_PASSWORD/);
      assert.equal(Buffer.from(first.env.get("GATEPOINT_VAULT_KEK_V1"), "base64").length, 32);
      assert.deepEqual(second.env, first.env, "a second run must keep the generated values");
    });
  });

  it("warns loudly when GATEPOINT_SIGNUP_ALLOWED_EMAILS is empty, and not when it is set", () => {
    withTempRoot((root) => {
      assert.match(
        setup(root, ["--prod", "--domain", DOMAIN]).out,
        /!!! WARNING: GATEPOINT_SIGNUP_ALLOWED_EMAILS is empty/,
      );
    });
    withTempRoot((root) => {
      const { out } = setup(root, [
        "--prod",
        "--domain",
        DOMAIN,
        "--set",
        "GATEPOINT_SIGNUP_ALLOWED_EMAILS=me@example.com,@team.example",
      ]);
      assert.doesNotMatch(out, /GATEPOINT_SIGNUP_ALLOWED_EMAILS is empty/);
    });
  });

  it("refuses GOOGLE_SIGNIN_FAKE=true, from --set or from an existing .env, and writes nothing", () => {
    withTempRoot((root) => {
      assert.throws(
        () => setup(root, ["--prod", "--domain", DOMAIN, "--set", "GATEPOINT_GOOGLE_SIGNIN_FAKE=true"]),
        /GATEPOINT_GOOGLE_SIGNIN_FAKE=true is refused in production/,
      );
      assert.equal(existsSync(path.join(root, ".env")), false, "a refused setup must not create .env");
    });
    withTempRoot((root) => {
      const before = "GATEPOINT_GOOGLE_SIGNIN_FAKE=true\n";
      assert.throws(
        () => setup(root, ["--prod", "--domain", DOMAIN], before),
        /GATEPOINT_GOOGLE_SIGNIN_FAKE=true is refused/,
      );
      assert.equal(readFileSync(path.join(root, ".env"), "utf8"), before, "a refused setup must leave .env alone");
    });
  });

  it("refuses the fake connector, http URLs and URLs that do not match the domain", () => {
    for (const [pair, message] of [
      ["GATEPOINT_CONNECTOR_MODE=fake", /GATEPOINT_CONNECTOR_MODE must be real/],
      ["GATEPOINT_PUBLIC_BASE_URL=http://gatepoint.example.com", /GATEPOINT_PUBLIC_BASE_URL uses http/],
      [
        "GATEPOINT_GOOGLE_REDIRECT_URI=http://localhost:3000/v1/connections/google/callback",
        /GATEPOINT_GOOGLE_REDIRECT_URI uses http/,
      ],
      [
        "GATEPOINT_WEB_APP_URL=https://other.example.com",
        /GATEPOINT_WEB_APP_URL is not https:\/\/gatepoint\.example\.com/,
      ],
      ["GATEPOINT_WEB_API_URL=http://gateway:3000", /GATEPOINT_WEB_API_URL must be empty/],
    ]) {
      withTempRoot((root) => {
        assert.throws(() => setup(root, ["--prod", "--domain", DOMAIN, "--set", pair]), message, pair);
        assert.equal(existsSync(path.join(root, ".env")), false, `${pair} left a .env behind`);
      });
    }
  });

  it("replaces localhost URLs a development .env had with the derived ones", () => {
    withTempRoot((root) => {
      const { env } = setup(
        root,
        ["--prod", "--domain", DOMAIN],
        "GATEPOINT_PUBLIC_BASE_URL=http://localhost:3000\nGATEPOINT_WEB_APP_URL=http://localhost:5173\n",
      );
      assert.equal(env.get("GATEPOINT_PUBLIC_BASE_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_WEB_APP_URL"), `https://${DOMAIN}`);
    });
  });

  it("refuses an IP address, a URL, a port and a non-public name as the domain", () => {
    for (const bad of [
      "203.0.113.7",
      "[2001:db8::1]",
      "http://gatepoint.example.com",
      "https://gatepoint.example.com",
      "gatepoint.example.com:8443",
      "localhost",
      "gatepoint.local",
      "gatepoint",
      "gate_point.example.com",
      "gatepoint.example.com/x",
    ]) {
      withTempRoot((root) => {
        assert.throws(() => setup(root, ["--prod", "--domain", bad]), Error, bad);
        assert.equal(existsSync(path.join(root, ".env")), false, `${bad} left a .env behind`);
      });
    }
    assert.throws(() => parseDomain("http://gatepoint.example.com"), /http URL.*https only/);
    assert.throws(() => parseDomain("203.0.113.7"), /IP address/);
    assert.throws(() => parseDomain("[2001:db8::1]"), /IP address/);
    assert.equal(parseDomain(" Gatepoint.Example.COM "), DOMAIN);
    assert.equal(parseDomain("xn--gate-pnt-9ya.example.org"), "xn--gate-pnt-9ya.example.org");
  });

  it("--prod needs a domain, and --domain needs --prod", () => {
    withTempRoot((root) => {
      assert.throws(() => setup(root, ["--prod"]), /--prod needs the public hostname/);
      assert.throws(() => setup(root, ["--domain", DOMAIN]), /--domain is only for production/);
      assert.throws(() => setup(root, ["--prod", "--domain"]), /--domain needs a value/);
      assert.equal(existsSync(path.join(root, ".env")), false);
    });
  });

  it("an existing .env supplies the domain, and keeps values a person typed in", () => {
    withTempRoot((root) => {
      const { env } = setup(root, ["--prod"], `GATEPOINT_DOMAIN=${DOMAIN}\nGATEPOINT_GOOGLE_CLIENT_ID=typed-by-hand\n`);
      assert.equal(env.get("GATEPOINT_PUBLIC_BASE_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_GOOGLE_CLIENT_ID"), "typed-by-hand");
    });
  });

  it("--set still refuses secrets in prod mode", () => {
    withTempRoot((root) => {
      for (const name of ["GATEPOINT_POSTGRES_PASSWORD", "GATEPOINT_TUNNEL_TOKEN"]) {
        assert.throws(() => setup(root, ["--prod", "--domain", DOMAIN, "--set", `${name}=x`]), /is a secret/);
      }
    });
  });
});

describe("env.mjs --prod --check", () => {
  it("passes for a file the prod setup wrote (warnings aside), and names what is wrong otherwise", () => {
    withTempRoot((root) => {
      setup(root, ["--prod", "--domain", DOMAIN]);
      const { out } = setup(root, ["--prod", "--check"]);
      assert.match(out, /Production check passed\./);
      assert.match(out, /GATEPOINT_GOOGLE_CLIENT_ID \/ GATEPOINT_GOOGLE_CLIENT_SECRET are empty/);

      const file = path.join(root, ".env");
      const bad = readFileSync(file, "utf8")
        .replace("GATEPOINT_GOOGLE_SIGNIN_FAKE=false", "GATEPOINT_GOOGLE_SIGNIN_FAKE=true")
        .replace(/^GATEPOINT_VAULT_KEK_V1=.*$/m, "GATEPOINT_VAULT_KEK_V1=");
      writeFileSync(file, bad);
      assert.throws(
        () => setup(root, ["--prod", "--check"]),
        /GATEPOINT_GOOGLE_SIGNIN_FAKE=true is refused[\s\S]*GATEPOINT_VAULT_KEK_V1 is empty/,
      );
    });
  });

  it("a plain --check is unchanged: names only, no production verdict", () => {
    withTempRoot((root) => {
      const { out } = setup(root, ["--check"], "GATEPOINT_GOOGLE_SIGNIN_FAKE=true\n");
      assert.match(out, /GATEPOINT_GOOGLE_SIGNIN_FAKE: set/);
      assert.doesNotMatch(out, /production/i);
    });
  });

  it("checkProd flags a short vault key and a missing domain", () => {
    const { problems } = checkProd(new Map([["GATEPOINT_VAULT_KEK_V1", "c2hvcnQ="]]));
    assert.ok(problems.some((p) => p.startsWith("GATEPOINT_DOMAIN:")));
    assert.ok(problems.some((p) => /VAULT_KEK_V1 must be 32 random bytes/.test(p)));
    assert.deepEqual(Object.keys(prodUrls(DOMAIN)).length, 4);
  });
});

describe("docker-compose.prod.yml and deploy/Caddyfile", () => {
  const prod = read("docker-compose.prod.yml");
  /** The text of one top-level service block. */
  const service = (name) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)*)`, "m").exec(prod)?.[1] ?? "";

  it("publishes only Caddy's 80 and 443, and resets the base file's gateway and web ports", () => {
    assert.match(service("gateway"), /^ {4}ports: !reset \[\]$/m);
    assert.match(service("web"), /^ {4}ports: !reset \[\]$/m);
    assert.equal(service("postgres").includes("ports"), false);
    assert.equal(
      read("docker-compose.yml").match(/^ {4}ports:/gm)?.length,
      2,
      "the base file's published ports changed: update the overrides",
    );
    const published = [...service("caddy").matchAll(/- "(\d+):\d+(?:\/udp)?"/g)].map((m) => m[1]);
    assert.deepEqual(published, ["80", "443", "443"]);
  });

  it("pins Caddy and cloudflared to exact versions, with no :latest", () => {
    const images = [...prod.matchAll(/^\s+image: (\S+)$/gm)].map((m) => m[1]);
    assert.equal(images.length, 2);
    for (const image of images)
      assert.match(image, /:\d+\.\d+\.\d+(-alpine)?$/, `${image} is not pinned to an exact version`);
  });

  it("forces the production values, whatever .env says", () => {
    const gateway = service("gateway");
    for (const line of [
      /^ {6}CONNECTOR_MODE: real$/m,
      /^ {6}GOOGLE_SIGNIN_FAKE: "false"$/m,
      /^ {6}COOKIE_SECURE: "true"$/m,
      /^ {6}PUBLIC_BASE_URL: https:\/\/\$\{GATEPOINT_DOMAIN\}$/m,
      /^ {6}WEB_APP_URL: https:\/\/\$\{GATEPOINT_DOMAIN\}$/m,
      /^ {6}GOOGLE_REDIRECT_URI: https:\/\/\$\{GATEPOINT_DOMAIN\}\/v1\/connections\/google\/callback$/m,
      /^ {6}GOOGLE_SIGNIN_REDIRECT_URI: https:\/\/\$\{GATEPOINT_DOMAIN\}\/v1\/portal\/google\/callback$/m,
      /^ {6}SIGNUP_ALLOWED_EMAILS: \$\{GATEPOINT_SIGNUP_ALLOWED_EMAILS:-\}$/m,
    ]) {
      assert.match(gateway, line);
    }
    // These have no default, so compose refuses to start without them. (The gateway's own secrets come
    // from the gateway-data volume unless .env sets them: see the test below.)
    for (const name of ["GATEPOINT_POSTGRES_PASSWORD", "GATEPOINT_DOMAIN"]) {
      assert.match(prod, new RegExp(`\\$\\{${name}:\\?`), `${name} must be required`);
    }
    for (const name of ["postgres", "gateway", "web", "caddy", "cloudflared"]) {
      assert.match(service(name), /^ {4}restart: unless-stopped$/m, `${name} must restart`);
    }
  });

  it("keeps the certificates in a volume, and the tunnel alternative behind its own profile", () => {
    assert.match(service("caddy"), /^ {6}- caddy-data:\/data$/m);
    assert.match(prod, /^volumes:\n {2}caddy-data:/m);
    assert.match(service("cloudflared"), /^ {4}profiles: \["cloudflare-named"\]$/m);
    assert.equal(/profiles:/.test(service("caddy")), false, "Caddy must start by default");
  });

  it("Caddy proxies the domain to web:80 without buffering", () => {
    const caddyfile = read("deploy/Caddyfile");
    assert.match(caddyfile, /^\{\$GATEPOINT_DOMAIN\} \{$/m);
    assert.match(caddyfile, /reverse_proxy web:80 \{\s+flush_interval -1\s+\}/);
  });

  it("has no public default for the gateway's own secrets, which it keeps in the gateway-data volume", () => {
    const base = read("docker-compose.yml");
    // Empty unless .env sets them; the gateway then uses (or generates) the ones in /data/secrets.json.
    assert.match(base, /^ {6}ROOT_ADMIN_TOKEN: \$\{GATEPOINT_ROOT_ADMIN_TOKEN:-\}$/m);
    assert.match(base, /^ {6}VAULT_KEK_V1: \$\{GATEPOINT_VAULT_KEK_V1:-\}$/m);
    assert.doesNotMatch(prod, /^ {6}(ROOT_ADMIN_TOKEN|VAULT_KEK_V\d+|GW_CA_ED25519_PRIVATE_B64):/m);
    assert.match(base, /^ {6}- gateway-data:\/data$/m);
    assert.match(base, /^volumes:\n {2}postgres-data:\n {2}gateway-data:$/m);
    // A new named volume takes the owner of the image's /data, so the gateway's user can write to it.
    assert.match(read("gateway/Dockerfile"), /^RUN mkdir -p \/data && chown node:node \/data/m);
  });

  it("runs the gateway without WebAssembly tier-up, whose recompile of the SQL parser needs ~500 MB", () => {
    assert.match(read("gateway/Dockerfile"), /^CMD \[.*exec tsx --liftoff-only dist\/server\.js"\]$/m);
  });

  it("the base file's TRUST_PROXY covers the compose network Caddy is on", () => {
    assert.match(read("docker-compose.yml"), /TRUST_PROXY: "loopback, linklocal, uniquelocal"/);
  });
});

describe("deploy/fly: Gatepoint on Fly.io", () => {
  const flyConfig = (app) => parseToml(read(`deploy/fly/${app}/fly.toml`));
  const gateway = flyConfig("gateway");
  const web = flyConfig("web");
  const SECRET_NAMES = [
    "DATABASE_URL",
    "DATABASE_LISTEN_URL",
    "ROOT_ADMIN_TOKEN",
    "VAULT_KEK_V1",
    "GW_CA_ED25519_PRIVATE_B64",
    "OPENAI_API_KEY",
  ];

  /**
   * Throws unless every way into the gateway keeps a machine running: Fly's proxy only counts incoming
   * connections, so auto-stop would stop a gateway in the middle of a held approval, with its sweepers
   * and its Postgres LISTEN connection.
   */
  function assertAlwaysOn(config) {
    const services = [...(config.services ?? []), ...(config.http_service ? [config.http_service] : [])];
    assert.ok(services.length > 0, "the gateway has no service");
    for (const service of services) {
      assert.ok(
        service.auto_stop_machines === false || service.auto_stop_machines === "off",
        `auto_stop_machines is ${JSON.stringify(service.auto_stop_machines)}: the gateway must never be stopped`,
      );
      assert.ok((service.min_machines_running ?? 0) >= 1, "min_machines_running must be at least 1");
    }
  }

  /** What the nginx image's entrypoint does with a template: envsubst over the variables the filter matches. */
  function renderTemplate(template, env, filter) {
    return template.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, braced, bare) => {
      const name = braced ?? bare;
      return new RegExp(filter).test(name) && name in env ? env[name] : whole;
    });
  }

  /** The ENV values the web image sets (web-ui/Dockerfile's runtime stage). */
  function webImageEnv() {
    const dockerfile = read("web-ui/Dockerfile").replace(/\\\n\s*/g, " ");
    const runtime = dockerfile.slice(dockerfile.lastIndexOf("FROM nginx"));
    return Object.fromEntries(
      [...runtime.matchAll(/^ENV (.+)$/gm)].flatMap((m) => [...m[1].matchAll(/(\w+)=(\S+)/g)].map((p) => [p[1], p[2]])),
    );
  }

  it("builds each app from its own Dockerfile, with the repository root as the build context", () => {
    // flyctl resolves [build] dockerfile relative to fly.toml; the context is the directory given to deploy.
    assert.equal(
      path.resolve(ROOT, "deploy/fly/gateway", gateway.build.dockerfile),
      path.join(ROOT, "gateway/Dockerfile"),
    );
    assert.equal(path.resolve(ROOT, "deploy/fly/web", web.build.dockerfile), path.join(ROOT, "web-ui/Dockerfile"));
    // "/" makes the browser call the API on the web app's own origin, which nginx proxies.
    assert.equal(web.build.args.VITE_API_URL, "/");
    assert.equal(gateway.primary_region, web.primary_region, "keep both apps in one region");
  });

  it("gateway: migrations run as the release command, before any machine is updated", () => {
    assert.equal(gateway.deploy.release_command, "prisma migrate deploy");
  });

  it("gateway: always on, with one machine running at least", () => {
    assertAlwaysOn(gateway);
  });

  it("the always-on check refuses a gateway Fly may stop or scale to zero", () => {
    const withService = (overrides) => ({
      services: [{ ...gateway.services[0], ...overrides }],
    });
    for (const autoStop of [true, "stop", "suspend", undefined]) {
      assert.throws(() => assertAlwaysOn(withService({ auto_stop_machines: autoStop })), /auto_stop_machines/);
    }
    assert.throws(() => assertAlwaysOn(withService({ min_machines_running: 0 })), /min_machines_running/);
    assert.throws(
      () => assertAlwaysOn({ ...gateway, http_service: { auto_stop_machines: true, min_machines_running: 1 } }),
      /auto_stop_machines/,
    );
    assert.throws(() => assertAlwaysOn({}), /no service/);
  });

  it("gateway: health-checked on /readyz, which also checks the database", () => {
    const [check] = gateway.services[0].http_checks;
    assert.equal(check.path, "/readyz");
    assert.equal(gateway.services[0].http_checks.length, 1);
  });

  it("gateway: one raw TCP service, so Fly's proxy leaves nginx's forwarding headers alone", () => {
    assert.equal(gateway.http_service, undefined, "an http_service would rewrite X-Forwarded-*");
    assert.equal(gateway.services.length, 1);
    const [service] = gateway.services;
    assert.equal(service.protocol, "tcp");
    assert.equal(service.internal_port, Number(gateway.env.PORT));
    assert.deepEqual(
      service.ports.map((p) => p.handlers ?? []),
      [[]],
      "no handlers: TLS and HTTP handlers belong to the web app",
    );
  });

  it("gateway: keeps /data on a volume, and waits out the gateway's own shutdown timeout", () => {
    assert.equal(gateway.mounts.destination, "/data");
    assert.match(gateway.mounts.source, /^[a-z0-9_]+$/);
    assert.equal(gateway.kill_signal, "SIGTERM");
    assert.ok(Number.parseInt(gateway.kill_timeout, 10) > 10, "kill_timeout must exceed SHUTDOWN_TIMEOUT_MS (10 s)");
  });

  it("gateway: forces the production values, derives every URL from one https origin, and holds no secret", () => {
    const env = gateway.env;
    assert.equal(env.CONNECTOR_MODE, "real");
    assert.equal(env.DEMO_MODE, "false");
    assert.equal(env.GOOGLE_SIGNIN_FAKE, "false");
    assert.equal(env.COOKIE_SECURE, "true");
    assert.equal(env.TRUST_PROXY, "loopback, linklocal, uniquelocal");
    const origin = new URL(env.PUBLIC_BASE_URL);
    assert.equal(origin.protocol, "https:");
    assert.equal(origin.href, `${origin.origin}/`, "PUBLIC_BASE_URL is an origin, with no path");
    assert.equal(env.WEB_APP_URL, origin.origin);
    assert.equal(env.CORS_ORIGINS, origin.origin);
    assert.equal(env.GOOGLE_REDIRECT_URI, `${origin.origin}/v1/connections/google/callback`);
    assert.equal(env.GOOGLE_SIGNIN_REDIRECT_URI, `${origin.origin}/v1/portal/google/callback`);
    for (const name of SECRET_NAMES) assert.equal(name in env, false, `${name} belongs in fly secrets`);
    // An explicit GATEPOINT_DATA_DIR skips the mount check, so a missing volume would lose the secrets.
    assert.equal("GATEPOINT_DATA_DIR" in env, false);
  });

  it("web: the public app, on https, proxying to the gateway app's Flycast address and service port", () => {
    assert.equal(web.http_service.internal_port, 80);
    assert.equal(web.http_service.force_https, true);
    assert.equal(web.mounts, undefined);
    assert.equal(
      web.env.GATEPOINT_GATEWAY_UPSTREAM,
      `${gateway.app}.flycast:${gateway.services[0].ports[0].port}`,
      "rename both apps together",
    );
    for (const name of SECRET_NAMES) assert.equal(name in web.env, false);
  });

  it("nginx renders the compose upstream by default and the Fly upstream when the app sets it", () => {
    const template = read("web-ui/nginx.conf.template");
    const image = webImageEnv();
    assert.equal(image.GATEPOINT_GATEWAY_UPSTREAM, "gateway:3000", "compose's gateway service stays the default");
    assert.equal(image.NGINX_ENVSUBST_FILTER, "^GATEPOINT_");
    assert.match(
      read("web-ui/Dockerfile"),
      /^COPY web-ui\/nginx\.conf\.template \/etc\/nginx\/templates\/default\.conf\.template$/m,
    );

    const env = { HOSTNAME: "machine", HOME: "/root", ...image };
    const compose = renderTemplate(template, env, image.NGINX_ENVSUBST_FILTER);
    const fly = renderTemplate(
      template,
      { ...env, GATEPOINT_GATEWAY_UPSTREAM: web.env.GATEPOINT_GATEWAY_UPSTREAM },
      image.NGINX_ENVSUBST_FILTER,
    );
    assert.match(compose, /upstream gatepoint_gateway \{\n\s+server gateway:3000;/);
    assert.match(web.env.GATEPOINT_GATEWAY_UPSTREAM, /^[a-z0-9-]+\.flycast:3000$/);
    assert.ok(
      fly.includes(`upstream gatepoint_gateway {\n    server ${web.env.GATEPOINT_GATEWAY_UPSTREAM};`),
      "the Fly render points nginx at the gateway's Flycast name",
    );
    for (const rendered of [compose, fly]) {
      assert.doesNotMatch(rendered, /\$\{?GATEPOINT_/, "a GATEPOINT_ variable was left unrendered");
      // nginx's own variables are not environment variables and must survive envsubst.
      for (const own of ["$host", "$scheme", "$proxy_add_x_forwarded_for", "$http_x_root_admin_token", "$uri"]) {
        assert.ok(rendered.includes(own), `${own} was substituted`);
      }
    }
    // The only thing the template substitutes is the upstream; the rest of the proxy is the same everywhere.
    assert.deepEqual(
      [...new Set([...template.matchAll(/\$\{?(GATEPOINT_\w+)/g)].map((m) => m[1]))],
      ["GATEPOINT_GATEWAY_UPSTREAM"],
    );
    const upstreamLine = /(upstream gatepoint_gateway \{\n\s+server )[^;]+;/;
    assert.equal(compose.replace(upstreamLine, "$1X;"), fly.replace(upstreamLine, "$1X;"));
  });

  it("compose builds the same web image and leaves the upstream at its default", () => {
    const base = read("docker-compose.yml");
    assert.doesNotMatch(base, /GATEPOINT_GATEWAY_UPSTREAM/);
    assert.doesNotMatch(read("docker-compose.prod.yml"), /GATEPOINT_GATEWAY_UPSTREAM/);
    assert.match(base, /^ {2}gateway:\n/m, "the default upstream names the compose service `gateway`");
    assert.match(base, /^ {6}PORT: "3000"$/m);
  });

  it("docs/deploy-fly.md lists the callback of every provider the gateway connects, and the MCP URL", () => {
    const guide = read("docs/deploy-fly.md");
    const routes = read("gateway/src/routes/routeTable.test.ts");
    const callbacks = [
      ...new Set(
        [...routes.matchAll(/GET (\/v1\/(?:connections\/[a-z]+|portal\/google|dashboard\/slack)\/callback) /g)].map(
          (m) => m[1],
        ),
      ),
    ];
    assert.ok(callbacks.length >= 11, `expected every provider's callback, found ${callbacks.join(", ")}`);
    const missing = callbacks.filter((callback) => !guide.includes(`https://gatepoint.example.com${callback}`));
    assert.deepEqual(missing, [], `docs/deploy-fly.md does not list ${missing.join(", ")}`);
    assert.ok(guide.includes("https://gatepoint.example.com/mcp"));
    for (const command of ["--config deploy/fly/gateway/fly.toml", "--config deploy/fly/web/fly.toml"]) {
      assert.ok(guide.includes(command), `the guide never deploys with ${command}`);
    }
  });

  it("docs/deploy-fly.md has SIGNUP_ALLOWED_EMAILS set before the first deploy", () => {
    const guide = read("docs/deploy-fly.md");
    const allowList = guide.indexOf("SIGNUP_ALLOWED_EMAILS=");
    const firstDeploy = guide.indexOf("fly deploy . --config deploy/fly/gateway/fly.toml");
    assert.ok(allowList !== -1 && firstDeploy !== -1 && allowList < firstDeploy);
  });
});

describe("deploy/fly: the staging apps", () => {
  // Plain objects, so deepEqual compares values and not the TOML parser's object prototypes.
  const flyConfig = (app) => JSON.parse(JSON.stringify(parseToml(read(`deploy/fly/${app}/fly.toml`))));
  const gateway = flyConfig("gateway");
  const web = flyConfig("web");
  const stagingGateway = flyConfig("staging-gateway");
  const stagingWeb = flyConfig("staging-web");
  const stagingOrigin = `https://${stagingWeb.app}.fly.dev`;
  const workflow = read(".github/workflows/deploy-staging.yml");
  // The web app stops when idle and starts on the next request (nginx starts in under a second).
  const autoStop = { auto_stop_machines: "stop", auto_start_machines: true, min_machines_running: 0 };

  it("never shares an app with production", () => {
    const names = [gateway.app, web.app, stagingGateway.app, stagingWeb.app];
    assert.equal(new Set(names).size, 4, names.join(", "));
  });

  it("the staging gateway is production's, except its name, its fly.dev origin, its memory and no volume", () => {
    const productionOrigin = new URL(gateway.env.PUBLIC_BASE_URL).origin;
    const expected = structuredClone(gateway);
    expected.app = stagingGateway.app;
    for (const [name, value] of Object.entries(expected.env)) {
      expected.env[name] = value.replaceAll(productionOrigin, stagingOrigin);
    }
    expected.vm = expected.vm.map((vm) => ({ ...vm, memory: "512mb" }));
    delete expected.mounts;
    assert.deepEqual(stagingGateway, expected);
    assert.equal(stagingGateway.env.PUBLIC_BASE_URL, stagingOrigin);
  });

  it("the staging web app is production's, except its name, its upstream and auto-stop", () => {
    const expected = structuredClone(web);
    expected.app = stagingWeb.app;
    expected.env.GATEPOINT_GATEWAY_UPSTREAM = `${stagingGateway.app}.flycast:${stagingGateway.services[0].ports[0].port}`;
    expected.http_service = { ...expected.http_service, ...autoStop };
    assert.deepEqual(stagingWeb, expected);
  });

  it("the workflow deploys the gateway, then the web app, and checks the staging URL", () => {
    const gatewayDeploy = workflow.indexOf(
      "--config deploy/fly/staging-gateway/fly.toml --remote-only --no-public-ips --ha=false",
    );
    const webDeploy = workflow.indexOf("--config deploy/fly/staging-web/fly.toml --remote-only --ha=false");
    assert.ok(gatewayDeploy !== -1 && webDeploy !== -1 && gatewayDeploy < webDeploy);
    assert.match(workflow, /^ {2}workflow_dispatch:$/m);
    assert.match(workflow, /^ {2}group: staging$/m);
    assert.ok(workflow.includes(`STAGING_URL: ${stagingOrigin}\n`));
    assert.ok(workflow.includes(`url: ${stagingOrigin}\n`));
    assert.doesNotMatch(workflow, /deploy\/fly\/(gateway|web)\//, "staging never deploys the production configs");
  });

  it("the workflow builds any branch with its own deploy files, so a branch without them still deploys", () => {
    assert.match(workflow, /^ {6}branch:\n {8}description: .+\n {8}required: false\n {8}type: string$/m);
    assert.ok(workflow.includes("ref: ${{ inputs.branch || github.ref }}"), "checks out the branch typed in");
    assert.ok(workflow.includes("ref: ${{ github.sha }}"), "the deploy files come from the workflow's own commit");
    const kit = workflow.slice(workflow.indexOf("sparse-checkout: |"), workflow.indexOf("sparse-checkout-cone-mode"));
    // Everything the staging configs build from, and everything the web image takes from web-ui/ besides the app.
    const dockerfile = read("web-ui/Dockerfile");
    const webFiles = [...dockerfile.matchAll(/^COPY (web-ui\/\S+) /gm)]
      .map((m) => m[1].replace(/\/$/, ""))
      .filter((file) => file !== "web-ui" && file !== "web-ui/package.json");
    assert.ok(webFiles.length >= 2, `found ${webFiles.join(", ")}`);
    for (const needed of [
      "deploy/fly/staging-gateway",
      "deploy/fly/staging-web",
      "web-ui/Dockerfile",
      "web-ui/public/llms.txt",
      ...webFiles.map((file) => file.replace(/\/[^/]+\.sh$/, "")),
    ]) {
      assert.match(
        kit,
        new RegExp(`^ {12}${needed.replaceAll(".", "\\.")}$`, "m"),
        `${needed} is not in the deploy files`,
      );
    }
    // Fly's health check on the web app fetches it, and the password gate must leave it open.
    assert.equal(stagingWeb.http_service.checks[0].path, "/llms.txt");
  });

  it("the password gate covers the web UI and /v1, and leaves out what MCP clients and health checks call", () => {
    const template = read("web-ui/nginx.conf.template");
    const exempt = Object.fromEntries(
      [...template.matchAll(/^ {4}location ([^{\n]+) \{\n([\s\S]*?)^ {4}\}/gm)].map((m) => [
        m[1].trim(),
        m[2].includes("auth_basic off;"),
      ]),
    );
    assert.deepEqual(exempt, {
      "/v1/": false,
      "= /mcp": true,
      "/.well-known/oauth-": true,
      "~ ^/(authorize|token|register|revoke)$": true,
      "~ ^/(health|healthz|readyz)$": true,
      "= /setup.md": true,
      "= /llms.txt": true,
      "/": false,
    });
    // Fly's check and the workflow's smoke check must get through without the password.
    assert.equal(stagingWeb.http_service.checks[0].path, "/llms.txt");
    assert.ok(workflow.includes('"$STAGING_URL/readyz"'));
    assert.match(
      read("web-ui/Dockerfile"),
      /^COPY web-ui\/docker-entrypoint\.d\/40-gatepoint-site-password\.sh \/docker-entrypoint\.d\/$/m,
    );
    assert.equal("GATEPOINT_SITE_PASSWORD" in stagingWeb.env, false, "the password is a Fly secret");
    assert.equal("GATEPOINT_SITE_PASSWORD" in web.env, false, "production has no password gate");
  });
});
