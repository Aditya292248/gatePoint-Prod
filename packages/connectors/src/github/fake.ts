// An in-memory GitHub for tests, CI and the offline demo. FakeGitHubClient implements GitHubClient over
// seeded repositories (branches of text files, issues) and records every write; FakeGitHubExecutor runs
// the GitHub actions against it. It answers the way GitHub does where the actions depend on it: 404 for
// an unknown repository, branch, file or issue, 422 for a missing sha or a default-branch delete, 409 for
// a stale sha. It does not enforce branch protection.
import { createHash } from "node:crypto";

import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  GitHubApiError,
  type GitHubClient,
  type GitHubFile,
  type GitHubIssueSummary,
  type GitHubRepo,
  type GitHubRepoRef,
  type GitHubVisibility,
} from "./client.js";
import { githubConnector } from "./manifest.js";
import { demoRepos } from "./seed.js";

export interface SeedIssue {
  number: number;
  title: string;
  body: string;
  author: string;
  labels?: string[];
  // Defaults to "open".
  state?: "open" | "closed";
  isPullRequest?: boolean;
  createdAt: string;
}

export interface SeedRepo {
  owner: string;
  name: string;
  visibility: GitHubVisibility;
  defaultBranch: string;
  description?: string;
  archived?: boolean;
  // Branch name -> file path -> UTF-8 text. Must include the default branch.
  branches: Record<string, Record<string, string>>;
  issues?: SeedIssue[];
}

// A write the fake received, for assertions.
export interface FakeCommit {
  repo: string;
  branch: string;
  path: string;
  message: string;
  content: string;
  created: boolean;
  commitSha: string;
}

export interface FakeComment {
  repo: string;
  issueNumber: number;
  id: number;
  body: string;
}

export interface FakePullRequest {
  repo: string;
  number: number;
  title: string;
  head: string;
  base: string;
  body: string;
  draft: boolean;
}

interface FakeIssue extends GitHubIssueSummary {
  comments: string[];
}

interface FakeRepo {
  info: GitHubRepo;
  // Branch -> path -> bytes.
  branches: Map<string, Map<string, Buffer>>;
  issues: FakeIssue[];
}

const FAKE_CLOCK = "2026-12-01T12:00:00Z";

// A git blob id, so shas look and behave like GitHub's (same content, same sha).
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

export class FakeGitHubClient implements GitHubClient {
  private readonly repos = new Map<string, FakeRepo>();
  private readonly commitLog: FakeCommit[] = [];
  private readonly commentLog: FakeComment[] = [];
  private readonly pullLog: FakePullRequest[] = [];
  private readonly deletedLog: { repo: string; branch: string }[] = [];
  private nextId = 1;

  constructor(options: { repos?: SeedRepo[] } = {}) {
    if (options.repos) this.seed(options.repos);
  }

  seed(repos: readonly SeedRepo[]): void {
    for (const seed of repos) {
      const fullName = `${seed.owner}/${seed.name}`;
      if (this.repos.has(fullName.toLowerCase())) throw new Error(`Duplicate seed repository: ${fullName}`);
      if (!(seed.defaultBranch in seed.branches)) {
        throw new Error(`Seed repository ${fullName} has no default branch ${seed.defaultBranch}`);
      }
      const branches = new Map(
        Object.entries(seed.branches).map(([branch, files]) => [
          branch,
          new Map(Object.entries(files).map(([path, text]) => [path, Buffer.from(text, "utf8")])),
        ]),
      );
      this.repos.set(fullName.toLowerCase(), {
        info: {
          owner: seed.owner,
          name: seed.name,
          fullName,
          defaultBranch: seed.defaultBranch,
          visibility: seed.visibility,
          description: seed.description ?? "",
          archived: seed.archived ?? false,
          htmlUrl: `https://github.com/${fullName}`,
        },
        branches,
        issues: (seed.issues ?? []).map((issue) => ({
          repo: fullName,
          number: issue.number,
          title: issue.title,
          state: issue.state ?? "open",
          isPullRequest: issue.isPullRequest ?? false,
          author: issue.author,
          labels: issue.labels ?? [],
          body: issue.body,
          createdAt: issue.createdAt,
          updatedAt: issue.createdAt,
          htmlUrl: `https://github.com/${fullName}/${issue.isPullRequest ? "pull" : "issues"}/${issue.number}`,
          comments: [],
        })),
      });
    }
  }

  // ---- Inspection, for tests and the demo ----

  get commits(): readonly FakeCommit[] {
    return [...this.commitLog];
  }

  get comments(): readonly FakeComment[] {
    return [...this.commentLog];
  }

  get pullRequests(): readonly FakePullRequest[] {
    return [...this.pullLog];
  }

  get deletedBranches(): readonly { repo: string; branch: string }[] {
    return [...this.deletedLog];
  }

  // A file's current text on a branch, or undefined.
  fileText(repo: string, branch: string, path: string): string | undefined {
    return this.repos.get(repo.toLowerCase())?.branches.get(branch)?.get(path)?.toString("utf8");
  }

  branchNames(repo: string): string[] {
    return [...(this.repos.get(repo.toLowerCase())?.branches.keys() ?? [])];
  }

  // Makes another branch the default, as a repository admin could at any time.
  setDefaultBranch(repo: string, branch: string): void {
    const found = this.require({ ...splitFullName(repo) });
    if (!found.branches.has(branch)) throw new Error(`No branch ${branch} in ${repo}`);
    found.info = { ...found.info, defaultBranch: branch };
  }

  // ---- GitHubClient ----

  private require(ref: GitHubRepoRef): FakeRepo {
    const repo = this.repos.get(`${ref.owner}/${ref.repo}`.toLowerCase());
    if (!repo) throw new GitHubApiError(404, "Not Found");
    return repo;
  }

  private branch(repo: FakeRepo, name: string, status = 404): Map<string, Buffer> {
    const files = repo.branches.get(name);
    if (!files) throw new GitHubApiError(status, status === 404 ? "Branch not found" : "Reference does not exist");
    return files;
  }

  async listRepos(params: { perPage: number; page: number }) {
    const all = [...this.repos.values()].map((repo) => ({ ...repo.info }));
    const start = (params.page - 1) * params.perPage;
    return { repos: all.slice(start, start + params.perPage), hasMore: start + params.perPage < all.length };
  }

  async getRepo(ref: GitHubRepoRef) {
    return { ...this.require(ref).info };
  }

  async getFile(params: GitHubRepoRef & { path: string; ref?: string }): Promise<GitHubFile> {
    const repo = this.require(params);
    const ref = params.ref ?? repo.info.defaultBranch;
    const files = repo.branches.get(ref);
    if (!files) throw new GitHubApiError(404, `No commit found for the ref ${ref}`);
    const content = files.get(params.path);
    if (!content) {
      const isDirectory = [...files.keys()].some((path) => path.startsWith(`${params.path}/`));
      if (isDirectory) throw new GitHubApiError(400, `${params.path} is not a file`);
      throw new GitHubApiError(404, "Not Found");
    }
    return {
      path: params.path,
      sha: gitBlobSha(content),
      size: content.length,
      contentBase64: content.toString("base64"),
      truncated: false,
      htmlUrl: `${repo.info.htmlUrl}/blob/${ref}/${params.path}`,
    };
  }

  // A subset of GitHub issue search: repo:, is:issue, is:pr / is:pull-request, is:open / is:closed,
  // state:, label:, author:, and bare words matched against the title and body. Case-insensitive.
  // Like GitHub, the query must say is:issue or is:pull-request.
  async searchIssues(params: { q: string; perPage: number; page: number }) {
    const terms = params.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.some((term) => ["is:issue", "is:pr", "is:pull-request"].includes(term))) {
      throw new GitHubApiError(422, "Query must include 'is:issue' or 'is:pull-request'");
    }
    const all = [...this.repos.values()]
      .flatMap((repo) => repo.issues)
      .filter((issue) =>
        terms.every((term) => {
          const [op, value] = term.includes(":")
            ? [term.slice(0, term.indexOf(":")), term.slice(term.indexOf(":") + 1)]
            : ["", term];
          switch (op) {
            case "repo":
              return issue.repo.toLowerCase() === value;
            case "is":
              if (value === "issue") return !issue.isPullRequest;
              if (value === "pr" || value === "pull-request") return issue.isPullRequest;
              return issue.state === value;
            case "state":
              return issue.state === value;
            case "label":
              return issue.labels.some((label) => label.toLowerCase() === value);
            case "author":
              return issue.author.toLowerCase() === value;
            default:
              return `${issue.title}\n${issue.body}`.toLowerCase().includes(term);
          }
        }),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const start = (params.page - 1) * params.perPage;
    return {
      totalCount: all.length,
      items: all.slice(start, start + params.perPage).map(({ comments: _comments, ...issue }) => ({
        ...issue,
        labels: [...issue.labels],
      })),
    };
  }

  private nextNumber(repo: FakeRepo): number {
    return Math.max(0, ...repo.issues.map((issue) => issue.number)) + 1;
  }

  async createIssue(params: GitHubRepoRef & { title: string; body: string; labels: string[] }) {
    const repo = this.require(params);
    const number = this.nextNumber(repo);
    const htmlUrl = `${repo.info.htmlUrl}/issues/${number}`;
    repo.issues.push({
      repo: repo.info.fullName,
      number,
      title: params.title,
      state: "open",
      isPullRequest: false,
      author: "gatepoint-agent",
      labels: [...params.labels],
      body: params.body,
      createdAt: FAKE_CLOCK,
      updatedAt: FAKE_CLOCK,
      htmlUrl,
      comments: [],
    });
    return { number, htmlUrl };
  }

  async createIssueComment(params: GitHubRepoRef & { issueNumber: number; body: string }) {
    const repo = this.require(params);
    const issue = repo.issues.find((candidate) => candidate.number === params.issueNumber);
    if (!issue) throw new GitHubApiError(404, "Not Found");
    const id = this.nextId++;
    issue.comments.push(params.body);
    this.commentLog.push({ repo: repo.info.fullName, issueNumber: issue.number, id, body: params.body });
    return { id, htmlUrl: `${issue.htmlUrl}#issuecomment-${id}` };
  }

  async createPullRequest(
    params: GitHubRepoRef & { title: string; head: string; base: string; body: string; draft: boolean },
  ) {
    const repo = this.require(params);
    if (!repo.branches.has(params.head) || !repo.branches.has(params.base)) {
      throw new GitHubApiError(422, "Validation Failed: head or base branch does not exist");
    }
    if (params.head === params.base) {
      throw new GitHubApiError(422, `Validation Failed: No commits between ${params.base} and ${params.head}`);
    }
    const number = this.nextNumber(repo);
    const htmlUrl = `${repo.info.htmlUrl}/pull/${number}`;
    repo.issues.push({
      repo: repo.info.fullName,
      number,
      title: params.title,
      state: "open",
      isPullRequest: true,
      author: "gatepoint-agent",
      labels: [],
      body: params.body,
      createdAt: FAKE_CLOCK,
      updatedAt: FAKE_CLOCK,
      htmlUrl,
      comments: [],
    });
    this.pullLog.push({
      repo: repo.info.fullName,
      number,
      title: params.title,
      head: params.head,
      base: params.base,
      body: params.body,
      draft: params.draft,
    });
    return { number, htmlUrl };
  }

  async putFile(
    params: GitHubRepoRef & { path: string; branch: string; message: string; contentBase64: string; sha?: string },
  ) {
    const repo = this.require(params);
    const files = this.branch(repo, params.branch);
    const existing = files.get(params.path);
    if (existing && !params.sha) throw new GitHubApiError(422, `Invalid request. "sha" wasn't supplied.`);
    if (existing && params.sha !== gitBlobSha(existing)) {
      throw new GitHubApiError(409, `${params.path} does not match ${params.sha}`);
    }
    const content = Buffer.from(params.contentBase64, "base64");
    files.set(params.path, content);
    const commitSha = createHash("sha1").update(`commit ${this.nextId++} ${params.message}`).digest("hex");
    this.commitLog.push({
      repo: repo.info.fullName,
      branch: params.branch,
      path: params.path,
      message: params.message,
      content: content.toString("utf8"),
      created: !existing,
      commitSha,
    });
    return {
      commitSha,
      contentSha: gitBlobSha(content),
      htmlUrl: `${repo.info.htmlUrl}/blob/${params.branch}/${params.path}`,
    };
  }

  async deleteBranch(params: GitHubRepoRef & { branch: string }) {
    const repo = this.require(params);
    this.branch(repo, params.branch, 422);
    if (params.branch === repo.info.defaultBranch) {
      throw new GitHubApiError(422, "Cannot delete the default branch");
    }
    repo.branches.delete(params.branch);
    this.deletedLog.push({ repo: repo.info.fullName, branch: params.branch });
  }
}

function splitFullName(fullName: string): GitHubRepoRef {
  const slash = fullName.indexOf("/");
  return { owner: fullName.slice(0, slash), repo: fullName.slice(slash + 1) };
}

// Runs GitHub actions against a FakeGitHubClient: validate arguments, look up the repository, derive
// facts, execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeGitHubExecutor {
  readonly client: FakeGitHubClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: { client?: FakeGitHubClient; repos?: SeedRepo[]; tenantVerifiedDomains?: readonly string[] } = {},
  ) {
    this.client = options.client ?? new FakeGitHubClient();
    if (options.repos) this.client.seed(options.repos);
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? [];
  }

  // An executor over the demo account, including the prompt-injection issue.
  static demo(): FakeGitHubExecutor {
    return new FakeGitHubExecutor({ repos: demoRepos() });
  }

  context(): ActionContext<GitHubClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = githubConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown GitHub action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
