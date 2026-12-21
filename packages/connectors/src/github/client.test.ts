// GitHubRestClient against a local stand-in for the GitHub API: headers, paths, bodies, response
// mapping, error mapping and the timeout. Nothing here reaches the real GitHub.
import type { Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import {
  closedOrigin,
  json,
  startUpstream,
  stopUpstream,
  type RecordedRequest,
  type UpstreamHandler,
} from "../testServer.js";
import { commitFile, createBranch, mergePullRequest } from "./actions.js";
import { createGitHubClient, GitHubApiError, GitHubRestClient } from "./client.js";

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[];
let handler: UpstreamHandler;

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
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    requests.push(req);
    handler(req, res);
  }));
});

afterEach(() => stopUpstream(server));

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

describe("issue, pull request, branch, commit and code requests", () => {
  const ref = { owner: "acme", repo: "web" };
  const PULL = {
    number: 7,
    title: "Bump vite",
    state: "open",
    draft: false,
    merged_at: null,
    user: { login: "dan" },
    head: { ref: "deps/vite", sha: "headsha" },
    base: { ref: "main" },
    labels: [{ name: "dependencies" }],
    created_at: "2026-11-10T09:00:00Z",
    updated_at: "2026-11-11T09:00:00Z",
    html_url: "https://github.com/acme/web/pull/7",
  };

  it("reads an issue with its assignees, and a page of comments", async () => {
    handler = (req, res) =>
      req.url!.includes("/comments")
        ? json(res, 200, [
            { id: 5, user: null, body: null, created_at: "t", html_url: "https://x#c5" },
            { id: 6, user: { login: "dan" }, body: "LGTM", created_at: "t2", html_url: "https://x#c6" },
          ])
        : json(res, 200, {
            number: 41,
            title: "Dark mode",
            state: "closed",
            state_reason: "not_planned",
            html_url: "https://github.com/acme/web/issues/41",
            repository_url: "https://api.github.com/repos/acme/web",
            user: { login: "priya" },
            labels: ["ui"],
            assignees: [{ login: "dan" }],
            body: "Please",
            comments: 2,
            created_at: "c",
            updated_at: "u",
          });
    const github = client();
    await expect(github.getIssue({ ...ref, issueNumber: 41 })).resolves.toMatchObject({
      repo: "acme/web",
      number: 41,
      state: "closed",
      stateReason: "not_planned",
      labels: ["ui"],
      assignees: ["dan"],
      commentCount: 2,
      isPullRequest: false,
    });
    await expect(github.listIssueComments({ ...ref, issueNumber: 41, perPage: 30, page: 2 })).resolves.toEqual([
      { id: 5, author: "", body: "", createdAt: "t", htmlUrl: "https://x#c5" },
      { id: 6, author: "dan", body: "LGTM", createdAt: "t2", htmlUrl: "https://x#c6" },
    ]);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /repos/acme/web/issues/41",
      "GET /repos/acme/web/issues/41/comments?per_page=30&page=2",
    ]);
  });

  it("PATCHes only the issue fields given, with state_reason in GitHub's spelling", async () => {
    handler = (_req, res) => json(res, 200, { number: 41, state: "closed", html_url: "https://x" });
    await expect(
      client().updateIssue({ ...ref, issueNumber: 41, state: "closed", stateReason: "not_planned", labels: [] }),
    ).resolves.toEqual({ number: 41, state: "closed", htmlUrl: "https://x" });
    expect(requests[0]).toMatchObject({ method: "PATCH", url: "/repos/acme/web/issues/41" });
    expect(JSON.parse(requests[0].body)).toEqual({ state: "closed", state_reason: "not_planned", labels: [] });
  });

  it("lists pull requests by state and base, and reads one with its files", async () => {
    handler = (req, res) => {
      if (req.url!.startsWith("/repos/acme/web/pulls?")) return json(res, 200, [PULL]);
      if (req.url!.includes("/files"))
        return json(res, 200, [
          { filename: "package.json", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@" },
          { filename: "logo.png", status: "added", additions: 0, deletions: 0 },
        ]);
      json(res, 200, {
        ...PULL,
        merged: false,
        body: null,
        mergeable: null,
        additions: 1,
        deletions: 1,
        changed_files: 2,
      });
    };
    const github = client();
    const list = await github.listPullRequests({ ...ref, state: "all", base: "main", perPage: 1, page: 1 });
    expect(list).toEqual({
      hasMore: true,
      pulls: [
        {
          number: 7,
          title: "Bump vite",
          state: "open",
          merged: false,
          draft: false,
          author: "dan",
          head: "deps/vite",
          base: "main",
          labels: ["dependencies"],
          createdAt: "2026-11-10T09:00:00Z",
          updatedAt: "2026-11-11T09:00:00Z",
          htmlUrl: "https://github.com/acme/web/pull/7",
        },
      ],
    });
    await expect(github.getPullRequest({ ...ref, pullNumber: 7 })).resolves.toMatchObject({
      headSha: "headsha",
      body: "",
      mergeable: null,
      changedFiles: 2,
    });
    await expect(github.listPullRequestFiles({ ...ref, pullNumber: 7, perPage: 30, page: 1 })).resolves.toEqual([
      { path: "package.json", status: "modified", additions: 1, deletions: 1, patch: "@@ -1 +1 @@" },
      { path: "logo.png", status: "added", additions: 0, deletions: 0, patch: null },
    ]);
    expect(requests.map((r) => r.url)).toEqual([
      "/repos/acme/web/pulls?state=all&base=main&per_page=1&page=1",
      "/repos/acme/web/pulls/7",
      "/repos/acme/web/pulls/7/files?per_page=30&page=1",
    ]);
  });

  it("POSTs a review on its commit, with its event and body", async () => {
    handler = (_req, res) => json(res, 200, { id: 9, state: "APPROVED", html_url: "https://x#r9" });
    await expect(
      client().createPullRequestReview({ ...ref, pullNumber: 7, commitId: "abc123", event: "APPROVE", body: "" }),
    ).resolves.toEqual({ id: 9, state: "APPROVED", htmlUrl: "https://x#r9" });
    expect(requests[0]).toMatchObject({ method: "POST", url: "/repos/acme/web/pulls/7/reviews" });
    expect(JSON.parse(requests[0].body)).toEqual({ commit_id: "abc123", event: "APPROVE", body: "" });
  });

  it("merges with the head sha policy saw, and keeps GitHub's 409 for a moved head", async () => {
    handler = (req, res) => {
      if (req.url === "/repos/acme/web") return json(res, 200, REPO);
      if (req.method === "GET")
        return json(res, 200, { ...PULL, merged: false, additions: 1, deletions: 0, changed_files: 1 });
      json(res, 200, { sha: "mergesha", merged: true, message: "Pull Request successfully merged" });
    };
    const github = createGitHubClient({ baseUrl, getAccessToken: () => "t" });
    const { facts, target, result } = await runAction(
      mergePullRequest,
      { client: github, tenantVerifiedDomains: [] },
      { repo: "acme/web", pullNumber: 7, mergeMethod: "squash" },
    );
    expect(facts).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: "main",
      is_default_branch: true,
    });
    expect(target).toEqual({ repo: "acme/web", branch: "main", headSha: "headsha" });
    expect(result).toMatchObject({ base: "main", merged: true, sha: "mergesha" });
    const put = requests.find((r) => r.method === "PUT")!;
    expect(put.url).toBe("/repos/acme/web/pulls/7/merge");
    expect(JSON.parse(put.body)).toEqual({ sha: "headsha", merge_method: "squash" });

    handler = (_req, res) => json(res, 409, { message: "Head branch was modified. Review and try the merge again." });
    await expect(
      client().mergePullRequest({ ...ref, pullNumber: 7, sha: "old", mergeMethod: "merge", commitTitle: "T" }),
    ).rejects.toMatchObject({ status: 409 });
    expect(JSON.parse(requests.at(-1)!.body)).toEqual({ sha: "old", merge_method: "merge", commit_title: "T" });
  });

  it("lists branches, and creates one from the default branch's commit", async () => {
    handler = (req, res) => {
      if (req.url === "/repos/acme/web") return json(res, 200, REPO);
      if (req.url!.startsWith("/repos/acme/web/branches"))
        return json(res, 200, [{ name: "main", commit: { sha: "m1" }, protected: true }]);
      if (req.url!.startsWith("/repos/acme/web/commits/")) return json(res, 200, { sha: "m1" });
      json(res, 201, { ref: "refs/heads/docs/x", object: { sha: "m1" } });
    };
    const github = createGitHubClient({ baseUrl, getAccessToken: () => "t" });
    await expect(github.listBranches({ ...ref, perPage: 30, page: 1 })).resolves.toEqual({
      branches: [{ name: "main", sha: "m1", protected: true }],
      hasMore: false,
    });
    requests = [];
    const { result } = await runAction(
      createBranch,
      { client: github, tenantVerifiedDomains: [] },
      { repo: "acme/web", branch: "docs/x" },
    );
    expect(result).toEqual({ repo: "acme/web", branch: "docs/x", sha: "m1" });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "GET /repos/acme/web",
      "GET /repos/acme/web",
      "GET /repos/acme/web/commits/main",
      "POST /repos/acme/web/git/refs",
    ]);
    expect(JSON.parse(requests[3].body)).toEqual({ ref: "refs/heads/docs/x", sha: "m1" });

    await client().getCommitSha({ ...ref, ref: "feature/x" });
    // A slashed branch keeps its slashes in the path, as GitHub's own heads/<branch> refs do.
    expect(requests.at(-1)!.url).toBe("/repos/acme/web/commits/feature/x");
  });

  it("lists commits by ref and path, and searches code", async () => {
    handler = (req, res) =>
      req.url!.startsWith("/search/code")
        ? json(res, 200, {
            total_count: 1,
            items: [
              {
                name: "main.ts",
                path: "src/main.ts",
                sha: "b1",
                html_url: "https://github.com/acme/web/blob/main/src/main.ts",
                repository: { full_name: "acme/web" },
              },
            ],
          })
        : json(res, 200, [
            {
              sha: "c1",
              commit: { message: "Fix\n\nbody", author: { name: "Dan", date: "d1" } },
              author: null,
              html_url: "https://x/c1",
            },
          ]);
    const github = client();
    await expect(
      github.listCommits({ ...ref, ref: "feature/x", path: "src/a b.ts", perPage: 20, page: 1 }),
    ).resolves.toEqual({
      commits: [{ sha: "c1", message: "Fix\n\nbody", author: "Dan", date: "d1", htmlUrl: "https://x/c1" }],
      hasMore: false,
    });
    await expect(github.searchCode({ q: "mountDashboard repo:acme/web", perPage: 20, page: 1 })).resolves.toEqual({
      totalCount: 1,
      items: [
        {
          repo: "acme/web",
          path: "src/main.ts",
          sha: "b1",
          htmlUrl: "https://github.com/acme/web/blob/main/src/main.ts",
        },
      ],
    });
    expect(requests.map((r) => r.url)).toEqual([
      "/repos/acme/web/commits?sha=feature%2Fx&path=src%2Fa+b.ts&per_page=20&page=1",
      "/search/code?q=mountDashboard+repo%3Aacme%2Fweb&per_page=20&page=1",
    ]);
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

  it("adds the reasons GitHub lists in errors, as strings or as objects with a message", async () => {
    handler = (_req, res) =>
      json(res, 422, { message: "Unprocessable Entity", errors: ["Review Can not approve your own pull request"] });
    const review = { owner: "a", repo: "b", pullNumber: 2, commitId: "abc123", event: "APPROVE" as const, body: "" };
    expect(await failure(client().createPullRequestReview(review))).toMatchObject({
      status: 422,
      message: "Unprocessable Entity: Review Can not approve your own pull request",
    });

    handler = (_req, res) =>
      json(res, 422, {
        message: "Validation Failed",
        errors: [{ resource: "PullRequest", code: "custom", message: "No commits between main and feature" }],
      });
    expect(
      await failure(
        client().createPullRequest({
          owner: "a",
          repo: "b",
          title: "t",
          body: "",
          head: "feature",
          base: "main",
          draft: false,
        }),
      ),
    ).toMatchObject({ status: 422, message: "Validation Failed: No commits between main and feature" });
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
    const github = new GitHubRestClient({ baseUrl: await closedOrigin(), getAccessToken: () => "t" });
    expect(await failure(github.getRepo({ owner: "a", repo: "b" }))).toMatchObject({ status: 502, kind: "network" });
  });
});
