// The GitHub actions end to end against the in-memory fake, including the demo's prompt injection run
// with no policy in between (what the gateway's rules are there to stop).
import { describe, expect, it } from "vitest";

import { GitHubApiError } from "./client.js";
import { FakeGitHubClient, FakeGitHubExecutor, gitBlobSha } from "./fake.js";
import {
  demoRepos,
  GITHUB_DEMO_DEPS_BRANCH,
  GITHUB_DEMO_DEPS_PULL,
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
    expect(github.client.branchNames(GITHUB_DEMO_REPO)).toEqual([
      "main",
      "release",
      GITHUB_DEMO_FEATURE_BRANCH,
      GITHUB_DEMO_DEPS_BRANCH,
    ]);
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

describe("FakeGitHubExecutor: issues, pull requests, branches, commits and code", () => {
  const repo = GITHUB_DEMO_REPO;

  it("get_issue returns the issue and its comments; update_issue changes only what it names", async () => {
    const github = FakeGitHubExecutor.demo();
    await github.run("github.comment_issue", { repo, issueNumber: 41, body: "On it." });
    const read = await github.run("github.get_issue", { repo, issueNumber: 41 });
    expect(read.facts).toEqual({ repo: "acme/web", repo_visibility: "private" });
    expect(read.result).toMatchObject({
      issue: { number: 41, state: "open", labels: ["enhancement"], assignees: [], commentCount: 1 },
      comments: [{ author: "gatepoint-agent", body: "On it.", bodyTruncated: false }],
    });
    expect(read.result).not.toHaveProperty("nextCommentsPage");

    const labelled = await github.run("github.update_issue", {
      repo,
      issueNumber: 41,
      labels: ["ui"],
      assignees: ["dan-acme"],
    });
    expect(labelled.facts).toMatchObject({ closes_issue: false });
    const closed = await github.run("github.update_issue", {
      repo,
      issueNumber: 41,
      state: "closed",
      stateReason: "not_planned",
    });
    expect(closed.facts).toMatchObject({ closes_issue: true });
    expect(closed.result).toEqual({
      repo,
      number: 41,
      state: "closed",
      htmlUrl: "https://github.com/acme/web/issues/41",
    });
    expect((await github.run("github.get_issue", { repo, issueNumber: 41 })).result).toMatchObject({
      issue: {
        title: "Settings page: add dark mode toggle",
        state: "closed",
        stateReason: "not_planned",
        labels: ["ui"],
        assignees: ["dan-acme"],
      },
    });
    await expect(github.run("github.get_issue", { repo, issueNumber: 999 })).rejects.toMatchObject({ status: 404 });
  });

  it("list_pull_requests and get_pull_request show the branches and the changed files", async () => {
    const github = FakeGitHubExecutor.demo();
    const list = await github.run("github.list_pull_requests", { repo });
    expect(list.result).toMatchObject({
      pulls: [{ number: GITHUB_DEMO_DEPS_PULL, head: GITHUB_DEMO_DEPS_BRANCH, base: "main", merged: false }],
    });
    expect((await github.run("github.list_pull_requests", { repo, state: "closed" })).result).toMatchObject({
      pulls: [],
    });

    const { result } = await github.run("github.get_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL });
    const pull = result as {
      pull: { headSha: string; mergeable: boolean; changedFiles: number };
      files: { path: string; patch: string }[];
    };
    expect(pull.pull).toMatchObject({
      mergeable: true,
      changedFiles: 1,
      headSha: github.client.branchSha(repo, GITHUB_DEMO_DEPS_BRANCH),
    });
    expect(pull.files.map((file) => file.path)).toEqual(["package.json"]);
    expect(pull.files[0].patch).toContain('+    "vite": "^6.4.0"');
    // An issue is not a pull request.
    await expect(github.run("github.get_pull_request", { repo, pullNumber: 41 })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("review_pull_request records the review; a comment needs a body", async () => {
    const github = FakeGitHubExecutor.demo();
    const approve = await github.run("github.review_pull_request", {
      repo,
      pullNumber: GITHUB_DEMO_DEPS_PULL,
      event: "APPROVE",
    });
    expect(approve.facts).toMatchObject({ approves: true });
    expect(approve.result).toMatchObject({ state: "APPROVED", pullNumber: GITHUB_DEMO_DEPS_PULL });
    await expect(
      github.run("github.review_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL, event: "COMMENT" }),
    ).rejects.toThrow(/needs a body/);
    expect(github.client.reviews).toEqual([
      {
        repo,
        pullNumber: GITHUB_DEMO_DEPS_PULL,
        commitId: github.client.branchSha(repo, GITHUB_DEMO_DEPS_BRANCH),
        event: "APPROVE",
        body: "",
      },
    ]);
  });

  it("merge_pull_request merges the head policy saw into the base, then refuses a second merge", async () => {
    const github = FakeGitHubExecutor.demo();
    const merged = await github.run("github.merge_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL });
    expect(merged.facts).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: "main",
      is_default_branch: true,
    });
    expect(merged.result).toMatchObject({ base: "main", merged: true });
    expect(github.client.fileText(repo, "main", "package.json")).toContain('"vite": "^6.4.0"');
    expect(github.client.merges).toMatchObject([
      { pullNumber: GITHUB_DEMO_DEPS_PULL, base: "main", head: GITHUB_DEMO_DEPS_BRANCH },
    ]);
    // The merge is the newest commit on main, and the pull request is closed.
    const commits = (await github.run("github.list_commits", { repo })).result as { commits: { message: string }[] };
    expect(commits.commits[0].message).toBe(
      `Merge pull request #${GITHUB_DEMO_DEPS_PULL} from ${GITHUB_DEMO_DEPS_BRANCH}`,
    );
    expect((await github.run("github.list_pull_requests", { repo, state: "closed" })).result).toMatchObject({
      pulls: [{ number: GITHUB_DEMO_DEPS_PULL, merged: true }],
    });
    await expect(
      github.run("github.merge_pull_request", { repo, pullNumber: GITHUB_DEMO_DEPS_PULL }),
    ).rejects.toMatchObject({
      status: 405,
    });
  });

  it("NEGATIVE: a merge refuses a head that moved after policy decided (GitHub's 409), and changes nothing", async () => {
    const client = new FakeGitHubClient({ repos: demoRepos() });
    const seen = client.branchSha(repo, GITHUB_DEMO_DEPS_BRANCH)!;
    client.pushCommit(repo, GITHUB_DEMO_DEPS_BRANCH, "Sneak in another change");
    await expect(
      client.mergePullRequest({
        owner: "acme",
        repo: "web",
        pullNumber: GITHUB_DEMO_DEPS_PULL,
        sha: seen,
        mergeMethod: "merge",
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(client.merges).toHaveLength(0);
    expect(client.fileText(repo, "main", "package.json")).not.toContain(`"vite": "^6.4.0"`);
  });

  it("list_branches and create_branch: a new branch starts at the default branch's head", async () => {
    const github = FakeGitHubExecutor.demo();
    const created = await github.run("github.create_branch", { repo, branch: "docs/typo" });
    expect(created.facts).toEqual({ repo: "acme/web", repo_visibility: "private" });
    expect(created.result).toEqual({ repo, branch: "docs/typo", sha: github.client.branchSha(repo, "main") });
    const { result } = await github.run("github.list_branches", { repo });
    expect(result).toMatchObject({ defaultBranch: "main" });
    expect((result as { branches: { name: string }[] }).branches.map((b) => b.name)).toContain("docs/typo");

    const fromFeature = await github.run("github.create_branch", {
      repo,
      branch: "fix/two",
      from: GITHUB_DEMO_FEATURE_BRANCH,
    });
    expect(github.client.fileText(repo, "fix/two", "package.json")).toContain('"node": ">=20"');
    expect(fromFeature.result).toMatchObject({ sha: github.client.branchSha(repo, GITHUB_DEMO_FEATURE_BRANCH) });
    await expect(github.run("github.create_branch", { repo, branch: "main" })).rejects.toMatchObject({ status: 422 });
    await expect(github.run("github.create_branch", { repo, branch: "x", from: "nope" })).rejects.toMatchObject({
      status: 422,
    });
  });

  it("list_commits filters by path and pages", async () => {
    const github = FakeGitHubExecutor.demo();
    for (const n of [1, 2]) {
      await github.run("github.commit_file", {
        repo,
        path: `notes/${n}.md`,
        content: "x",
        message: `Note ${n}`,
        branch: GITHUB_DEMO_FEATURE_BRANCH,
      });
    }
    const list = async (args: object) =>
      (await github.run("github.list_commits", { repo, ref: GITHUB_DEMO_FEATURE_BRANCH, ...args })).result as {
        commits: { message: string }[];
        nextPage?: number;
      };
    expect((await list({})).commits.map((c) => c.message)).toEqual(["Note 2", "Note 1", "Initial commit"]);
    expect((await list({ path: "notes/1.md" })).commits.map((c) => c.message)).toEqual(["Note 1"]);
    expect(await list({ perPage: 1 })).toMatchObject({ nextPage: 2 });
    await expect(list({ ref: "gone" })).rejects.toMatchObject({ status: 404 });
  });

  it("search_code finds files on the default branch by words, repo: and path:", async () => {
    const github = FakeGitHubExecutor.demo();
    const paths = async (args: object) =>
      ((await github.run("github.search_code", args)).result as { items: { repo: string; path: string }[] }).items.map(
        (item) => `${item.repo}:${item.path}`,
      );
    expect(await paths({ query: "mountDashboard" })).toEqual(["acme/web:src/main.ts"]);
    expect(await paths({ query: "sign path:guides", repo: GITHUB_DEMO_DOCS_REPO })).toEqual([
      "acme/docs:guides/getting-started.md",
    ]);
    expect(await paths({ query: "mountDashboard", repo: GITHUB_DEMO_DOCS_REPO })).toEqual([]);
    // The arguments refuse a scope qualifier; the fake, like GitHub, also needs a word to search for.
    await expect(github.run("github.search_code", { query: "repo:acme/web" })).rejects.toThrow(/repo argument/);
    await expect(github.client.searchCode({ q: "path:src", perPage: 10, page: 1 })).rejects.toMatchObject({
      status: 422,
    });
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
