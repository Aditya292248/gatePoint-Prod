// Keeps a clean checkout startable the way the README says:
// - the gateway's dev and demo scripts build the workspace packages it imports first (their
//   package.json points at dist/, which a fresh clone does not have: ERR_MODULE_NOT_FOUND);
// - its start script runs the compiled output with tsx, as the Docker image does (tsc emits
//   extensionless ESM imports that plain `node` cannot resolve);
// - the README's quickstart runs the setup helpers in the order that works, and its commands
//   also work in Windows PowerShell 5.1 (no `&&`, `export` or `$(...)`).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const gateway = JSON.parse(read("gateway/package.json"));
const readme = read("README.md").replace(/\r\n/g, "\n");

/** The gateway's own workspace dependencies (workspace:*), which resolve to their dist/. */
const workspaceDeps = Object.entries(gateway.dependencies ?? {})
  .filter(([, version]) => String(version).startsWith("workspace:"))
  .map(([name]) => name);

/** The fenced code blocks of a Markdown section, by its heading text. */
function codeBlocks(markdown, heading) {
  const start = markdown.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `README has no "${heading.trim()}" heading`);
  const level = heading.match(/^#+/)[0].length;
  const rest = markdown.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  const section = next === -1 ? rest : rest.slice(0, next);
  return [...section.matchAll(/```[\w-]*\n([\s\S]*?)```/g)].map((match) => match[1]);
}

describe("clean-checkout startup", () => {
  it("the gateway depends on workspace packages that must be built before it runs from source", () => {
    assert.deepEqual(workspaceDeps.sort(), ["@gatepoint/connectors", "@gatepoint/policy"]);
  });

  for (const script of ["dev", "demo"]) {
    it(`gateway "${script}" builds those packages before running`, () => {
      const command = gateway.scripts[script];
      const build = command.indexOf('--filter "@gatepoint/gateway^..." build');
      assert.notEqual(build, -1, `"${script}" (${command}) does not build the gateway's workspace dependencies`);
      assert.ok(build < command.indexOf("tsx "), `"${script}" builds them after starting tsx`);
    });
  }

  it("README step 1 (copy .env.example, generate-admin-token.js) fills every key the gateway refuses to start without", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "gp-startup-"));
    try {
      mkdirSync(path.join(dir, "scripts"));
      copyFileSync(path.join(ROOT, "gateway/scripts/generate-admin-token.js"), path.join(dir, "scripts/generate.mjs"));
      copyFileSync(path.join(ROOT, "gateway/.env.example"), path.join(dir, ".env"));
      const run = spawnSync(process.execPath, [path.join(dir, "scripts/generate.mjs")], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      const env = Object.fromEntries(
        readFileSync(path.join(dir, ".env"), "utf8")
          .split(/\r?\n/)
          .filter((line) => /^[A-Z0-9_]+=/.test(line))
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
      );
      assert.ok(env.ROOT_ADMIN_TOKEN?.length >= 32, "ROOT_ADMIN_TOKEN");
      assert.equal(Buffer.from(env.VAULT_KEK_V1 ?? "", "base64").length, 32, "VAULT_KEK_V1 is 32 bytes, base64");
      assert.ok(env.OPENAI_API_KEY, "OPENAI_API_KEY has a value");
      // The vault key is a secret like the token: it never goes to the terminal.
      assert.ok(!run.stdout.includes(env.VAULT_KEK_V1), "the vault key is not printed");
      // Running it again keeps the vault key: a new one would make stored credentials unreadable.
      const again = spawnSync(process.execPath, [path.join(dir, "scripts/generate.mjs")], { encoding: "utf8" });
      assert.equal(again.status, 0, again.stderr);
      assert.match(
        readFileSync(path.join(dir, ".env"), "utf8"),
        new RegExp(`^VAULT_KEK_V1=${env.VAULT_KEK_V1.replace(/[+/]/g, "\\$&")}$`, "m"),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("gateway start runs the compiled server with tsx, as the Docker image does", () => {
    assert.equal(gateway.scripts.start, "tsx dist/server.js");
    assert.match(read("gateway/Dockerfile"), /exec tsx dist\/server\.js/);
    assert.ok(gateway.dependencies.tsx || gateway.devDependencies?.tsx, "tsx is installed with the gateway");
  });
});

describe("README quickstart", () => {
  const quickstart = codeBlocks(readme, "## Quickstart").join("\n");

  it("runs install, preflight, env, compose and the demo seed in that order", () => {
    const steps = [
      "pnpm install",
      "node scripts/setup/preflight.mjs",
      "node scripts/setup/env.mjs",
      "docker compose up",
      "node scripts/setup/demo.mjs",
    ];
    let from = 0;
    for (const step of steps) {
      const at = quickstart.indexOf(step, from);
      assert.notEqual(at, -1, `the quickstart does not run "${step}" after the steps before it`);
      from = at + step.length;
    }
  });

  it("uses no shell syntax Windows PowerShell 5.1 lacks, anywhere in the README", () => {
    const blocks = [...readme.matchAll(/```(bash|sh|powershell|text)?\n([\s\S]*?)```/g)].map((match) => match[2]);
    for (const block of blocks) {
      for (const line of block.split("\n")) {
        assert.doesNotMatch(line, /&&|^\s*export |\$\(/, `not PowerShell 5.1 compatible: ${line.trim()}`);
      }
    }
  });
});
