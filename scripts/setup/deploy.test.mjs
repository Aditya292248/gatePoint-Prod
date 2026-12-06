// Keeps production packaging honest: env.mjs --prod refuses what must never run on a public server and
// never prints a secret, and docker-compose.prod.yml / deploy/Caddyfile keep their promises (one public
// entry point, forced production values, a pinned Caddy). CI also validates the merged compose files
// with `docker compose config` (.github/workflows/ci.yml).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GENERATED_SECRETS, PROD_GENERATED_SECRETS, checkProd, parseDomain, parseEnv, prodUrls, run } from "./env.mjs";
import { ROOT } from "./paths.mjs";

const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const ALL_SECRETS = Object.keys({ ...GENERATED_SECRETS, ...PROD_GENERATED_SECRETS });
const DOMAIN = "gatepoint.example.com";

function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "gatepoint-prod-"));
  try {
    copyFileSync(path.join(ROOT, ".env.example"), path.join(root, ".env.example"));
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Runs env.mjs in a temp root; returns what it logged and the .env it wrote (or null). */
function setup(root, argv, existing) {
  if (existing !== undefined) writeFileSync(path.join(root, ".env"), existing);
  const lines = [];
  run({ root, argv, log: (line) => lines.push(line) });
  const file = path.join(root, ".env");
  return { out: lines.join("\n"), env: existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : null };
}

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

  it("the base file's TRUST_PROXY covers the compose network Caddy is on", () => {
    assert.match(read("docker-compose.yml"), /TRUST_PROXY: "loopback, linklocal, uniquelocal"/);
  });
});
