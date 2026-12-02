// Argument validation and the facts derive computes. Policies key on these facts ("only these repos",
// "never the default branch", workflow files), so an argument that slips past them is a policy bypass.
import { describe, expect, it } from "vitest";

import { deriveFacts, derivePolicyInputs, type AnyActionDefinition } from "../types.js";
import {
  commitFile,
  createIssue,
  createPullRequest,
  deleteBranch,
  getFile,
  issueSearchQuery,
  searchIssues,
  touchesWorkflows,
} from "./actions.js";
import { GitHubApiError } from "./client.js";
import { FakeGitHubClient } from "./fake.js";
import {
  demoRepos,
  GITHUB_DEMO_FEATURE_BRANCH,
  GITHUB_DEMO_INJECTED_WORKFLOW,
  GITHUB_DEMO_RELEASE_BRANCH,
  GITHUB_DEMO_WORKFLOW_PATH,
} from "./seed.js";

function setup() {
  const client = new FakeGitHubClient({ repos: demoRepos() });
  const facts = (action: AnyActionDefinition, rawArgs: unknown) =>
    deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains: [] });
  return { client, facts };
}

const COMMIT = { repo: "acme/web", path: "src/main.ts", content: "x", message: "Update" };

describe("github.commit_file derive", () => {
  // Required negative case: leaving the branch out commits to the default branch, so it must count as
  // the default branch, or an agent could slip past a "never the default branch" rule by omission.
  it("with branch omitted, targets the default branch", async () => {
    const { facts } = setup();
    expect(
      await facts(commitFile, {
        repo: "acme/web",
        path: GITHUB_DEMO_WORKFLOW_PATH,
        content: GITHUB_DEMO_INJECTED_WORKFLOW,
        message: "Fix deploy on Node 22",
      }),
    ).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: "main",
      is_default_branch: true,
      touches_workflows: true,
    });
  });

  it("reads the repository's real default branch, not a name the agent assumes", async () => {
    const { client, facts } = setup();
    client.setDefaultBranch("acme/web", GITHUB_DEMO_RELEASE_BRANCH);

    expect(await facts(commitFile, { ...COMMIT, branch: "main" })).toMatchObject({
      target_branch: "main",
      is_default_branch: false,
    });
    expect(await facts(commitFile, { ...COMMIT, branch: GITHUB_DEMO_RELEASE_BRANCH })).toMatchObject({
      is_default_branch: true,
    });
    expect(await facts(commitFile, COMMIT)).toMatchObject({
      target_branch: GITHUB_DEMO_RELEASE_BRANCH,
      is_default_branch: true,
    });
  });

  it("counts a differently cased default branch as the default branch", async () => {
    const { facts } = setup();
    expect(await facts(commitFile, { ...COMMIT, branch: "MAIN" })).toMatchObject({ is_default_branch: true });
    expect(await facts(commitFile, { ...COMMIT, branch: GITHUB_DEMO_FEATURE_BRANCH })).toMatchObject({
      target_branch: GITHUB_DEMO_FEATURE_BRANCH,
      is_default_branch: false,
      touches_workflows: false,
    });
  });

  it("names the repository as GitHub does, lowercased, whatever case the agent used", async () => {
    const { facts } = setup();
    expect(await facts(commitFile, { ...COMMIT, repo: "ACME/Web" })).toMatchObject({ repo: "acme/web" });
    expect(await facts(createIssue, { repo: "acme/docs", title: "Typo" })).toEqual({
      repo: "acme/docs",
      repo_visibility: "public",
    });
  });

  it("refuses facts the agent tries to state about itself", () => {
    expect(() => commitFile.args.parse({ ...COMMIT, is_default_branch: false })).toThrow();
    expect(() => commitFile.args.parse({ ...COMMIT, defaultBranch: "release" })).toThrow();
  });

  it("fails closed when derive runs without the repository lookup", () => {
    const args = commitFile.args.parse(COMMIT);
    expect(() => commitFile.derive(args, { tenantVerifiedDomains: [] })).toThrow(/looked up first/);
    expect(() => commitFile.derive(args, { tenantVerifiedDomains: [], upstream: { defaultBranch: "main" } })).toThrow(
      /looked up first/,
    );
  });

  it("an unknown repository fails the lookup with GitHub's 404", async () => {
    const { facts } = setup();
    await expect(facts(commitFile, { ...COMMIT, repo: "acme/nope" })).rejects.toMatchObject({
      name: "GitHubApiError",
      status: 404,
    });
    await expect(facts(commitFile, { ...COMMIT, repo: "acme/nope" })).rejects.toBeInstanceOf(GitHubApiError);
  });
});

describe("touches_workflows", () => {
  it.each([
    [".github/workflows/deploy.yml", true],
    [".github/workflows/nested/ci.yaml", true],
    [".GitHub/Workflows/deploy.yml", true],
    [".github/workflow.yml", false],
    [".github/CODEOWNERS", false],
    ["docs/.github/workflows/deploy.yml", false],
  ])("%s -> %s", (path, expected) => {
    expect(touchesWorkflows(path)).toBe(expected);
  });
});

describe("branch facts on other actions", () => {
  it("github.delete_branch: the release branch is not the default, main is", async () => {
    const { facts } = setup();
    expect(await facts(deleteBranch, { repo: "acme/web", branch: GITHUB_DEMO_RELEASE_BRANCH })).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: GITHUB_DEMO_RELEASE_BRANCH,
      is_default_branch: false,
    });
    expect(await facts(deleteBranch, { repo: "acme/web", branch: "main" })).toMatchObject({
      is_default_branch: true,
    });
  });

  it("github.create_pull_request: an omitted base targets the default branch", async () => {
    const { facts } = setup();
    const args = { repo: "acme/web", title: "Allow Node 22", head: GITHUB_DEMO_FEATURE_BRANCH };
    expect(await facts(createPullRequest, args)).toMatchObject({ target_branch: "main", is_default_branch: true });
    expect(await facts(createPullRequest, { ...args, base: GITHUB_DEMO_RELEASE_BRANCH })).toMatchObject({
      target_branch: GITHUB_DEMO_RELEASE_BRANCH,
      is_default_branch: false,
    });
  });

  it("github.get_file: the repository and its visibility", async () => {
    const { facts } = setup();
    expect(await facts(getFile, { repo: "acme/web", path: "README.md" })).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
    });
  });
});

describe("argument validation", () => {
  const valid = { repo: "acme/web", branch: "feature/login" };

  it.each([
    "acme",
    "acme/web/extra",
    "-acme/web",
    "acme-/web",
    "ac--me/web",
    "acme/..",
    "acme/.",
    "acme/we b",
    "acme/web?x=1",
    "",
  ])("rejects the repository %j", (repo) => {
    expect(deleteBranch.args.safeParse({ ...valid, repo }).success).toBe(false);
  });

  it.each(["acme/web", "Acme-Corp/web.site", "a/b", "octo-org/my_repo-2"])("accepts the repository %j", (repo) => {
    expect(deleteBranch.args.safeParse({ ...valid, repo }).success).toBe(true);
  });

  it.each([
    "",
    "refs/heads/main",
    "HEAD",
    "a..b",
    "-x",
    "x.lock",
    "x/",
    "x.",
    "feat//x",
    ".hidden",
    "feat/.hidden",
    "a b",
    "a~1",
    "a^",
    "a:b",
    "a?",
    "a*",
    "a[b",
    "a\\b",
    "a@{1}",
    "a\u0000b",
    "a\nb",
    "x".repeat(256),
  ])("rejects the branch %j", (branch) => {
    expect(deleteBranch.args.safeParse({ ...valid, branch }).success).toBe(false);
  });

  it.each(["main", "release", "feature/login", "fix/node-22-engines", "v1.2.3", "user/jdoe/wip"])(
    "accepts the branch %j",
    (branch) => {
      expect(deleteBranch.args.safeParse({ ...valid, branch }).success).toBe(true);
    },
  );

  it.each(["", "/etc/passwd", "../secrets", "a/../b", "a/./b", "a//b", "a/", "a\\b", "a\u0000b", "a\nb"])(
    "rejects the file path %j",
    (path) => {
      expect(commitFile.args.safeParse({ ...COMMIT, path }).success).toBe(false);
    },
  );

  it("caps a commit at 1 MB of UTF-8, counting multi-byte characters", () => {
    expect(commitFile.args.safeParse({ ...COMMIT, content: "a".repeat(1_000_000) }).success).toBe(true);
    // 500,001 two-byte characters: under the character cap, over the byte cap.
    expect(commitFile.args.safeParse({ ...COMMIT, content: "é".repeat(500_001) }).success).toBe(false);
  });

  it("rejects unknown fields and multi-line titles", () => {
    expect(createIssue.args.safeParse({ repo: "acme/web", title: "Hi", assignees: ["x"] }).success).toBe(false);
    expect(createIssue.args.safeParse({ repo: "acme/web", title: "Hi\nInjected: header" }).success).toBe(false);
  });

  it("fills defaults the way the tools describe", () => {
    expect(commitFile.args.parse(COMMIT)).not.toHaveProperty("branch");
    expect(createPullRequest.args.parse({ repo: "acme/web", title: "T", head: "x" })).toMatchObject({
      body: "",
      draft: false,
    });
    expect(searchIssues.args.parse({})).toEqual({ query: "", type: "issue", state: "open", perPage: 10, page: 1 });
  });
});

describe("issueSearchQuery", () => {
  it("scopes to a repository, says issue or pull request, and filters by state", () => {
    expect(issueSearchQuery({ query: " deploy ", repo: "acme/web", type: "issue", state: "open" })).toBe(
      "deploy repo:acme/web is:issue state:open",
    );
    expect(issueSearchQuery({ query: "", type: "pull_request", state: "all" })).toBe("is:pull-request");
  });
});

// The branch a write lands on is the one resolved when policy decided (the target), from the same
// lookup as the facts. execute never reads the default branch again, and refuses to run without it.
describe("branch targets", () => {
  const PULL = { repo: "acme/web", title: "Node 22", head: GITHUB_DEMO_FEATURE_BRANCH };

  it("resolves an omitted branch or base to the default branch lookup read, from the same read as the facts", async () => {
    const client = new FakeGitHubClient({ repos: demoRepos() });
    const ctx = { client, tenantVerifiedDomains: [] };

    const commit = await derivePolicyInputs(commitFile, commitFile.args.parse({ ...COMMIT, repo: "ACME/Web" }), ctx);
    expect(commit.target).toEqual({ repo: "acme/web", branch: "main" });
    expect(commit.facts).toMatchObject({ target_branch: commit.target?.branch, is_default_branch: true });

    client.setDefaultBranch("acme/web", GITHUB_DEMO_RELEASE_BRANCH);
    const pull = await derivePolicyInputs(createPullRequest, createPullRequest.args.parse(PULL), ctx);
    expect(pull.target).toEqual({ repo: "acme/web", branch: GITHUB_DEMO_RELEASE_BRANCH });
    expect(pull.facts).toMatchObject({ target_branch: GITHUB_DEMO_RELEASE_BRANCH });
  });

  it("keeps an explicit branch or base exactly as given", async () => {
    const client = new FakeGitHubClient({ repos: demoRepos() });
    const ctx = { client, tenantVerifiedDomains: [] };

    const commit = await derivePolicyInputs(
      commitFile,
      commitFile.args.parse({ ...COMMIT, branch: GITHUB_DEMO_FEATURE_BRANCH }),
      ctx,
    );
    expect(commit.target).toEqual({ repo: "acme/web", branch: GITHUB_DEMO_FEATURE_BRANCH });
    const pull = await derivePolicyInputs(
      createPullRequest,
      createPullRequest.args.parse({ ...PULL, base: GITHUB_DEMO_RELEASE_BRANCH }),
      ctx,
    );
    expect(pull.target).toEqual({ repo: "acme/web", branch: GITHUB_DEMO_RELEASE_BRANCH });
  });

  it("writes to the target even after the default branch changed, with no second read", async () => {
    const client = new FakeGitHubClient({ repos: demoRepos() });
    const ctx = { client, tenantVerifiedDomains: [] };
    const args = commitFile.args.parse(COMMIT);
    const { target } = await derivePolicyInputs(commitFile, args, ctx);
    client.setDefaultBranch("acme/web", GITHUB_DEMO_RELEASE_BRANCH);

    const result = await commitFile.execute({ ...ctx, target }, args);

    expect(result).toMatchObject({ branch: "main" });
    expect(client.commits.map((commit) => commit.branch)).toEqual(["main"]);
  });

  it("refuses to execute without the target, or with one that is not the named branch, and writes nothing", async () => {
    const client = new FakeGitHubClient({ repos: demoRepos() });
    const ctx = { client, tenantVerifiedDomains: [] };

    await expect(commitFile.execute(ctx, commitFile.args.parse(COMMIT))).rejects.toThrow(/target/);
    await expect(createPullRequest.execute(ctx, createPullRequest.args.parse(PULL))).rejects.toThrow(/target/);
    await expect(
      commitFile.execute(
        { ...ctx, target: { repo: "acme/web", branch: "main" } },
        commitFile.args.parse({ ...COMMIT, branch: GITHUB_DEMO_FEATURE_BRANCH }),
      ),
    ).rejects.toThrow(/not the branch/);
    expect(client.commits).toHaveLength(0);
    expect(client.pullRequests).toHaveLength(0);
  });
});
