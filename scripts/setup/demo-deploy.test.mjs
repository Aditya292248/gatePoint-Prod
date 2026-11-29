// Keeps the hosted demo's packaging honest: env.mjs --demo writes a demo .env (simulated mailbox, demo
// mode, one origin, no Google) and refuses anything unsafe, production still refuses demo mode, and
// docker-compose.demo.yml forces the demo's values on top of the production override. CI also validates
// the merged compose files with `docker compose config` (.github/workflows/ci.yml).
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GENERATED_SECRETS, PROD_GENERATED_SECRETS, checkDemo, parseEnv, run } from "./env.mjs";
import { ROOT } from "./paths.mjs";

const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const ALL_SECRETS = Object.keys({ ...GENERATED_SECRETS, ...PROD_GENERATED_SECRETS });
const DOMAIN = "demo.example.com";

function withTempRoot(fn) {
  const root = mkdtempSync(path.join(tmpdir(), "gatepoint-demo-"));
  try {
    copyFileSync(path.join(ROOT, ".env.example"), path.join(root, ".env.example"));
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function setup(root, argv, existing) {
  if (existing !== undefined) writeFileSync(path.join(root, ".env"), existing);
  const lines = [];
  run({ root, argv, log: (line) => lines.push(line) });
  const file = path.join(root, ".env");
  return { out: lines.join("\n"), env: existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : null };
}

describe("env.mjs --demo", () => {
  it("writes the demo's values: one https origin, simulated mailbox, demo mode, no Google; secrets never printed", () => {
    withTempRoot((root) => {
      const { out, env } = setup(root, ["--demo", "--domain", DOMAIN]);
      assert.equal(env.get("GATEPOINT_DOMAIN"), DOMAIN);
      assert.equal(env.get("GATEPOINT_PUBLIC_BASE_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_WEB_APP_URL"), `https://${DOMAIN}`);
      assert.equal(env.get("GATEPOINT_CONNECTOR_MODE"), "fake");
      assert.equal(env.get("GATEPOINT_DEMO_MODE"), "true");
      assert.equal(env.get("GATEPOINT_GOOGLE_SIGNIN_FAKE"), "false");
      assert.equal(env.get("GATEPOINT_GOOGLE_CLIENT_ID") ?? "", "");
      assert.doesNotMatch(out, /Register both at Google/);
      assert.match(out, /docker-compose\.demo\.yml/);
      for (const name of ALL_SECRETS) {
        const value = env.get(name);
        assert.ok(value && value.length >= 32, `${name} was not generated`);
        assert.equal(out.includes(value), false, `${name} was printed`);
      }
      const check = setup(root, ["--demo", "--check"]);
      assert.match(check.out, /Hosted demo check passed/);
    });
  });

  for (const [what, line, pattern] of [
    ["real connectors", "GATEPOINT_CONNECTOR_MODE=real", /GATEPOINT_CONNECTOR_MODE must be fake/],
    ["demo mode switched off", "GATEPOINT_DEMO_MODE=false", /GATEPOINT_DEMO_MODE must be true/],
    [
      "the shared fake sign-in",
      "GATEPOINT_GOOGLE_SIGNIN_FAKE=true",
      /GOOGLE_SIGNIN_FAKE=true is refused for the hosted demo/,
    ],
    [
      "a Google client",
      "GATEPOINT_GOOGLE_CLIENT_ID=123.apps.googleusercontent.com",
      /GATEPOINT_GOOGLE_CLIENT_ID is set: the hosted demo never uses Google/,
    ],
  ]) {
    it(`refuses ${what} from an existing .env and writes nothing`, () => {
      withTempRoot((root) => {
        const existing = `${line}\n`;
        assert.throws(() => setup(root, ["--demo", "--domain", DOMAIN], existing), pattern);
        assert.equal(readFileSync(path.join(root, ".env"), "utf8"), existing);
      });
    });
  }

  it("refuses a second origin for the web UI (the derived URL replaces a stale one, a --set one is refused)", () => {
    withTempRoot((root) => {
      assert.throws(
        () => setup(root, ["--demo", "--domain", DOMAIN, "--set", "GATEPOINT_WEB_APP_URL=https://ui.example.com"]),
        /GATEPOINT_WEB_APP_URL is not https:\/\/demo\.example\.com/,
      );
      assert.equal(existsSync(path.join(root, ".env")), false);
      const { env } = setup(root, ["--demo", "--domain", DOMAIN], "GATEPOINT_WEB_APP_URL=http://localhost:5173\n");
      assert.equal(env.get("GATEPOINT_WEB_APP_URL"), `https://${DOMAIN}`);
    });
  });

  it("--demo --check names what is wrong with a file that is not a demo .env", () => {
    withTempRoot((root) => {
      setup(root, ["--prod", "--domain", "gatepoint.example.com"]);
      assert.throws(
        () => setup(root, ["--demo", "--check"]),
        /Not ready for the hosted demo:[\s\S]*CONNECTOR_MODE must be fake/,
      );
    });
  });

  it("warns that a sign-up allow-list is ignored, since invitations are the only way in", () => {
    const { warnings } = checkDemo(new Map([["GATEPOINT_SIGNUP_ALLOWED_EMAILS", "a@b.co"]]));
    assert.ok(warnings.some((warning) => /ignored by the hosted demo/.test(warning)));
  });

  it("--prod and --demo cannot be combined, and --domain still needs one of them", () => {
    withTempRoot((root) => {
      assert.throws(() => setup(root, ["--prod", "--demo", "--domain", DOMAIN]), /separate deployments/);
      assert.throws(() => setup(root, ["--domain", DOMAIN]), /--domain is only for production/);
    });
  });
});

describe("production refuses the demo", () => {
  it("env.mjs --prod refuses GATEPOINT_DEMO_MODE=true and writes nothing", () => {
    withTempRoot((root) => {
      const existing = "GATEPOINT_DEMO_MODE=true\n";
      assert.throws(
        () => setup(root, ["--prod", "--domain", "gatepoint.example.com"], existing),
        /GATEPOINT_DEMO_MODE=true is the invitation-only hosted demo, not production/,
      );
      assert.equal(readFileSync(path.join(root, ".env"), "utf8"), existing);
    });
  });

  it("docker-compose.prod.yml forces real connectors and DEMO_MODE=false", () => {
    const prod = read("docker-compose.prod.yml");
    assert.match(prod, /^ {6}CONNECTOR_MODE: real$/m);
    assert.match(prod, /^ {6}DEMO_MODE: "false"$/m);
  });
});

describe("docker-compose.demo.yml", () => {
  const demo = read("docker-compose.demo.yml");

  it("is its own compose project, so its own database volume", () => {
    assert.match(demo, /^name: gatepoint-demo$/m);
  });

  it("forces the demo's values on the gateway, whatever .env says", () => {
    for (const line of [
      /^ {6}CONNECTOR_MODE: fake$/m,
      /^ {6}DEMO_MODE: "true"$/m,
      /^ {6}GOOGLE_SIGNIN_FAKE: "false"$/m,
      /^ {6}GOOGLE_CLIENT_ID: ""$/m,
      /^ {6}GOOGLE_CLIENT_SECRET: ""$/m,
    ]) {
      assert.match(demo, line);
    }
  });

  it("changes nothing else: no ports, images or URLs of its own (the production override provides them)", () => {
    assert.doesNotMatch(demo, /^\s+ports:/m);
    assert.doesNotMatch(demo, /^\s+image:/m);
    assert.doesNotMatch(demo, /PUBLIC_BASE_URL|WEB_APP_URL|COOKIE_SECURE/);
    assert.deepEqual(
      [...demo.matchAll(/^ {2}(\w+):$/gm)].map((match) => match[1]),
      ["gateway"],
    );
  });
});
