// An in-memory GitHub for tests, CI and the offline demo. FakeGitHubClient implements GitHubClient over
// seeded repositories (branches of text files with a commit history, issues, pull requests) and records
// every write; FakeGitHubExecutor runs the GitHub actions against it. It answers the way GitHub does
// where the actions depend on it: 404 for an unknown repository, branch, file, issue or pull request, 422
// for a missing sha, a default-branch delete or an existing branch, 409 for a stale sha, 405 for merging
// a closed pull request. It does not enforce branch protection, and a merge copies the head branch's files
// onto the base branch (there is no merge base).
import { createHash } from "node:crypto";

import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  GitHubApiError,
  type GitHubBranch,
  type GitHubClient,
  type GitHubComment,
  type GitHubCommit,
  type GitHubFile,
  type GitHubIssue,
  type GitHubIssueSummary,
  type GitHubMergeMethod,
  type GitHubPull,
  type GitHubPullFile,
  type GitHubPullSummary,
  type GitHubRepo,
  type GitHubRepoRef,
  type GitHubReviewEvent,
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
  // For a pull request: its branches. base defaults to the default branch, head to base.
  head?: string;
  base?: string;
  assignees?: string[];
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

export interface FakeReview {
  repo: string;
  pullNumber: number;
  commitId: string;
  event: GitHubReviewEvent;
  body: string;
}

export interface FakeMerge {
  repo: string;
  pullNumber: number;
  base: string;
  head: string;
  sha: string;
  mergeMethod: GitHubMergeMethod;
}

interface FakeIssue extends GitHubIssueSummary {
  assignees: string[];
  stateReason: string;
  comments: GitHubComment[];
}

interface FakePull {
  head: string;
  base: string;
  draft: boolean;
  merged: boolean;
}

// A commit in a branch's history: what it changed, for list_commits' path filter.
interface FakeCommitEntry extends GitHubCommit {
  paths: string[];
}

interface FakeRepo {
  info: GitHubRepo;
  // Branch -> path -> bytes.
  branches: Map<string, Map<string, Buffer>>;
  // Branch -> commits, oldest first. The last one is the branch's head.
  history: Map<string, FakeCommitEntry[]>;
  issues: FakeIssue[];
  // Pull request number -> its branches and state (the title and body live in `issues`).
  pulls: Map<number, FakePull>;
}

const FAKE_CLOCK = "2026-12-01T12:00:00Z";

// A git blob id, so shas look and behave like GitHub's (same content, same sha).
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
}

function fakeSha(seed: string): string {
  return createHash("sha1").update(seed).digest("hex");
}

// A whole-file diff: every old line removed, every new line added. Enough for a fake.
function wholeFileDiff(before: Buffer | undefined, after: Buffer | undefined): Omit<GitHubPullFile, "path"> {
  const lines = (content: Buffer | undefined) =>
    content ? content.toString("utf8").replace(/\n$/, "").split("\n") : [];
  const removed = lines(before);
  const added = lines(after);
  const patch = [
    `@@ -1,${removed.length} +1,${added.length} @@`,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
  ].join("\n");
  return {
    status: before === undefined ? "added" : after === undefined ? "removed" : "modified",
    additions: added.length,
    deletions: removed.length,
    patch,
  };
}

export class FakeGitHubClient implements GitHubClient {
  private readonly repos = new Map<string, FakeRepo>();
  private readonly commitLog: FakeCommit[] = [];
  private readonly commentLog: FakeComment[] = [];
  private readonly pullLog: FakePullRequest[] = [];
  private readonly deletedLog: { repo: string; branch: string }[] = [];
  private readonly reviewLog: FakeReview[] = [];
  private readonly mergeLog: FakeMerge[] = [];
  private readonly createdBranchLog: { repo: string; branch: string; sha: string }[] = [];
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
      const history = new Map(
        Object.entries(seed.branches).map(([branch, files]): [string, FakeCommitEntry[]] => [
          branch,
          [
            {
              sha: fakeSha(`seed ${fullName} ${branch}`),
              message: "Initial commit",
              author: seed.owner,
              date: "2026-11-01T09:00:00Z",
              htmlUrl: `https://github.com/${fullName}/commit/${fakeSha(`seed ${fullName} ${branch}`)}`,
              paths: Object.keys(files),
            },
          ],
        ]),
      );
      const pulls = new Map(
        (seed.issues ?? [])
          .filter((issue) => issue.isPullRequest)
          .map((issue): [number, FakePull] => {
            const base = issue.base ?? seed.defaultBranch;
            return [issue.number, { base, head: issue.head ?? base, draft: false, merged: false }];
          }),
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
        history,
        pulls,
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
          assignees: [...(issue.assignees ?? [])],
          stateReason: issue.state === "closed" ? "completed" : "",
          comments: [],
        })),
      });
    }
  }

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

  get reviews(): readonly FakeReview[] {
    return [...this.reviewLog];
  }

  get merges(): readonly FakeMerge[] {
    return [...this.mergeLog];
  }

  get createdBranches(): readonly { repo: string; branch: string; sha: string }[] {
    return [...this.createdBranchLog];
  }

  // The commit a branch points at, or undefined.
  branchSha(repo: string, branch: string): string | undefined {
    return this.repos.get(repo.toLowerCase())?.history.get(branch)?.at(-1)?.sha;
  }

  // Adds a commit to a branch's history, as a push from outside Gatepoint would.
  pushCommit(repo: string, branch: string, message: string): string {
    const found = this.require({ ...splitFullName(repo) });
    this.branch(found, branch);
    return this.recordCommit(found, branch, message, []);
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
      assignees: [],
      stateReason: "",
      comments: [],
    });
    return { number, htmlUrl };
  }

  async createIssueComment(params: GitHubRepoRef & { issueNumber: number; body: string }) {
    const repo = this.require(params);
    const issue = repo.issues.find((candidate) => candidate.number === params.issueNumber);
    if (!issue) throw new GitHubApiError(404, "Not Found");
    const id = this.nextId++;
    const htmlUrl = `${issue.htmlUrl}#issuecomment-${id}`;
    issue.comments.push({ id, author: "gatepoint-agent", body: params.body, createdAt: FAKE_CLOCK, htmlUrl });
    this.commentLog.push({ repo: repo.info.fullName, issueNumber: issue.number, id, body: params.body });
    return { id, htmlUrl };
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
      assignees: [],
      stateReason: "",
      comments: [],
    });
    repo.pulls.set(number, { head: params.head, base: params.base, draft: params.draft, merged: false });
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
    const commitSha = this.recordCommit(repo, params.branch, params.message, [params.path]);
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
    repo.history.delete(params.branch);
    this.deletedLog.push({ repo: repo.info.fullName, branch: params.branch });
  }

  private recordCommit(repo: FakeRepo, branch: string, message: string, paths: string[]): string {
    const sha = fakeSha(`commit ${this.nextId++} ${message}`);
    const entry = {
      sha,
      message,
      author: "gatepoint-agent",
      date: FAKE_CLOCK,
      htmlUrl: `${repo.info.htmlUrl}/commit/${sha}`,
      paths,
    };
    repo.history.set(branch, [...(repo.history.get(branch) ?? []), entry]);
    return sha;
  }

  private issue(repo: FakeRepo, number: number): FakeIssue {
    const issue = repo.issues.find((candidate) => candidate.number === number);
    if (!issue) throw new GitHubApiError(404, "Not Found");
    return issue;
  }

  private pull(repo: FakeRepo, number: number): { issue: FakeIssue; pull: FakePull } {
    const pull = repo.pulls.get(number);
    if (!pull) throw new GitHubApiError(404, "Not Found");
    return { issue: this.issue(repo, number), pull };
  }

  private pullSummary(issue: FakeIssue, pull: FakePull): GitHubPullSummary {
    return {
      number: issue.number,
      title: issue.title,
      state: issue.state,
      merged: pull.merged,
      draft: pull.draft,
      author: issue.author,
      head: pull.head,
      base: pull.base,
      labels: [...issue.labels],
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      htmlUrl: issue.htmlUrl,
    };
  }

  // What the head branch changes against the base branch, by path. Empty when either branch is gone.
  private pullFiles(repo: FakeRepo, pull: FakePull): GitHubPullFile[] {
    const head = repo.branches.get(pull.head);
    const base = repo.branches.get(pull.base);
    if (!head || !base) return [];
    const paths = [...new Set([...head.keys(), ...base.keys()])].sort();
    return paths
      .filter((path) => !(head.get(path) && base.get(path)?.equals(head.get(path)!)))
      .map((path) => ({ path, ...wholeFileDiff(base.get(path), head.get(path)) }));
  }

  async getIssue(params: GitHubRepoRef & { issueNumber: number }): Promise<GitHubIssue> {
    const { comments, ...issue } = this.issue(this.require(params), params.issueNumber);
    return { ...issue, labels: [...issue.labels], assignees: [...issue.assignees], commentCount: comments.length };
  }

  async listIssueComments(params: GitHubRepoRef & { issueNumber: number; perPage: number; page: number }) {
    const { comments } = this.issue(this.require(params), params.issueNumber);
    const start = (params.page - 1) * params.perPage;
    return comments.slice(start, start + params.perPage).map((comment) => ({ ...comment }));
  }

  async updateIssue(
    params: GitHubRepoRef & {
      issueNumber: number;
      title?: string;
      body?: string;
      state?: "open" | "closed";
      stateReason?: "completed" | "not_planned";
      labels?: string[];
      assignees?: string[];
    },
  ) {
    const repo = this.require(params);
    const issue = this.issue(repo, params.issueNumber);
    if (repo.pulls.get(issue.number)?.merged && params.state === "open") {
      throw new GitHubApiError(422, "Validation Failed: state cannot be changed. The pull request is merged.");
    }
    if (params.title !== undefined) issue.title = params.title;
    if (params.body !== undefined) issue.body = params.body;
    if (params.labels !== undefined) issue.labels = [...params.labels];
    if (params.assignees !== undefined) issue.assignees = [...params.assignees];
    if (params.state !== undefined && params.state !== issue.state) {
      issue.state = params.state;
      issue.stateReason = params.state === "closed" ? (params.stateReason ?? "completed") : "reopened";
    }
    issue.updatedAt = FAKE_CLOCK;
    return { number: issue.number, state: issue.state, htmlUrl: issue.htmlUrl };
  }

  async listPullRequests(
    params: GitHubRepoRef & { state: "open" | "closed" | "all"; base?: string; perPage: number; page: number },
  ) {
    const repo = this.require(params);
    const all = [...repo.pulls.entries()]
      .map(([number, pull]) => this.pullSummary(this.issue(repo, number), pull))
      .filter((pull) => params.state === "all" || pull.state === params.state)
      .filter((pull) => params.base === undefined || pull.base === params.base)
      .sort((a, b) => b.number - a.number);
    const start = (params.page - 1) * params.perPage;
    return { pulls: all.slice(start, start + params.perPage), hasMore: start + params.perPage < all.length };
  }

  async getPullRequest(params: GitHubRepoRef & { pullNumber: number }): Promise<GitHubPull> {
    const repo = this.require(params);
    const { issue, pull } = this.pull(repo, params.pullNumber);
    const files = this.pullFiles(repo, pull);
    const headSha = repo.history.get(pull.head)?.at(-1)?.sha ?? "0".repeat(40);
    return {
      ...this.pullSummary(issue, pull),
      headSha,
      body: issue.body,
      mergeable: issue.state === "open" && repo.branches.has(pull.head) && repo.branches.has(pull.base),
      additions: files.reduce((sum, file) => sum + file.additions, 0),
      deletions: files.reduce((sum, file) => sum + file.deletions, 0),
      changedFiles: files.length,
    };
  }

  async listPullRequestFiles(params: GitHubRepoRef & { pullNumber: number; perPage: number; page: number }) {
    const repo = this.require(params);
    const start = (params.page - 1) * params.perPage;
    return this.pullFiles(repo, this.pull(repo, params.pullNumber).pull).slice(start, start + params.perPage);
  }

  async createPullRequestReview(
    params: GitHubRepoRef & { pullNumber: number; commitId: string; event: GitHubReviewEvent; body: string },
  ) {
    const repo = this.require(params);
    const { issue } = this.pull(repo, params.pullNumber);
    if (params.event !== "APPROVE" && params.body === "") {
      throw new GitHubApiError(422, "Validation Failed: body is required for this event");
    }
    const id = this.nextId++;
    this.reviewLog.push({
      repo: repo.info.fullName,
      pullNumber: issue.number,
      commitId: params.commitId,
      event: params.event,
      body: params.body,
    });
    const state = { COMMENT: "COMMENTED", APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED" }[params.event];
    return { id, state, htmlUrl: `${issue.htmlUrl}#pullrequestreview-${id}` };
  }

  async mergePullRequest(
    params: GitHubRepoRef & {
      pullNumber: number;
      sha: string;
      mergeMethod: GitHubMergeMethod;
      commitTitle?: string;
      commitMessage?: string;
    },
  ) {
    const repo = this.require(params);
    const { issue, pull } = this.pull(repo, params.pullNumber);
    const head = repo.branches.get(pull.head);
    const base = repo.branches.get(pull.base);
    if (issue.state !== "open" || !head || !base) throw new GitHubApiError(405, "Pull Request is not mergeable");
    if (repo.history.get(pull.head)?.at(-1)?.sha !== params.sha) {
      throw new GitHubApiError(409, "Head branch was modified. Review and try the merge again.");
    }
    const changed = this.pullFiles(repo, pull).filter((file) => file.status !== "removed");
    for (const file of changed) base.set(file.path, head.get(file.path)!);
    const title = params.commitTitle ?? `Merge pull request #${issue.number} from ${pull.head}`;
    const sha = this.recordCommit(
      repo,
      pull.base,
      params.commitMessage ? `${title}\n\n${params.commitMessage}` : title,
      changed.map((file) => file.path),
    );
    pull.merged = true;
    issue.state = "closed";
    issue.updatedAt = FAKE_CLOCK;
    this.mergeLog.push({
      repo: repo.info.fullName,
      pullNumber: issue.number,
      base: pull.base,
      head: pull.head,
      sha,
      mergeMethod: params.mergeMethod,
    });
    return { sha, merged: true, message: "Pull Request successfully merged" };
  }

  async listBranches(params: GitHubRepoRef & { perPage: number; page: number }) {
    const repo = this.require(params);
    const all: GitHubBranch[] = [...repo.history.entries()].map(([name, commits]) => ({
      name,
      sha: commits.at(-1)!.sha,
      protected: false,
    }));
    const start = (params.page - 1) * params.perPage;
    return { branches: all.slice(start, start + params.perPage), hasMore: start + params.perPage < all.length };
  }

  async getCommitSha(params: GitHubRepoRef & { ref: string }) {
    const repo = this.require(params);
    const head = repo.history.get(params.ref)?.at(-1)?.sha;
    if (head) return head;
    const known = [...repo.history.values()].flat().some((commit) => commit.sha === params.ref);
    if (!known) throw new GitHubApiError(422, `No commit found for SHA: ${params.ref}`);
    return params.ref;
  }

  // Copies the branch whose history holds `sha`: its files as they are now, and its history up to `sha`.
  async createBranch(params: GitHubRepoRef & { branch: string; sha: string }) {
    const repo = this.require(params);
    if (repo.branches.has(params.branch)) throw new GitHubApiError(422, "Reference already exists");
    const source = [...repo.history.entries()].find(([, commits]) => commits.some((c) => c.sha === params.sha));
    if (!source) throw new GitHubApiError(422, "Object does not exist");
    const [sourceBranch, commits] = source;
    repo.branches.set(params.branch, new Map(repo.branches.get(sourceBranch)));
    repo.history.set(params.branch, commits.slice(0, commits.findIndex((c) => c.sha === params.sha) + 1));
    this.createdBranchLog.push({ repo: repo.info.fullName, branch: params.branch, sha: params.sha });
    return { sha: params.sha };
  }

  async listCommits(params: GitHubRepoRef & { ref?: string; path?: string; perPage: number; page: number }) {
    const repo = this.require(params);
    const ref = params.ref ?? repo.info.defaultBranch;
    const history =
      repo.history.get(ref) ?? [...repo.history.values()].find((commits) => commits.some((c) => c.sha === ref));
    if (!history) throw new GitHubApiError(404, `No commit found for SHA: ${ref}`);
    const all = [...history]
      .reverse()
      .filter((commit) => params.path === undefined || commit.paths.includes(params.path))
      .map(({ paths: _paths, ...commit }) => commit);
    const start = (params.page - 1) * params.perPage;
    return { commits: all.slice(start, start + params.perPage), hasMore: start + params.perPage < all.length };
  }

  // A subset of GitHub code search over each repository's default branch: repo:, path: (a prefix) and
  // bare words that must all appear in the file. Case-insensitive. Like GitHub, a query needs a word.
  async searchCode(params: { q: string; perPage: number; page: number }) {
    const terms = params.q.toLowerCase().split(/\s+/).filter(Boolean);
    const words = terms.filter((term) => !term.includes(":"));
    if (words.length === 0) throw new GitHubApiError(422, "Validation Failed: the query needs a search term");
    const qualifier = (name: string) => terms.find((term) => term.startsWith(`${name}:`))?.slice(name.length + 1);
    const repoFilter = qualifier("repo");
    const pathFilter = qualifier("path");
    const all = [...this.repos.values()]
      .filter((repo) => repoFilter === undefined || repo.info.fullName.toLowerCase() === repoFilter)
      .flatMap((repo) =>
        [...(repo.branches.get(repo.info.defaultBranch) ?? new Map<string, Buffer>()).entries()]
          .filter(([path]) => pathFilter === undefined || path.toLowerCase().startsWith(pathFilter))
          .filter(([, content]) => words.every((word) => content.toString("utf8").toLowerCase().includes(word)))
          .map(([path, content]) => ({
            repo: repo.info.fullName,
            path,
            sha: gitBlobSha(content),
            htmlUrl: `${repo.info.htmlUrl}/blob/${repo.info.defaultBranch}/${path}`,
          })),
      );
    const start = (params.page - 1) * params.perPage;
    return { totalCount: all.length, items: all.slice(start, start + params.perPage) };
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
