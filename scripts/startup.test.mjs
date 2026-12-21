// Keeps a clean checkout startable the way the README says:
// - the gateway's dev and demo scripts build the workspace packages it imports first (their
//   package.json points at dist/, which a fresh clone does not have: ERR_MODULE_NOT_FOUND), and
//   show that build's errors;
// - its start script runs the compiled output with tsx, as the Docker image does (tsc emits
//   extensionless ESM imports that plain `node` cannot resolve);
// - the README's quickstart runs the setup helpers in the order that works, and its commands
//   also work in Windows PowerShell 5.1 (no `&&`, `export` or `$(...)`);
// - the README and the agent setup guide say what the helpers actually do.
// CI's "clean checkout starts" job (ci.yml) also starts the gateway from a clean checkout.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { GENERATED_SECRETS, parseSetArgs } from "./setup/env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const gateway = JSON.parse(read("gateway/package.json"));
const readme = read("README.md");
const guide = read("docs/setup/AGENT_SETUP.md");
const FENCE = "```";

/** The gateway's own workspace dependencies (workspace:*), which resolve to their dist/. */
const workspaceDeps = Object.entries(gateway.dependencies ?? {})
  .filter(([, version]) => String(version).startsWith("workspace:"))
  .map(([name]) => name);

/**
 * Every fenced code block, with its language, found by scanning lines: an opening fence of any
 * language (mermaid, text, ...) pairs with the next bare closing fence, also inside list items.
 */
export function fences(markdown) {
  const blocks = [];
  let open = null;
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(FENCE)) {
      if (open) open.lines.push(line);
      continue;
    }
    const lang = trimmed.slice(FENCE.length).trim();
    if (open && lang === "") {
      blocks.push({ lang: open.lang, body: open.lines.join("\n") });
      open = null;
    } else if (!open) {
      open = { lang, lines: [] };
    } else {
      open.lines.push(line);
    }
  }
  return blocks;
}

/** The fenced code blocks of a Markdown section, by its heading text. */
function codeBlocks(markdown, heading) {
  const start = markdown.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `README has no "${heading.trim()}" heading`);
  const level = heading.match(/^#+/)[0].length;
  const rest = markdown.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  const section = next === -1 ? rest : rest.slice(0, next);
  return fences(section).map((block) => block.body);
}

describe("clean-checkout startup", () => {
  it("the gateway depends on workspace packages that must be built before it runs from source", () => {
    assert.deepEqual(workspaceDeps.sort(), ["@gatepoint/connectors", "@gatepoint/policy"]);
  });

  for (const script of ["dev", "demo"]) {
    it(`gateway "${script}" builds those packages before running, and shows that build's errors`, () => {
      const command = gateway.scripts[script];
      const build = command.indexOf('--filter "@gatepoint/gateway^..." build');
      assert.notEqual(build, -1, `"${script}" (${command}) does not build the gateway's workspace dependencies`);
      assert.ok(build < command.indexOf("tsx "), `"${script}" builds them after starting tsx`);
      assert.ok(!command.includes("--silent"), `"${script}" hides the dependency build's output`);
    });
  }

  it("README step 1 (copy .env.example, generate-admin-token.js) leaves only DATABASE_URL of the required keys to set", () => {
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
      // gateway/src/config.ts refuses to start without DATABASE_URL and ROOT_ADMIN_TOKEN, and without VAULT_KEK_V1
      // when VAULT_KEK_CURRENT_VERSION is set, as .env.example sets it. The database URL is the user's own.
      assert.deepEqual(
        ["DATABASE_URL", "ROOT_ADMIN_TOKEN", "VAULT_KEK_V1"].filter((name) => !env[name]),
        ["DATABASE_URL"],
      );
      // Unlike the root token, which the script shows once, the vault key never goes to the terminal.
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

  it("finds every code block, also after a mermaid diagram and inside list items", () => {
    const sample = [
      `${FENCE}mermaid`,
      "graph",
      FENCE,
      "",
      "1. Step:",
      "",
      `   ${FENCE}bash`,
      "   export X=1",
      `   ${FENCE}`,
      "",
    ].join("\n");
    assert.deepEqual(fences(sample), [
      { lang: "mermaid", body: "graph" },
      { lang: "bash", body: "   export X=1" },
    ]);
  });

  it("uses no shell syntax Windows PowerShell 5.1 lacks, anywhere in the README", () => {
    const shell = fences(readme).filter((block) => ["", "bash", "sh", "powershell", "text"].includes(block.lang));
    assert.ok(shell.length > 10, "the README's shell blocks were found");
    for (const block of shell) {
      for (const line of block.body.split("\n")) {
        assert.doesNotMatch(line, /&&|^\s*export |\$\(/, `not PowerShell 5.1 compatible: ${line.trim()}`);
      }
    }
  });
});

describe("README and the agent setup guide match the helpers", () => {
  it("never tell anyone to pass a secret to env.mjs --set, which refuses secrets", () => {
    for (const text of [readme, guide]) {
      for (const match of text.matchAll(
        /env\.mjs((?:\s+--set\s+"?GATEPOINT_[A-Z0-9_]+=[^`"\n]*?"?(?=\s+--set|[`\n]|$))+)/g,
      )) {
        const pairs = match[1].split(/\s+--set\s+/).filter(Boolean);
        const argv = pairs.flatMap((pair) => ["--set", pair.trim().replace(/^"|"$/g, "")]);
        assert.doesNotThrow(() => parseSetArgs(argv), `refused: ${match[0]}`);
      }
    }
  });

  it("the guide names as many generated secrets as env.mjs generates, and every tool demo.mjs lists", () => {
    const words = ["no", "one", "two", "three", "four"];
    assert.match(guide, new RegExp(`naming the ${words[Object.keys(GENERATED_SECRETS).length]} generated secrets`));
    assert.match(
      guide,
      /tools\/list: gmail_search_messages, gmail_get_message, gmail_create_draft, gmail_forward, github_list_repos, github_get_file, github_search_issues, github_create_issue, github_comment_issue, github_create_pull_request, github_commit_file, github_get_issue, github_list_pull_requests, github_get_pull_request, github_list_branches, github_list_commits, github_search_code, github_update_issue, github_review_pull_request, github_create_branch, github_merge_pull_request, gatepoint_await_approval\n/,
    );
  });
});
