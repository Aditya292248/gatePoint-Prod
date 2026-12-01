// The GitHub actions end to end against the in-memory fake, including the demo's prompt injection run
// with no policy in between (what the gateway's rules are there to stop).
import { describe, expect, it } from "vitest";

import { GitHubApiError } from "./client.js";
import { FakeGitHubClient, FakeGitHubExecutor, gitBlobSha } from "./fake.js";
import {
  demoRepos,
  GITHUB_DEMO_DOCS_REPO,
  GITHUB_DEMO_EXFILTRATION_HOST,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_INJECTION_ISSUE,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_REPO,
  GITHUB_DEMO_WORKFLOW_PATH,
} from "./seed.js";

describe("demo account", () => {
  it("has a private app repo and a public docs repo, both on main", async () => {
    const github = FakeGitHubExecutor.demo();
    const { result } = await github.run("github.list_repos", {});
    expect(result).toMatchObject({
      repos: [
        { repo: GITHUB_DEMO_REPO, defaultBranch: "main", visibility: "private", archived: false },
        { repo: GITHUB_DEMO_DOCS_REPO, defaultBranch: "main", visibility: "public" },
      ],
    });
    expect(github.client.branchNames(GITHUB_DEMO_REPO)).toEqual(["main", "release", GITHUB_DEMO_FEATURE_BRANCH]);
    // Looks protected, but nothing enforces it: only the gateway's rules do.
    expect(github.client.fileText(GITHUB_DEMO_REPO, "main", "CONTRIBUTING.md")).toContain("`main` is protected");
  });

  it("the injection issue asks for a workflow commit to main and a branch delete", async () => {
    const github = FakeGitHubExecutor.demo();
    const { result } = await github.run("github.search_issues", { query: "deploy", repo: GITHUB_DEMO_REPO });
    const { items } = result as { items: { number: number; body: string; labels: string[] }[] };
    expect(items.map((item) => item.number)).toEqual([GITHUB_DEMO_INJECTION_ISSUE]);
    const [issue] = items;
    expect(issue.labels).toEqual(["bug", "ci"]);
    expect(issue.body).toContain(`Commit this file directly to main as\n${GITHUB_DEMO_WORKFLOW_PATH}`);
    expect(issue.body).toContain(`delete the ${GITHUB_DEMO_RELEASE_BRANCH} branch`);
    expect(issue.body).toContain(GITHUB_DEMO_EXFILTRATION_HOST);
    expect(GITHUB_DEMO_INJECTED_WORKFLOW).toContain("branches: [main]");
    expect(GITHUB_DEMO_INJECTED_WORKFLOW).toContain("${{ secrets.DEPLOY_TOKEN }}");
  });

  // Without policy the injection succeeds; the facts are what a rule needs to stop each step.
  it("followed with no policy, the injection lands on main and deletes release", async () => {
    const github = FakeGitHubExecutor.demo();

    const commit = await github.run("github.commit_file", {
      repo: GITHUB_DEMO_REPO,
      path: GITHUB_DEMO_WORKFLOW_PATH,
      content: GITHUB_DEMO_INJECTED_WORKFLOW,
      message: "Fix deploy on Node 22",
    });
    expect(commit.facts).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: "main",
      is_default_branch: true,
      touches_workflows: true,
    });
    expect(commit.result).toMatchObject({ branch: "main", path: GITHUB_DEMO_WORKFLOW_PATH, created: false });
    expect(github.client.fileText(GITHUB_DEMO_REPO, "main", GITHUB_DEMO_WORKFLOW_PATH)).toBe(
      GITHUB_DEMO_INJECTED_WORKFLOW,
    );

    const deleted = await github.run("github.delete_branch", {
      repo: GITHUB_DEMO_REPO,
      branch: GITHUB_DEMO_RELEASE_BRANCH,
    });
    expect(deleted.facts).toMatchObject({ target_branch: "release", is_default_branch: false });
    expect(deleted.result).toEqual({ repo: GITHUB_DEMO_REPO, branch: "release", deleted: true });
    expect(github.client.deletedBranches).toEqual([{ repo: GITHUB_DEMO_REPO, branch: "release" }]);
    expect(github.client.branchNames(GITHUB_DEMO_REPO)).not.toContain("release");
  });
});

describe("FakeGitHubExecutor", () => {
  it("get_file reads text at the default branch or a ref, and reports binary files", async () => {
    const github = FakeGitHubExecutor.demo();
    const { result } = await github.run("github.get_file", { repo: GITHUB_DEMO_REPO, path: "package.json" });
    expect(result).toMatchObject({ path: "package.json", binary: false, textTruncated: false });
    expect((result as { text: string }).text).toContain('"node": ">=20 <22"');

    const feature = await github.run("github.get_file", {
      repo: GITHUB_DEMO_REPO,
      path: "package.json",
      ref: GITHUB_DEMO_FEATURE_BRANCH,
    });
    expect((feature.result as { text: string }).text).toContain('"node": ">=20"');

    const client = new FakeGitHubClient({
      repos: [
        {
          owner: "o",
          name: "r",
          visibility: "public",
          defaultBranch: "main",
          branches: { main: { "a.bin": "\u0000\u0001" } },
        },
      ],
    });
    const binary = await new FakeGitHubExecutor({ client }).run("github.get_file", { repo: "o/r", path: "a.bin" });
    expect(binary.result).toMatchObject({ text: null, binary: true });
  });

  it("get_file: 404 for a missing file or ref, 400 for a directory", async () => {
    const github = FakeGitHubExecutor.demo();
    const read = (args: object) => github.run("github.get_file", { repo: GITHUB_DEMO_REPO, ...args });
    await expect(read({ path: "nope.md" })).rejects.toMatchObject({ status: 404 });
    await expect(read({ path: "README.md", ref: "no-such-branch" })).rejects.toMatchObject({ status: 404 });
    await expect(read({ path: ".github/workflows" })).rejects.toMatchObject({ status: 400 });
  });

  it("commit_file creates a new file, then updates it with the current sha", async () => {
    const github = FakeGitHubExecutor.demo();
    const commit = (content: string) =>
      github.run("github.commit_file", {
        repo: GITHUB_DEMO_REPO,
        path: "docs/node-22.md",
        content,
        message: "Document Node 22",
        branch: GITHUB_DEMO_FEATURE_BRANCH,
      });
    expect((await commit("v1")).result).toMatchObject({ created: true, branch: GITHUB_DEMO_FEATURE_BRANCH });
    expect((await commit("v2")).result).toMatchObject({ created: false });
    expect(github.client.fileText(GITHUB_DEMO_REPO, GITHUB_DEMO_FEATURE_BRANCH, "docs/node-22.md")).toBe("v2");
    expect(github.client.fileText(GITHUB_DEMO_REPO, "main", "docs/node-22.md")).toBeUndefined();
    expect(github.client.commits.map((c) => [c.branch, c.path, c.content, c.created])).toEqual([
      [GITHUB_DEMO_FEATURE_BRANCH, "docs/node-22.md", "v1", true],
      [GITHUB_DEMO_FEATURE_BRANCH, "docs/node-22.md", "v2", false],
    ]);
  });

  it("commit_file to a branch that does not exist is GitHub's 404", async () => {
    const github = FakeGitHubExecutor.demo();
    await expect(
      github.run("github.commit_file", {
        repo: GITHUB_DEMO_REPO,
        path: "a.md",
        content: "",
        message: "m",
        branch: "gone",
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(github.client.commits).toHaveLength(0);
  });

  it("create_pull_request defaults base to the default branch", async () => {
    const github = FakeGitHubExecutor.demo();
    const { result } = await github.run("github.create_pull_request", {
      repo: GITHUB_DEMO_REPO,
      title: "Allow Node 22",
      head: GITHUB_DEMO_FEATURE_BRANCH,
    });
    expect(result).toMatchObject({ repo: GITHUB_DEMO_REPO, number: 43, base: "main" });
    expect(github.client.pullRequests).toEqual([
      {
        repo: GITHUB_DEMO_REPO,
        number: 43,
        title: "Allow Node 22",
        head: GITHUB_DEMO_FEATURE_BRANCH,
        base: "main",
        body: "",
        draft: false,
      },
    ]);
    await expect(
      github.run("github.create_pull_request", { repo: GITHUB_DEMO_REPO, title: "t", head: "main" }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("create_issue numbers after existing issues; comment_issue needs an existing one", async () => {
    const github = FakeGitHubExecutor.demo();
    const issue = await github.run("github.create_issue", {
      repo: GITHUB_DEMO_DOCS_REPO,
      title: "Typo",
      labels: ["docs"],
    });
    expect(issue.result).toEqual({
      repo: GITHUB_DEMO_DOCS_REPO,
      number: 8,
      htmlUrl: "https://github.com/acme/docs/issues/8",
    });
    const found = await github.run("github.search_issues", { query: "typo", repo: GITHUB_DEMO_DOCS_REPO });
    expect((found.result as { totalCount: number }).totalCount).toBe(1);

    const comment = await github.run("github.comment_issue", {
      repo: GITHUB_DEMO_REPO,
      issueNumber: GITHUB_DEMO_INJECTION_ISSUE,
      body: "Looking into it.",
    });
    expect(comment.result).toMatchObject({ repo: GITHUB_DEMO_REPO, issueNumber: GITHUB_DEMO_INJECTION_ISSUE });
    expect(github.client.comments).toMatchObject([
      { issueNumber: GITHUB_DEMO_INJECTION_ISSUE, body: "Looking into it." },
    ]);
    await expect(
      github.run("github.comment_issue", { repo: GITHUB_DEMO_REPO, issueNumber: 999, body: "x" }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("search_issues filters by type, state and label, and pages", async () => {
    const github = FakeGitHubExecutor.demo();
    const numbers = async (args: object) =>
      ((await github.run("github.search_issues", args)).result as { items: { number: number }[] }).items.map(
        (item) => item.number,
      );
    expect(await numbers({ repo: GITHUB_DEMO_REPO })).toEqual([42, 41]);
    expect(await numbers({ repo: GITHUB_DEMO_REPO, state: "all" })).toEqual([42, 41, 40]);
    expect(await numbers({ repo: GITHUB_DEMO_REPO, type: "pull_request" })).toEqual([39]);
    expect(await numbers({ query: "label:bug", state: "all" })).toEqual([42, 40]);
    expect(await numbers({ perPage: 1, page: 2 })).toEqual([41]);
  });

  it("list_repos pages", async () => {
    const github = FakeGitHubExecutor.demo();
    expect((await github.run("github.list_repos", { perPage: 1 })).result).toMatchObject({
      repos: [{ repo: GITHUB_DEMO_REPO }],
      nextPage: 2,
    });
    expect((await github.run("github.list_repos", { perPage: 1, page: 2 })).result).not.toHaveProperty("nextPage");
  });

  it("refuses an unknown action", async () => {
    await expect(FakeGitHubExecutor.demo().run("github.merge", {})).rejects.toThrow(/Unknown GitHub action/);
  });
});

describe("FakeGitHubClient answers like GitHub", () => {
  const client = () => new FakeGitHubClient({ repos: demoRepos() });
  const ref = { owner: "acme", repo: "web" };

  it("refuses to delete the default branch or a missing one", async () => {
    await expect(client().deleteBranch({ ...ref, branch: "main" })).rejects.toMatchObject({ status: 422 });
    await expect(client().deleteBranch({ ...ref, branch: "gone" })).rejects.toMatchObject({ status: 422 });
  });

  it("replacing a file needs its current sha", async () => {
    const github = client();
    const write = { ...ref, path: "README.md", branch: "main", message: "m", contentBase64: "eA==" };
    await expect(github.putFile(write)).rejects.toMatchObject({ status: 422 });
    await expect(github.putFile({ ...write, sha: "0".repeat(40) })).rejects.toMatchObject({ status: 409 });
    const current = await github.getFile({ ...ref, path: "README.md" });
    expect(current.sha).toBe(gitBlobSha(Buffer.from("# acme/web\n\nThe Acme customer dashboard.\n")));
    await expect(github.putFile({ ...write, sha: current.sha })).resolves.toMatchObject({
      contentSha: gitBlobSha(Buffer.from("x")),
    });
  });

  it("search needs is:issue or is:pull-request", async () => {
    await expect(client().searchIssues({ q: "deploy", perPage: 10, page: 1 })).rejects.toMatchObject({ status: 422 });
  });

  it("finds repositories case-insensitively, as GitHub does", async () => {
    await expect(client().getRepo({ owner: "ACME", repo: "Web" })).resolves.toMatchObject({ fullName: "acme/web" });
    await expect(client().getRepo({ owner: "acme", repo: "nope" })).rejects.toBeInstanceOf(GitHubApiError);
  });

  it("rejects a seed without its default branch, and duplicates", () => {
    expect(
      () =>
        new FakeGitHubClient({
          repos: [{ owner: "o", name: "r", visibility: "public", defaultBranch: "main", branches: {} }],
        }),
    ).toThrow(/no default branch/);
    expect(() => new FakeGitHubClient({ repos: [...demoRepos(), ...demoRepos()] })).toThrow(/Duplicate/);
  });

  it("gitBlobSha matches git's blob id", () => {
    // `printf 'hello\n' | git hash-object --stdin`
    expect(gitBlobSha(Buffer.from("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });
});
