// Keeps the agent setup guide honest: the copy the web UI serves matches the source, every script and
// path the guide names exists, the compose variables it relies on are documented, and the helpers it
// runs never print a secret.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { GENERATED_SECRETS, parseEnv, parseSetArgs, run as runEnv, updateEnv } from "./env.mjs";
import { connectFakeGitHub, demoRules, gatewayUrl, rpcResult } from "./demo.mjs";
import net from "node:net";
import { configuredPorts, engineExposureWarning, portIsFree } from "./preflight.mjs";
import { GUIDE, ROOT, SERVED_GUIDE } from "./paths.mjs";

const read = (file) => readFileSync(file, "utf8");
// Files the guide mentions that only exist on a user's machine, never in the repository.
const LOCAL_ONLY = new Set(["gateway/.env"]);
const guide = read(GUIDE);

/** Line endings aside (git may check files out with CRLF on Windows), the copies must be identical. */
function copiesDiffer(source, copy) {
  const normalize = (text) => text.replace(/\r\n/g, "\n");
  return normalize(source) !== normalize(copy);
}

/** Repository paths a text names: scripts, docs, config files. */
function referencedPaths(text) {
  const found = new Set();
  const pattern =
    /(?<![\w./-])((?:scripts|docs|gateway|web-ui|packages|examples)\/[\w./-]*[\w-](?:\.\w+)?|docker-compose\.yml|\.env\.example)(?![\w-])/g;
  for (const match of text.matchAll(pattern)) found.add(match[1].replace(/\/$/, ""));
  return [...found];
}

/** GitHub-style anchor for a Markdown heading. */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\- ]/g, "")
    .replace(/ /g, "-");
}

describe("the served copy", () => {
  it("web-ui/public/setup.md is identical to docs/setup/AGENT_SETUP.md", () => {
    assert.ok(existsSync(SERVED_GUIDE), "web-ui/public/setup.md is missing");
    assert.equal(
      copiesDiffer(guide, read(SERVED_GUIDE)),
      false,
      "web-ui/public/setup.md differs from docs/setup/AGENT_SETUP.md. Run: pnpm --filter @gatepoint/setup sync",
    );
  });

  it("the drift check fails when the copies drift", () => {
    assert.equal(copiesDiffer(guide, guide.replace("docker compose up -d --build", "docker compose up")), true);
    assert.equal(copiesDiffer(guide, `${guide}\nextra line\n`), true);
    assert.equal(copiesDiffer(guide, guide.replace(/\n/g, "\r\n")), false);
  });

  it("llms.txt points agents at /setup.md", () => {
    assert.match(read(path.join(ROOT, "web-ui/public/llms.txt")), /\(\/setup\.md\)/);
  });

  it("nginx serves both with text types", () => {
    const nginx = read(path.join(ROOT, "web-ui/nginx.conf.template"));
    assert.match(nginx, /location = \/setup\.md \{[^}]*\{ \}[^}]*default_type "text\/markdown; charset=utf-8";/);
    assert.match(nginx, /location = \/llms\.txt \{[^}]*\{ \}[^}]*default_type "text\/plain; charset=utf-8";/);
  });
});

describe("what the guide references", () => {
  it("every script and path the guide names exists", () => {
    const paths = referencedPaths(guide);
    assert.ok(paths.includes("scripts/setup/env.mjs"), "expected the guide to run scripts/setup/env.mjs");
    const missing = paths.filter((p) => !LOCAL_ONLY.has(p) && !existsSync(path.join(ROOT, p)));
    assert.deepEqual(missing, [], `the guide names paths that do not exist: ${missing.join(", ")}`);
  });

  it("the path check catches a missing script", () => {
    const missing = referencedPaths("Run `node scripts/setup/nope.mjs` and see docker-compose.yml").filter(
      (p) => !existsSync(path.join(ROOT, p)),
    );
    assert.deepEqual(missing, ["scripts/setup/nope.mjs"]);
  });

  it("every `node <script>` command points at a file", () => {
    const scripts = [...guide.matchAll(/\bnode ([\w./-]+\.mjs)/g)].map((m) => m[1]);
    assert.ok(scripts.length >= 4);
    for (const script of scripts) assert.ok(existsSync(path.join(ROOT, script)), `${script} does not exist`);
  });

  it("links to README sections point at headings that exist", () => {
    const readmeAnchors = new Set(
      read(path.join(ROOT, "README.md"))
        .split("\n")
        .filter((line) => /^#{1,6} /.test(line))
        .map((line) => slug(line.replace(/^#+ /, ""))),
    );
    const links = [...guide.matchAll(/README\.md#([\w-]+)/g)].map((m) => m[1]);
    assert.ok(links.length > 0);
    for (const anchor of links) assert.ok(readmeAnchors.has(anchor), `README.md has no heading for #${anchor}`);
  });

  it("links to the guide's own sections resolve", () => {
    const anchors = new Set(
      guide
        .split("\n")
        .filter((line) => /^#{1,6} /.test(line))
        .map((line) => slug(line.replace(/^#+ /, ""))),
    );
    for (const [, anchor] of guide.matchAll(/\]\(#([\w-]+)\)/g))
      assert.ok(anchors.has(anchor), `no heading #${anchor}`);
  });

  it("every GATEPOINT_ variable in the guide is one compose reads, and .env.example lists them all", () => {
    // The production override reads a few more (GATEPOINT_DOMAIN, the tunnel token, ...).
    const compose = read(path.join(ROOT, "docker-compose.yml")) + read(path.join(ROOT, "docker-compose.prod.yml"));
    const composeVars = new Set([...compose.matchAll(/\$\{(GATEPOINT_[A-Z0-9_]+)/g)].map((m) => m[1]));
    const exampleVars = new Set(parseEnv(read(path.join(ROOT, ".env.example"))).keys());
    assert.deepEqual([...composeVars].sort(), [...exampleVars].sort(), ".env.example and the compose files disagree");
    for (const [name] of guide.matchAll(/\bGATEPOINT_[A-Z0-9_]+/g)) {
      assert.ok(composeVars.has(name), `${name} is not read by the compose files`);
    }
  });
});

describe("scripts/setup/env.mjs", () => {
  const withTempRoot = (fn) => {
    const root = mkdtempSync(path.join(tmpdir(), "gatepoint-env-"));
    try {
      copyFileSync(path.join(ROOT, ".env.example"), path.join(root, ".env.example"));
      return fn(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it("generates the secrets into .env without printing them, and keeps them on a second run", () => {
    withTempRoot((root) => {
      const lines = [];
      runEnv({ root, argv: ["--set", "GATEPOINT_WEB_PORT=5273"], log: (line) => lines.push(line) });
      const env = parseEnv(read(path.join(root, ".env")));
      for (const name of Object.keys(GENERATED_SECRETS)) {
        const value = env.get(name);
        assert.ok(value && value.length >= 32, `${name} was not generated`);
        assert.ok(!lines.join("\n").includes(value), `${name}'s value was printed`);
      }
      assert.equal(Buffer.from(env.get("GATEPOINT_VAULT_KEK_V1"), "base64").length, 32);
      assert.equal(env.get("GATEPOINT_CONNECTOR_MODE"), "fake");
      assert.equal(env.get("GATEPOINT_WEB_PORT"), "5273");

      const again = [];
      runEnv({ root, argv: [], log: (line) => again.push(line) });
      assert.deepEqual(parseEnv(read(path.join(root, ".env"))), env);

      runEnv({ root, argv: ["--check"], log: (line) => again.push(line) });
      for (const name of Object.keys(GENERATED_SECRETS)) assert.ok(!again.join("\n").includes(env.get(name)));
    });
  });

  it("refuses to take a secret on the command line, and writes nothing", () => {
    withTempRoot((root) => {
      for (const name of ["GATEPOINT_GOOGLE_CLIENT_SECRET", "GATEPOINT_ROOT_ADMIN_TOKEN", "GATEPOINT_VAULT_KEK_V1"]) {
        assert.throws(() => runEnv({ root, argv: ["--set", `${name}=x`], log: () => {} }), /is a secret/);
      }
      assert.equal(existsSync(path.join(root, ".env")), false);
    });
    assert.throws(() => parseSetArgs(["--set", "OTHER=1"]), /GATEPOINT_NAME=value/);
    assert.throws(() => parseSetArgs(["--set", "GATEPOINT_WEB_APP_URL=a\nGATEPOINT_WEB_PORT=b"]), /single line/);
  });

  it("updateEnv replaces in place and appends missing names", () => {
    assert.equal(updateEnv("# c\nA=1\nB=\n", { B: "2", C: "3" }), "# c\nA=1\nB=2\nC=3\n");
  });

  it("an existing .env keeps values a person typed in", () => {
    withTempRoot((root) => {
      writeFileSync(
        path.join(root, ".env"),
        "GATEPOINT_GOOGLE_CLIENT_ID=typed-by-hand\nGATEPOINT_ROOT_ADMIN_TOKEN=kept\n",
      );
      runEnv({ root, argv: [], log: () => {} });
      const env = parseEnv(read(path.join(root, ".env")));
      assert.equal(env.get("GATEPOINT_GOOGLE_CLIENT_ID"), "typed-by-hand");
      assert.equal(env.get("GATEPOINT_ROOT_ADMIN_TOKEN"), "kept");
      assert.ok(env.get("GATEPOINT_VAULT_KEK_V1"));
    });
  });
});

describe("scripts/setup/demo.mjs and preflight.mjs", () => {
  it("a port held only on 127.0.0.1 is not free", async () => {
    const holder = net.createServer();
    await new Promise((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const { port } = holder.address();
    try {
      assert.equal(await portIsFree(port), false);
    } finally {
      await new Promise((resolve) => holder.close(resolve));
    }
    assert.equal(await portIsFree(port), true);
  });

  it("warns on Linux when Docker Engine is older than 28, where 127.0.0.1 ports are not LAN-private", () => {
    for (const version of ["27.5.1", "24.0.7", "20.10.24", "26.1.0-rc.1"]) {
      const warning = engineExposureWarning(version, "linux");
      assert.ok(warning.startsWith(`Docker Engine ${version} `), version);
      assert.match(warning, /28/, version);
      assert.match(warning, /same network/, version);
    }
  });

  it("does not warn for Engine 28 or newer, off Linux, or for a version it cannot read", () => {
    for (const version of ["28.0.0", "28.3.1", "29.1.0-rc.1", "100.0.0"]) {
      assert.equal(engineExposureWarning(version, "linux"), null, version);
    }
    assert.equal(engineExposureWarning("27.5.1", "win32"), null);
    assert.equal(engineExposureWarning("27.5.1", "darwin"), null);
    for (const version of ["", null, undefined, "master-abc123"]) {
      assert.equal(engineExposureWarning(version, "linux"), null, String(version));
    }
  });

  it("finds the gateway port in .env", () => {
    assert.equal(gatewayUrl([], "GATEPOINT_GATEWAY_PORT=3100\n"), "http://localhost:3100");
    assert.equal(gatewayUrl([], "GATEPOINT_GATEWAY_PORT=\n"), "http://localhost:3000");
    assert.equal(gatewayUrl(["--url", "https://gp.example/"], ""), "https://gp.example");
    assert.deepEqual(configuredPorts("GATEPOINT_WEB_PORT=5273\n"), {
      GATEPOINT_GATEWAY_PORT: 3000,
      GATEPOINT_WEB_PORT: 5273,
    });
  });

  it("asks before external mail and allows the rest, as grid rules", () => {
    const rules = demoRules(["gmail.search_messages", "gmail.forward"]);
    assert.deepEqual(rules, [
      { actionId: "gmail.search_messages", body: { effect: "ALLOW", conditions: [] } },
      {
        actionId: "gmail.forward",
        body: {
          effect: "ALLOW",
          conditions: [{ field: "derived.external_recipients", operator: "equals", value: true, effect: "ASK" }],
        },
      },
    ]);
  });

  it("lets the agent commit only to the demo repositories, asking before a default branch or a workflow file", () => {
    const rules = demoRules(["github.get_file", "github.commit_file", "github.delete_branch"]);
    // Only commit_file gets a rule of its own: delete_branch keeps the workspace default (Block).
    assert.deepEqual(rules, [
      {
        actionId: "github.commit_file",
        body: {
          effect: "ALLOW",
          conditions: [
            { field: "derived.repo", operator: "not_in", value: ["acme/web", "acme/docs"], effect: "BLOCK" },
            { field: "derived.is_default_branch", operator: "equals", value: true, effect: "ASK" },
            { field: "derived.touches_workflows", operator: "equals", value: true, effect: "ASK" },
          ],
        },
      },
    ]);
  });

  it("connects the fake GitHub through /start and /callback on the gateway itself", async () => {
    const seen = [];
    const response = (status, headers) => ({
      status,
      headers: {
        get: (name) => headers[name.toLowerCase()] ?? null,
        getSetCookie: () => headers["set-cookie"] ?? [],
      },
    });
    const fakeFetch = async (url, init) => {
      seen.push([url, init.headers.Cookie ?? null]);
      if (url.endsWith("/start")) {
        return response(302, {
          location: "http://localhost:5173/v1/connections/github/callback?code=c&state=s",
          "set-cookie": ["gp_github_oauth=s; Path=/v1/connections/github/callback; HttpOnly"],
        });
      }
      return response(302, { location: "http://localhost:5173/connections?connected=github" });
    };
    await connectFakeGitHub("http://localhost:3000", "session", fakeFetch);
    assert.deepEqual(seen, [
      ["http://localhost:3000/v1/connections/github/start", null],
      ["http://localhost:3000/v1/connections/github/callback?code=c&state=s", "gp_github_oauth=s"],
    ]);

    // A real GitHub App (not fake mode) sends /start to github.com: refuse rather than follow it.
    const realFetch = async () =>
      response(302, {
        location: "https://github.com/login/oauth/authorize?client_id=x",
        "set-cookie": ["gp_github_oauth=s; Path=/"],
      });
    await assert.rejects(connectFakeGitHub("http://localhost:3000", "session", realFetch), /not in fake mode/);
  });

  it("reads JSON-RPC results from JSON and SSE bodies, and surfaces errors", () => {
    assert.deepEqual(rpcResult("application/json", '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}'), { tools: [] });
    assert.deepEqual(
      rpcResult("text/event-stream", 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n'),
      { ok: true },
    );
    assert.throws(() => rpcResult("application/json", '{"jsonrpc":"2.0","id":1,"error":{"code":-32600}}'), /MCP error/);
  });
});
