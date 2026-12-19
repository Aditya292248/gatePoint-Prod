// The repository and branch facts on their boundaries, with GitHub answering lookup in ways the demo
// seed does not: a renamed repository, a default branch that is not "main", and a lookup that fails or
// answers with something unusable. A wrong fact here lets a write past "only these repos" or "ask
// before the default branch", so a lookup that cannot be trusted must stop the call before any write.
import type { Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { json, startUpstream, stopUpstream, type RecordedRequest } from "../testServer.js";
import { deriveFacts, derivePolicyInputs, runAction, type AnyActionDefinition } from "../types.js";
import { commitFile, createIssue, createPullRequest, deleteBranch, getFile } from "./actions.js";
import { createGitHubClient, GitHubApiError, type GitHubClient, type GitHubRepo } from "./client.js";

const REPO: GitHubRepo = {
  owner: "acme",
  name: "web",
  fullName: "acme/web",
  defaultBranch: "main",
  visibility: "private",
  description: "",
  archived: false,
  htmlUrl: "https://github.com/acme/web",
};

// A client whose getRepo answers `repo` (or throws it) and whose every other method fails the test.
function lookupOnly(repo: Partial<GitHubRepo> | Error): GitHubClient {
  const unexpected = () => {
    throw new Error("only getRepo may be called");
  };
  return {
    getRepo: async () => {
      if (repo instanceof Error) throw repo;
      return { ...REPO, ...repo } as GitHubRepo;
    },
    listRepos: unexpected,
    getFile: unexpected,
    searchIssues: unexpected,
    createIssue: unexpected,
    createIssueComment: unexpected,
    createPullRequest: unexpected,
    putFile: unexpected,
    deleteBranch: unexpected,
  };
}

function facts(action: AnyActionDefinition<GitHubClient>, client: GitHubClient, rawArgs: unknown) {
  return deriveFacts(action, action.args.parse(rawArgs), { client, tenantVerifiedDomains: [] });
}

const COMMIT = { repo: "acme/web", path: "src/a.ts", content: "x", message: "m" };

describe("default branch boundaries", () => {
  it("a branch that only starts with the default branch's name is not the default branch", async () => {
    const client = lookupOnly({});
    for (const branch of ["main-old", "main/hotfix", "mainline", "xmain"]) {
      expect(await facts(commitFile, client, { ...COMMIT, branch }), branch).toMatchObject({
        target_branch: branch,
        is_default_branch: false,
      });
    }
  });

  it("compares with GitHub's default branch in any case, either way round", async () => {
    const client = lookupOnly({ defaultBranch: "Main" });
    expect(await facts(deleteBranch, client, { repo: "acme/web", branch: "main" })).toMatchObject({
      is_default_branch: true,
    });
    expect(await facts(commitFile, client, COMMIT)).toMatchObject({ target_branch: "Main", is_default_branch: true });
  });

  it("a default branch with a slash matches only in full", async () => {
    const client = lookupOnly({ defaultBranch: "release/2026" });
    expect(await facts(commitFile, client, { ...COMMIT, branch: "release/2026" })).toMatchObject({
      is_default_branch: true,
    });
    expect(await facts(commitFile, client, { ...COMMIT, branch: "release" })).toMatchObject({
      is_default_branch: false,
    });
    expect(await facts(createPullRequest, client, { repo: "acme/web", title: "t", head: "x" })).toMatchObject({
      target_branch: "release/2026",
      is_default_branch: true,
    });
  });

  it("an explicit base equal to the default is the default; the head never is the target", async () => {
    const client = lookupOnly({});
    const pull = { repo: "acme/web", title: "t" };
    expect(await facts(createPullRequest, client, { ...pull, head: "feature/x", base: "main" })).toMatchObject({
      is_default_branch: true,
    });
    expect(await facts(createPullRequest, client, { ...pull, head: "main", base: "release" })).toMatchObject({
      target_branch: "release",
      is_default_branch: false,
    });
  });

  it("the default branch cannot be named as a full ref, so no spelling of it escapes the comparison", () => {
    for (const branch of ["refs/heads/main", "heads/../main", "main/", " main", "main\t"]) {
      expect(deleteBranch.args.safeParse({ repo: "acme/web", branch }).success, branch).toBe(false);
      expect(commitFile.args.safeParse({ ...COMMIT, branch }).success, branch).toBe(false);
      expect(createPullRequest.args.safeParse({ repo: "acme/web", title: "t", head: "x", base: branch }).success).toBe(
        false,
      );
    }
    expect(getFile.args.safeParse({ repo: "acme/web", path: "a", ref: "refs/heads/main" }).success).toBe(false);
  });
});

describe("repository name", () => {
  it("is the name GitHub answers with, lowercased, when the agent used an old name", async () => {
    const client = lookupOnly({ owner: "Acme-Corp", name: "Website", fullName: "Acme-Corp/Website" });
    const commit = await derivePolicyInputs(commitFile, commitFile.args.parse({ ...COMMIT, repo: "acme/old-web" }), {
      client,
      tenantVerifiedDomains: [],
    });
    expect(commit.facts).toMatchObject({ repo: "acme-corp/website" });
    // The write goes to the repository policy saw, not the name the agent typed.
    expect(commit.target).toEqual({ repo: "Acme-Corp/Website", branch: "main" });
    expect(await facts(createIssue, client, { repo: "acme/old-web", title: "t" })).toEqual({
      repo: "acme-corp/website",
      repo_visibility: "private",
    });
  });
});

describe("lookup fails closed", () => {
  it.each([
    ["an empty default branch", { defaultBranch: "" }],
    ["an unknown visibility", { visibility: "secret" }],
    ["a missing full name", { fullName: "" }],
  ])("refuses facts for %s", async (_label, repo) => {
    await expect(facts(commitFile, lookupOnly(repo as Partial<GitHubRepo>), COMMIT)).rejects.toThrow(/looked up first/);
  });

  it.each([401, 403, 500])("a lookup answered %i rejects with that error instead of facts", async (status) => {
    const client = lookupOnly(new GitHubApiError(status, "nope"));
    await expect(facts(deleteBranch, client, { repo: "acme/web", branch: "x" })).rejects.toMatchObject({ status });
  });
});

describe("lookup through the REST client", () => {
  let server: Server;
  let baseUrl: string;
  let requests: RecordedRequest[];
  let repoAnswer: (res: Parameters<typeof json>[0]) => void;

  beforeEach(async () => {
    requests = [];
    ({ server, origin: baseUrl } = await startUpstream((req, res) => {
      requests.push(req);
      if (req.url === "/repos/acme/web") return repoAnswer(res);
      json(res, 200, { content: { sha: "s" }, commit: { sha: "c" } });
    }));
  });

  afterEach(() => stopUpstream(server));

  const ctx = () => ({ client: createGitHubClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: [] });

  it.each([
    ["a 5xx", (res: Parameters<typeof json>[0]) => json(res, 503, { message: "Unavailable" })],
    ["a rate limit", (res: Parameters<typeof json>[0]) => json(res, 429, { message: "slow down" })],
    [
      "a repository without default_branch",
      (res: Parameters<typeof json>[0]) =>
        json(res, 200, { name: "web", full_name: "acme/web", owner: { login: "acme" }, private: true, html_url: "x" }),
    ],
  ])("commit_file with %s at lookup writes nothing", async (_label, answer) => {
    repoAnswer = answer;
    await expect(runAction(commitFile, ctx(), COMMIT)).rejects.toBeInstanceOf(GitHubApiError);
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual(["GET /repos/acme/web"]);
  });
});
