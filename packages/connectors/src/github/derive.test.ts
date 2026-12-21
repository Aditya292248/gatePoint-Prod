// Argument validation and the facts derive computes. Policies key on these facts ("only these repos",
// "never the default branch", workflow files), so an argument that slips past them is a policy bypass.
import { describe, expect, it, vi } from "vitest";

import { deriveFacts, derivePolicyInputs, type AnyActionDefinition } from "../types.js";
import {
  commitFile,
  createIssue,
  createPullRequest,
  deleteBranch,
  codeSearchQuery,
  getFile,
  issueSearchQuery,
  listBranches,
  listCommits,
  listPullRequests,
  mergePullRequest,
  reviewPullRequest,
  searchCode,
  searchIssues,
  touchesWorkflows,
  updateIssue,
} from "./actions.js";
import { GitHubApiError } from "./client.js";
import { FakeGitHubClient } from "./fake.js";
import {
  demoRepos,
  GITHUB_DEMO_DEPS_BRANCH,
  GITHUB_DEMO_DEPS_PULL,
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

describe("the newer actions' facts and arguments", () => {
  const MERGE = { repo: "acme/web", pullNumber: GITHUB_DEMO_DEPS_PULL };

  it("github.update_issue: closes_issue is set only by a call that closes", async () => {
    const { facts } = setup();
    expect(await facts(updateIssue, { repo: "Acme/Web", issueNumber: 41, state: "closed" })).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      closes_issue: true,
    });
    expect(await facts(updateIssue, { repo: "acme/web", issueNumber: 41, state: "open" })).toMatchObject({
      closes_issue: false,
    });
    expect(await facts(updateIssue, { repo: "acme/web", issueNumber: 41, labels: [] })).toMatchObject({
      closes_issue: false,
    });
  });

  it("github.update_issue refuses a call that changes nothing, or a reason without closing", () => {
    const parse = (args: object) => updateIssue.args.safeParse({ repo: "acme/web", issueNumber: 41, ...args });
    expect(parse({}).success).toBe(false);
    expect(parse({ stateReason: "not_planned" }).success).toBe(false);
    expect(parse({ state: "open", stateReason: "completed" }).success).toBe(false);
    expect(parse({ state: "closed", stateReason: "not_planned" }).success).toBe(true);
    expect(parse({ labels: [] }).success).toBe(true);
    expect(parse({ title: "two\nlines" }).success).toBe(false);
  });

  it("github.review_pull_request: approves only for an approval", async () => {
    const { facts } = setup();
    const review = (event: string, body = "Looks fine") =>
      facts(reviewPullRequest, { repo: "acme/web", pullNumber: GITHUB_DEMO_DEPS_PULL, event, body });
    expect(await review("APPROVE", "")).toMatchObject({ approves: true });
    expect(await review("COMMENT")).toMatchObject({ approves: false });
    expect(await review("REQUEST_CHANGES")).toMatchObject({ approves: false });
  });

  // Required negative case: an approving review must land on the commit the reviewer saw, not on one
  // pushed while it waited for approval.
  it("github.review_pull_request: a push after policy decided changes the target, and the review names the old head", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: [] };
    const args = reviewPullRequest.args.parse({
      repo: "ACME/web",
      pullNumber: GITHUB_DEMO_DEPS_PULL,
      event: "APPROVE",
    });
    const decided = await derivePolicyInputs(reviewPullRequest, args, ctx);
    const head = client.branchSha("acme/web", GITHUB_DEMO_DEPS_BRANCH);
    expect(decided.target).toEqual({ repo: "acme/web", headSha: head });
    client.pushCommit("acme/web", GITHUB_DEMO_DEPS_BRANCH, "Another change");
    // The gateway re-checks an approved call this way: a different target needs a fresh approval.
    expect((await derivePolicyInputs(reviewPullRequest, args, ctx)).target).not.toEqual(decided.target);
    await reviewPullRequest.execute({ ...ctx, target: decided.target }, args);
    expect(client.reviews.map((review) => review.commitId)).toEqual([head]);
    await expect(reviewPullRequest.execute(ctx, args)).rejects.toThrow(/needs the target/);
  });

  // Required negative case: the base branch a merge lands on is GitHub's, not anything the agent says,
  // so "ask before the default branch" holds for every merge into main.
  it("github.merge_pull_request: the base branch and head commit come from GitHub", async () => {
    const { client } = setup();
    const inputs = await derivePolicyInputs(mergePullRequest, mergePullRequest.args.parse(MERGE), {
      client,
      tenantVerifiedDomains: [],
    });
    expect(inputs.facts).toEqual({
      repo: "acme/web",
      repo_visibility: "private",
      target_branch: "main",
      is_default_branch: true,
    });
    expect(inputs.target).toEqual({
      repo: "acme/web",
      branch: "main",
      headSha: client.branchSha("acme/web", GITHUB_DEMO_DEPS_BRANCH),
    });
    // The agent cannot name the base: there is no such argument.
    expect(mergePullRequest.args.safeParse({ ...MERGE, base: "release" }).success).toBe(false);
  });

  it("github.merge_pull_request: a push after policy decided changes the target, and the old one cannot merge", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: [] };
    const args = mergePullRequest.args.parse(MERGE);
    const decided = await derivePolicyInputs(mergePullRequest, args, ctx);
    client.pushCommit("acme/web", GITHUB_DEMO_DEPS_BRANCH, "Another change");
    const again = await derivePolicyInputs(mergePullRequest, args, ctx);
    // The gateway re-checks an approved call this way: a different target needs a fresh approval.
    expect(again.target).not.toEqual(decided.target);
    // Run with the target the reviewer saw, GitHub refuses the moved head.
    await expect(mergePullRequest.execute({ ...ctx, target: decided.target }, args)).rejects.toMatchObject({
      status: 409,
    });
    expect(client.merges).toHaveLength(0);
  });

  it("github.merge_pull_request refuses to execute without the target policy decided on", async () => {
    const { client } = setup();
    const args = mergePullRequest.args.parse(MERGE);
    await expect(mergePullRequest.execute({ client, tenantVerifiedDomains: [] }, args)).rejects.toThrow(
      /needs the target/,
    );
    await expect(
      mergePullRequest.execute(
        { client, tenantVerifiedDomains: [], target: { repo: "acme/web", branch: "main" } },
        args,
      ),
    ).rejects.toThrow(/needs the target/);
    expect(client.merges).toHaveLength(0);
  });

  it("github.search_code: the repository searched, or every one", async () => {
    const { facts } = setup();
    expect(await facts(searchCode, { query: "token", repo: "ACME/Web" })).toEqual({
      repo: "acme/web",
      searches_all_repos: false,
    });
    expect(await facts(searchCode, { query: "token" })).toEqual({ repo: "", searches_all_repos: true });
  });

  // Required negative case: a scope qualifier in the query would search repositories the repo fact
  // does not name, past an "Only these repos" rule.
  it("github.search_code refuses repo:, org: and user: in the query", () => {
    for (const query of [
      "token repo:evil/x",
      "org:acme token",
      "token -repo:acme/web",
      "token USER:someone",
      "token OR (repo:evil/x)",
    ]) {
      expect(searchCode.args.safeParse({ query, repo: "acme/web" }).success, query).toBe(false);
    }
    expect(searchCode.args.safeParse({ query: "token path:src language:ts" }).success).toBe(true);
  });

  it("github.search_code returns only hits from the repository named", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: [] };
    const hits = [
      { repo: "acme/web", path: "a.ts", sha: "1", htmlUrl: "x" },
      { repo: "acme/docs", path: "b.md", sha: "2", htmlUrl: "y" },
    ];
    const spy = vi.spyOn(client, "searchCode").mockResolvedValue({ totalCount: 2, items: hits });
    const args = searchCode.args.parse({ query: "token", repo: "Acme/Web" });
    expect((await searchCode.execute(ctx, args)).items).toEqual([hits[0]]);
    expect(spy).toHaveBeenCalledWith({ q: "token repo:Acme/Web", perPage: 20, page: 1 });
  });

  it("list_pull_requests, list_branches and list_commits name no next page past the last one they accept", async () => {
    const { client } = setup();
    const ctx = { client, tenantVerifiedDomains: [] };
    vi.spyOn(client, "listPullRequests").mockResolvedValue({ pulls: [], hasMore: true });
    vi.spyOn(client, "listBranches").mockResolvedValue({ branches: [], hasMore: true });
    vi.spyOn(client, "listCommits").mockResolvedValue({ commits: [], hasMore: true });
    for (const action of [listPullRequests, listBranches, listCommits] as AnyActionDefinition[]) {
      const next = (page: number) =>
        action.execute(ctx, action.args.parse({ repo: "acme/web", page })) as Promise<{ nextPage?: number }>;
      expect((await next(99)).nextPage, action.id).toBe(100);
      expect((await next(100)).nextPage, action.id).toBeUndefined();
      expect(action.args.safeParse({ repo: "acme/web", page: 101 }).success, action.id).toBe(false);
    }
  });

  it("codeSearchQuery scopes to a repository", () => {
    expect(codeSearchQuery({ query: " createClient path:src ", repo: "acme/web" })).toBe(
      "createClient path:src repo:acme/web",
    );
    expect(codeSearchQuery({ query: "createClient" })).toBe("createClient");
  });
});
