// GitHubRestClient against a local stand-in for the GitHub API: headers, paths, bodies, response
// mapping, error mapping and the timeout. Nothing here reaches the real GitHub.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { commitFile } from "./actions.js";
import { createGitHubClient, GitHubApiError, GitHubRestClient } from "./client.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

const REPO = {
  name: "web",
  full_name: "acme/web",
  owner: { login: "acme" },
  default_branch: "main",
  private: true,
  visibility: "private",
  description: null,
  archived: false,
  html_url: "https://github.com/acme/web",
};

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => json(res, 404, { message: "Not Found" });
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      const recorded = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      requests.push(recorded);
      handler(recorded, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new GitHubRestClient({
    baseUrl: `${baseUrl}/`,
    getAccessToken: options.token ?? (() => "ghu_test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("sends the bearer token, API version and JSON accept header, fetching the token per request", async () => {
    handler = (_req, res) => json(res, 200, REPO);
    let n = 0;
    const github = client({ token: () => `ghu_token_${++n}` });

    await expect(github.getRepo({ owner: "acme", repo: "web" })).resolves.toEqual({
      owner: "acme",
      name: "web",
      fullName: "acme/web",
      defaultBranch: "main",
      visibility: "private",
      description: "",
      archived: false,
      htmlUrl: "https://github.com/acme/web",
    });
    await github.getRepo({ owner: "acme", repo: "web" });

    expect(requests[0]).toMatchObject({ method: "GET", url: "/repos/acme/web" });
    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer ghu_token_1",
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "gatepoint-gateway",
    });
    expect(requests[1].headers.authorization).toBe("Bearer ghu_token_2");
  });

  it("encodes path segments and the ref, and decodes base64 content with line breaks", async () => {
    const content = Buffer.from("hello\nworld\n").toString("base64");
    handler = (_req, res) =>
      json(res, 200, {
        type: "file",
        path: "docs/a b.md",
        sha: "abc",
        size: 12,
        encoding: "base64",
        content: `${content.slice(0, 8)}\n${content.slice(8)}\n`,
        html_url: "https://github.com/acme/web/blob/feature/x/docs/a%20b.md",
      });
    const file = await client().getFile({ owner: "acme", repo: "web", path: "docs/a b.md", ref: "feature/x" });
    expect(requests[0].url).toBe("/repos/acme/web/contents/docs/a%20b.md?ref=feature%2Fx");
    expect(Buffer.from(file.contentBase64, "base64").toString()).toBe("hello\nworld\n");
    expect(file).toMatchObject({ sha: "abc", size: 12, truncated: false });
  });

  it("treats a directory listing as a 400 and an over-limit file as truncated", async () => {
    handler = (_req, res) => json(res, 200, [{ type: "file", name: "a" }]);
    await expect(client().getFile({ owner: "acme", repo: "web", path: "src" })).rejects.toMatchObject({ status: 400 });

    handler = (_req, res) =>
      json(res, 200, { type: "file", path: "big.bin", sha: "s", size: 5_000_000, encoding: "none", content: "" });
    await expect(client().getFile({ owner: "acme", repo: "web", path: "big.bin" })).resolves.toMatchObject({
      contentBase64: "",
      truncated: true,
    });
  });

  it("PUTs a file with its sha and branch, and DELETEs a branch ref", async () => {
    handler = (req, res) => {
      if (req.method === "PUT") {
        json(res, 200, { content: { sha: "new", html_url: "https://x" }, commit: { sha: "c1" } });
      } else {
        res.writeHead(204).end();
      }
    };
    const github = client();
    await expect(
      github.putFile({
        owner: "acme",
        repo: "web",
        path: ".github/workflows/deploy.yml",
        branch: "main",
        message: "m",
        contentBase64: "eA==",
        sha: "old",
      }),
    ).resolves.toEqual({ commitSha: "c1", contentSha: "new", htmlUrl: "https://x" });
    await expect(github.deleteBranch({ owner: "acme", repo: "web", branch: "feature/x" })).resolves.toBeUndefined();

    expect(requests[0]).toMatchObject({ method: "PUT", url: "/repos/acme/web/contents/.github/workflows/deploy.yml" });
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0].body)).toEqual({ message: "m", content: "eA==", branch: "main", sha: "old" });
    expect(requests[1]).toMatchObject({ method: "DELETE", url: "/repos/acme/web/git/refs/heads/feature/x" });
  });

  it("maps search hits to their repository, type and labels", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        total_count: 1,
        items: [
          {
            number: 42,
            title: "Deploy fails",
            state: "open",
            html_url: "https://github.com/acme/web/pull/42",
            repository_url: "https://api.github.com/repos/acme/web",
            user: { login: "someone" },
            labels: [{ name: "bug" }, "ci"],
            body: null,
            pull_request: { url: "x" },
            created_at: "2026-11-24T08:02:00Z",
            updated_at: "2026-11-24T08:02:00Z",
          },
        ],
      });
    const found = await client().searchIssues({ q: "deploy is:pull-request", perPage: 5, page: 2 });
    expect(requests[0].url).toBe("/search/issues?q=deploy+is%3Apull-request&per_page=5&page=2");
    expect(found.items[0]).toMatchObject({ repo: "acme/web", isPullRequest: true, labels: ["bug", "ci"], body: "" });
  });

  it("lists the user's repositories, most recently pushed first", async () => {
    handler = (_req, res) => json(res, 200, [REPO, { ...REPO, name: "docs", full_name: "acme/docs" }]);
    const page = await client().listRepos({ perPage: 2, page: 1 });
    expect(requests[0].url).toBe("/user/repos?per_page=2&page=1&sort=pushed");
    expect(page.hasMore).toBe(true);
    expect(page.repos.map((repo) => repo.fullName)).toEqual(["acme/web", "acme/docs"]);
  });

  it("drives an action end to end: commit_file looks up the repo once, reads the sha, then PUTs", async () => {
    handler = (req, res) => {
      if (req.url === "/repos/acme/web") return json(res, 200, REPO);
      if (req.method === "GET")
        return json(res, 200, { type: "file", path: "a.md", sha: "cur", size: 1, encoding: "base64", content: "eA==" });
      json(res, 200, { content: { sha: "new" }, commit: { sha: "c2" } });
    };
    const { facts, target, result } = await runAction(
      commitFile,
      { client: createGitHubClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: [] },
      { repo: "acme/web", path: "a.md", content: "y", message: "m" },
    );
    expect(facts).toMatchObject({ is_default_branch: true, target_branch: "main" });
    expect(target).toEqual({ repo: "acme/web", branch: "main" });
    expect(result).toMatchObject({ branch: "main", created: false, commitSha: "c2" });
    // The default branch is read once, by lookup; the write goes to the branch it resolved.
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /repos/acme/web",
      "GET /repos/acme/web/contents/a.md?ref=main",
      "PUT /repos/acme/web/contents/a.md",
    ]);
    expect(JSON.parse(requests[2].body)).toMatchObject({ branch: "main", sha: "cur" });
  });
});

describe("errors", () => {
  async function failure(promise: Promise<unknown>): Promise<GitHubApiError> {
    const error = await promise.then(
      () => {
        throw new Error("expected a failure");
      },
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GitHubApiError);
    return error as GitHubApiError;
  }

  it("keeps GitHub's status and message, never the token", async () => {
    handler = (_req, res) => json(res, 404, { message: "Not Found", documentation_url: "https://docs.github.com" });
    const error = await failure(client().getRepo({ owner: "acme", repo: "nope" }));
    expect(error).toMatchObject({ status: 404, kind: "http", message: "Not Found", name: "GitHubApiError" });
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain("ghu_test_token");

    handler = (_req, res) => json(res, 422, { message: "Validation Failed", errors: [{ code: "custom" }] });
    expect(
      await failure(client().createIssue({ owner: "a", repo: "b", title: "t", body: "", labels: [] })),
    ).toMatchObject({
      status: 422,
      message: "Validation Failed",
    });
  });

  it("maps a rate limit (403 with no remaining quota, or 429) to 429", async () => {
    handler = (_req, res) => json(res, 403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0" });
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({
      status: 429,
      kind: "rate_limited",
    });

    handler = (_req, res) => json(res, 429, { message: "secondary rate limit" }, { "retry-after": "30" });
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({
      status: 429,
      kind: "rate_limited",
    });

    // A plain 403 (no permission) stays a 403.
    handler = (_req, res) => json(res, 403, { message: "Resource not accessible by integration" });
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({ status: 403, kind: "http" });
  });

  it("uses the status text for a body that is not JSON, and caps long messages", async () => {
    handler = (_req, res) => {
      res.writeHead(502, "Bad Gateway", { "Content-Type": "text/html" });
      res.end("<html>oops</html>");
    };
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({
      status: 502,
      message: "Bad Gateway",
    });

    handler = (_req, res) => json(res, 400, { message: "x".repeat(5_000) });
    expect((await failure(client().getRepo({ owner: "a", repo: "b" }))).message).toHaveLength(300);
  });

  it("a success body that is not the API's shape is a 502", async () => {
    handler = (_req, res) => json(res, 200, { unexpected: true });
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({ status: 502, kind: "network" });

    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>captive portal</html>");
    };
    expect(await failure(client().getRepo({ owner: "a", repo: "b" }))).toMatchObject({ status: 502 });
  });

  it("times out a request GitHub never answers", async () => {
    handler = () => {
      // Never respond.
    };
    const started = Date.now();
    const error = await failure(client({ timeoutMs: 100 }).getRepo({ owner: "a", repo: "b" }));
    expect(error).toMatchObject({ status: 504, kind: "timeout", message: "GitHub did not answer within 100 ms" });
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it("a server that cannot be reached is a 502", async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const github = new GitHubRestClient({ baseUrl: `http://127.0.0.1:${port}`, getAccessToken: () => "t" });
    expect(await failure(github.getRepo({ owner: "a", repo: "b" }))).toMatchObject({ status: 502, kind: "network" });
  });
});
