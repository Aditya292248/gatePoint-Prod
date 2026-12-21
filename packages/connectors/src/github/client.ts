// The slice of the GitHub REST API the actions use, as the GitHubClient interface, and a fetch-based
// implementation of it. The gateway builds a GitHubRestClient from the user's vaulted GitHub App token;
// FakeGitHubClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import {
  DEFAULT_TIMEOUT_MS,
  DEFAULT_USER_AGENT,
  errorMessage,
  fetchUpstream,
  parseJsonBody,
  UpstreamApiError,
  type UpstreamApi,
} from "../http.js";

// GitHub App permissions ("<permission>:<access>"), listed per action the way Gmail lists OAuth scopes.
// `metadata:read` is granted to every GitHub App; it is listed where an action reads repository details.
export const GITHUB_PERMISSIONS = {
  metadataRead: "metadata:read",
  contentsRead: "contents:read",
  contentsWrite: "contents:write",
  issuesRead: "issues:read",
  issuesWrite: "issues:write",
  pullRequestsRead: "pull_requests:read",
  pullRequestsWrite: "pull_requests:write",
} as const;

export type GitHubVisibility = "public" | "private" | "internal";

export interface GitHubRepoRef {
  owner: string;
  repo: string;
}

export interface GitHubRepo {
  owner: string;
  name: string;
  // "owner/name", as GitHub spells it (the canonical name, even when the request used an old one).
  fullName: string;
  defaultBranch: string;
  visibility: GitHubVisibility;
  description: string;
  archived: boolean;
  htmlUrl: string;
}

export interface GitHubFile {
  path: string;
  // The blob sha, needed to update the file.
  sha: string;
  size: number;
  // The file's bytes, base64. Empty for a file over GitHub's 1 MB contents limit (`truncated` is set).
  contentBase64: string;
  truncated: boolean;
  htmlUrl: string;
}

export interface GitHubIssueSummary {
  // "owner/name" of the repository the issue is in.
  repo: string;
  number: number;
  title: string;
  state: "open" | "closed";
  isPullRequest: boolean;
  author: string;
  labels: string[];
  body: string;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

// One issue (or pull request, which GitHub also serves as an issue), as github.get_issue reads it.
export interface GitHubIssue extends GitHubIssueSummary {
  assignees: string[];
  // "completed", "not_planned", "reopened" or "" when GitHub gives none.
  stateReason: string;
  commentCount: number;
}

export interface GitHubComment {
  id: number;
  author: string;
  body: string;
  createdAt: string;
  htmlUrl: string;
}

export interface GitHubPullSummary {
  number: number;
  title: string;
  state: "open" | "closed";
  merged: boolean;
  draft: boolean;
  author: string;
  head: string;
  base: string;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

export interface GitHubPull extends GitHubPullSummary {
  // The head commit; github.merge_pull_request merges only this commit.
  headSha: string;
  body: string;
  // Null while GitHub is still computing it.
  mergeable: boolean | null;
  additions: number;
  deletions: number;
  changedFiles: number;
}

export interface GitHubPullFile {
  path: string;
  // "added", "removed", "modified", "renamed", "copied", "changed" or "unchanged".
  status: string;
  additions: number;
  deletions: number;
  // The unified diff, or null for a binary or very large file.
  patch: string | null;
}

export interface GitHubBranch {
  name: string;
  sha: string;
  protected: boolean;
}

export interface GitHubCommit {
  sha: string;
  message: string;
  // The GitHub login, or the git author name when the commit is not linked to an account.
  author: string;
  date: string;
  htmlUrl: string;
}

export interface GitHubCodeHit {
  repo: string;
  path: string;
  sha: string;
  htmlUrl: string;
}

export type GitHubReviewEvent = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
export type GitHubMergeMethod = "merge" | "squash" | "rebase";

export interface GitHubClient {
  // Repositories the token can reach, most recently pushed first. `page` starts at 1.
  listRepos(params: { perPage: number; page: number }): Promise<{ repos: GitHubRepo[]; hasMore: boolean }>;
  getRepo(ref: GitHubRepoRef): Promise<GitHubRepo>;
  // A file's content at `ref` (a branch, tag or sha; the default branch when omitted). 404 when the path
  // does not exist; 400 for a directory.
  getFile(params: GitHubRepoRef & { path: string; ref?: string }): Promise<GitHubFile>;
  // search/issues. `q` uses GitHub search syntax and must say is:issue or is:pull-request.
  searchIssues(params: {
    q: string;
    perPage: number;
    page: number;
  }): Promise<{ totalCount: number; items: GitHubIssueSummary[] }>;
  createIssue(
    params: GitHubRepoRef & { title: string; body: string; labels: string[] },
  ): Promise<{ number: number; htmlUrl: string }>;
  createIssueComment(
    params: GitHubRepoRef & { issueNumber: number; body: string },
  ): Promise<{ id: number; htmlUrl: string }>;
  createPullRequest(
    params: GitHubRepoRef & { title: string; head: string; base: string; body: string; draft: boolean },
  ): Promise<{ number: number; htmlUrl: string }>;
  // contents PUT: creates the file, or updates it when `sha` is its current blob sha.
  putFile(
    params: GitHubRepoRef & { path: string; branch: string; message: string; contentBase64: string; sha?: string },
  ): Promise<{ commitSha: string; contentSha: string; htmlUrl: string }>;
  // git/refs DELETE for refs/heads/<branch>.
  deleteBranch(params: GitHubRepoRef & { branch: string }): Promise<void>;
  // An issue or pull request by number. 404 when there is none.
  getIssue(params: GitHubRepoRef & { issueNumber: number }): Promise<GitHubIssue>;
  // An issue's comments, oldest first. `page` starts at 1.
  listIssueComments(
    params: GitHubRepoRef & { issueNumber: number; perPage: number; page: number },
  ): Promise<GitHubComment[]>;
  // issues PATCH: only the fields given change; labels and assignees replace the whole list.
  updateIssue(
    params: GitHubRepoRef & {
      issueNumber: number;
      title?: string;
      body?: string;
      state?: "open" | "closed";
      stateReason?: "completed" | "not_planned";
      labels?: string[];
      assignees?: string[];
    },
  ): Promise<{ number: number; state: "open" | "closed"; htmlUrl: string }>;
  listPullRequests(
    params: GitHubRepoRef & { state: "open" | "closed" | "all"; base?: string; perPage: number; page: number },
  ): Promise<{ pulls: GitHubPullSummary[]; hasMore: boolean }>;
  getPullRequest(params: GitHubRepoRef & { pullNumber: number }): Promise<GitHubPull>;
  listPullRequestFiles(
    params: GitHubRepoRef & { pullNumber: number; perPage: number; page: number },
  ): Promise<GitHubPullFile[]>;
  // pulls/reviews POST on `commitId`, the head commit the review is for.
  createPullRequestReview(
    params: GitHubRepoRef & { pullNumber: number; commitId: string; event: GitHubReviewEvent; body: string },
  ): Promise<{ id: number; state: string; htmlUrl: string }>;
  // pulls/merge PUT. GitHub refuses (409) when the head is no longer `sha`, and 405 when it cannot merge.
  mergePullRequest(
    params: GitHubRepoRef & {
      pullNumber: number;
      sha: string;
      mergeMethod: GitHubMergeMethod;
      commitTitle?: string;
      commitMessage?: string;
    },
  ): Promise<{ sha: string; merged: boolean; message: string }>;
  listBranches(
    params: GitHubRepoRef & { perPage: number; page: number },
  ): Promise<{ branches: GitHubBranch[]; hasMore: boolean }>;
  // The commit sha a branch, tag or sha names. 404 or 422 when it names none.
  getCommitSha(params: GitHubRepoRef & { ref: string }): Promise<string>;
  // git/refs POST for refs/heads/<branch> at `sha`. 422 when the branch already exists.
  createBranch(params: GitHubRepoRef & { branch: string; sha: string }): Promise<{ sha: string }>;
  // Newest first, from `ref` (the default branch when omitted), optionally only those touching `path`.
  listCommits(
    params: GitHubRepoRef & { ref?: string; path?: string; perPage: number; page: number },
  ): Promise<{ commits: GitHubCommit[]; hasMore: boolean }>;
  // search/code: GitHub code search syntax, default branches only.
  searchCode(params: {
    q: string;
    perPage: number;
    page: number;
  }): Promise<{ totalCount: number; items: GitHubCodeHit[] }>;
}

// An upstream failure: 404 for an unknown repository or file, 409 or 422 for a conflicting write.
export class GitHubApiError extends UpstreamApiError {
  override name = "GitHubApiError";
}

const GITHUB_API: UpstreamApi = {
  name: "GitHub",
  error: (status, message, kind) => new GitHubApiError(status, message, kind),
};

export const GITHUB_API_BASE_URL = "https://api.github.com";
const API_VERSION = "2022-11-28";

export interface GitHubRestClientOptions {
  // Returns the user's GitHub App access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://api.github.com. A GitHub Enterprise Server API root, or a local test server.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
  userAgent?: string;
}

const repoJson = z.object({
  name: z.string(),
  full_name: z.string(),
  owner: z.object({ login: z.string() }),
  default_branch: z.string(),
  private: z.boolean(),
  visibility: z.enum(["public", "private", "internal"]).optional(),
  description: z.string().nullable().optional(),
  archived: z.boolean().optional(),
  html_url: z.string(),
});

const fileJson = z.object({
  type: z.string(),
  path: z.string(),
  sha: z.string(),
  size: z.number(),
  content: z.string().optional(),
  encoding: z.string().optional(),
  html_url: z.string().nullable().optional(),
});

const issueJson = z.object({
  number: z.number(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  html_url: z.string(),
  repository_url: z.string(),
  user: z.object({ login: z.string() }).nullable(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string().nullable().optional() })])),
  body: z.string().nullable().optional(),
  pull_request: z.unknown().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});

const loginJson = z.object({ login: z.string() }).nullable().optional();
const labelsJson = z.array(z.union([z.string(), z.object({ name: z.string().nullable().optional() })]));

const issueDetailJson = issueJson.extend({
  assignees: z
    .array(z.object({ login: z.string() }))
    .nullable()
    .optional(),
  state_reason: z.string().nullable().optional(),
  comments: z.number(),
});

const commentJson = z.object({
  id: z.number(),
  user: loginJson,
  body: z.string().nullable().optional(),
  created_at: z.string(),
  html_url: z.string(),
});

const pullSummaryJson = z.object({
  number: z.number(),
  title: z.string(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().optional(),
  merged_at: z.string().nullable().optional(),
  user: loginJson,
  head: z.object({ ref: z.string(), sha: z.string() }),
  base: z.object({ ref: z.string() }),
  labels: labelsJson,
  created_at: z.string(),
  updated_at: z.string(),
  html_url: z.string(),
});

const pullJson = pullSummaryJson.extend({
  merged: z.boolean(),
  body: z.string().nullable().optional(),
  mergeable: z.boolean().nullable().optional(),
  additions: z.number(),
  deletions: z.number(),
  changed_files: z.number(),
});

const pullFileJson = z.object({
  filename: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  patch: z.string().optional(),
});

const branchJson = z.object({ name: z.string(), commit: z.object({ sha: z.string() }), protected: z.boolean() });

const commitJson = z.object({
  sha: z.string(),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string().optional(), date: z.string().optional() }).nullable(),
  }),
  author: loginJson,
  html_url: z.string(),
});

const codeHitJson = z.object({
  path: z.string(),
  sha: z.string(),
  html_url: z.string(),
  repository: z.object({ full_name: z.string() }),
});

function labelNames(labels: z.infer<typeof labelsJson>): string[] {
  return labels.map((label) => (typeof label === "string" ? label : (label.name ?? "")));
}

function toIssueSummary(item: z.infer<typeof issueJson>): GitHubIssueSummary {
  return {
    repo: item.repository_url.split("/").slice(-2).join("/"),
    number: item.number,
    title: item.title,
    state: item.state,
    isPullRequest: item.pull_request !== undefined,
    author: item.user?.login ?? "",
    labels: labelNames(item.labels),
    body: item.body ?? "",
    createdAt: item.created_at,
    updatedAt: item.updated_at,
    htmlUrl: item.html_url,
  };
}

function toPullSummary(json: z.infer<typeof pullSummaryJson>): GitHubPullSummary {
  return {
    number: json.number,
    title: json.title,
    state: json.state,
    merged: Boolean(json.merged_at),
    draft: json.draft ?? false,
    author: json.user?.login ?? "",
    head: json.head.ref,
    base: json.base.ref,
    labels: labelNames(json.labels),
    createdAt: json.created_at,
    updatedAt: json.updated_at,
    htmlUrl: json.html_url,
  };
}

function pageQuery(params: { perPage: number; page: number }, extra: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams({ ...extra, per_page: String(params.perPage), page: String(params.page) });
}

function toRepo(json: z.infer<typeof repoJson>): GitHubRepo {
  return {
    owner: json.owner.login,
    name: json.name,
    fullName: json.full_name,
    defaultBranch: json.default_branch,
    visibility: json.visibility ?? (json.private ? "private" : "public"),
    description: json.description ?? "",
    archived: json.archived ?? false,
    htmlUrl: json.html_url,
  };
}

function repoPath({ owner, repo }: GitHubRepoRef): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

// A file path or branch name in a URL path: each segment encoded, the slashes kept.
function encodeSegments(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export class GitHubRestClient implements GitHubClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(private readonly options: GitHubRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? GITHUB_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  // One API call: JSON in, parsed JSON out (null for 204). Every failure becomes a GitHubApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": this.userAgent,
      "X-GitHub-Api-Version": API_VERSION,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const { response, body: text } = await fetchUpstream(
      GITHUB_API,
      this.fetchImpl,
      `${this.baseUrl}${path}`,
      { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
      this.timeoutMs,
      (res) => res.text(),
    );
    if (!response.ok) throw errorFromResponse(response, text);
    return parseJsonBody(GITHUB_API, `${method} ${path}`, text, schema);
  }

  async listRepos(params: { perPage: number; page: number }) {
    const query = new URLSearchParams({
      per_page: String(params.perPage),
      page: String(params.page),
      sort: "pushed",
    });
    const repos = await this.request("GET", `/user/repos?${query}`, z.array(repoJson));
    return { repos: repos.map(toRepo), hasMore: repos.length === params.perPage };
  }

  async getRepo(ref: GitHubRepoRef) {
    return toRepo(await this.request("GET", repoPath(ref), repoJson));
  }

  async getFile(params: GitHubRepoRef & { path: string; ref?: string }) {
    const query = params.ref ? `?ref=${encodeURIComponent(params.ref)}` : "";
    const json = await this.request(
      "GET",
      `${repoPath(params)}/contents/${encodeSegments(params.path)}${query}`,
      z.union([fileJson, z.array(z.unknown())]),
    );
    if (Array.isArray(json) || json.type !== "file") {
      throw new GitHubApiError(400, `${params.path} is not a file`);
    }
    const base64 = json.encoding === "base64" ? (json.content ?? "").replace(/\s+/g, "") : "";
    return {
      path: json.path,
      sha: json.sha,
      size: json.size,
      contentBase64: base64,
      truncated: base64 === "" && json.size > 0,
      htmlUrl: json.html_url ?? "",
    };
  }

  async searchIssues(params: { q: string; perPage: number; page: number }) {
    const query = new URLSearchParams({ q: params.q, per_page: String(params.perPage), page: String(params.page) });
    const json = await this.request(
      "GET",
      `/search/issues?${query}`,
      z.object({ total_count: z.number(), items: z.array(issueJson) }),
    );
    return {
      totalCount: json.total_count,
      items: json.items.map(toIssueSummary),
    };
  }

  async createIssue(params: GitHubRepoRef & { title: string; body: string; labels: string[] }) {
    const json = await this.request(
      "POST",
      `${repoPath(params)}/issues`,
      z.object({ number: z.number(), html_url: z.string() }),
      { title: params.title, body: params.body, labels: params.labels },
    );
    return { number: json.number, htmlUrl: json.html_url };
  }

  async createIssueComment(params: GitHubRepoRef & { issueNumber: number; body: string }) {
    const json = await this.request(
      "POST",
      `${repoPath(params)}/issues/${params.issueNumber}/comments`,
      z.object({ id: z.number(), html_url: z.string() }),
      { body: params.body },
    );
    return { id: json.id, htmlUrl: json.html_url };
  }

  async createPullRequest(
    params: GitHubRepoRef & { title: string; head: string; base: string; body: string; draft: boolean },
  ) {
    const json = await this.request(
      "POST",
      `${repoPath(params)}/pulls`,
      z.object({ number: z.number(), html_url: z.string() }),
      { title: params.title, head: params.head, base: params.base, body: params.body, draft: params.draft },
    );
    return { number: json.number, htmlUrl: json.html_url };
  }

  async putFile(
    params: GitHubRepoRef & { path: string; branch: string; message: string; contentBase64: string; sha?: string },
  ) {
    const json = await this.request(
      "PUT",
      `${repoPath(params)}/contents/${encodeSegments(params.path)}`,
      z.object({
        content: z.object({ sha: z.string(), html_url: z.string().nullable().optional() }),
        commit: z.object({ sha: z.string() }),
      }),
      {
        message: params.message,
        content: params.contentBase64,
        branch: params.branch,
        ...(params.sha ? { sha: params.sha } : {}),
      },
    );
    return { commitSha: json.commit.sha, contentSha: json.content.sha, htmlUrl: json.content.html_url ?? "" };
  }

  async deleteBranch(params: GitHubRepoRef & { branch: string }) {
    await this.request("DELETE", `${repoPath(params)}/git/refs/heads/${encodeSegments(params.branch)}`, z.null());
  }

  async getIssue(params: GitHubRepoRef & { issueNumber: number }) {
    const json = await this.request("GET", `${repoPath(params)}/issues/${params.issueNumber}`, issueDetailJson);
    return {
      ...toIssueSummary(json),
      assignees: (json.assignees ?? []).map((user) => user.login),
      stateReason: json.state_reason ?? "",
      commentCount: json.comments,
    };
  }

  async listIssueComments(params: GitHubRepoRef & { issueNumber: number; perPage: number; page: number }) {
    const comments = await this.request(
      "GET",
      `${repoPath(params)}/issues/${params.issueNumber}/comments?${pageQuery(params)}`,
      z.array(commentJson),
    );
    return comments.map((comment) => ({
      id: comment.id,
      author: comment.user?.login ?? "",
      body: comment.body ?? "",
      createdAt: comment.created_at,
      htmlUrl: comment.html_url,
    }));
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
    const { owner: _owner, repo: _repo, issueNumber, stateReason, ...fields } = params;
    const json = await this.request(
      "PATCH",
      `${repoPath(params)}/issues/${issueNumber}`,
      z.object({ number: z.number(), state: z.enum(["open", "closed"]), html_url: z.string() }),
      { ...fields, ...(stateReason ? { state_reason: stateReason } : {}) },
    );
    return { number: json.number, state: json.state, htmlUrl: json.html_url };
  }

  async listPullRequests(
    params: GitHubRepoRef & { state: "open" | "closed" | "all"; base?: string; perPage: number; page: number },
  ) {
    const query = pageQuery(params, { state: params.state, ...(params.base ? { base: params.base } : {}) });
    const pulls = await this.request("GET", `${repoPath(params)}/pulls?${query}`, z.array(pullSummaryJson));
    return { pulls: pulls.map(toPullSummary), hasMore: pulls.length === params.perPage };
  }

  async getPullRequest(params: GitHubRepoRef & { pullNumber: number }) {
    const json = await this.request("GET", `${repoPath(params)}/pulls/${params.pullNumber}`, pullJson);
    return {
      ...toPullSummary(json),
      merged: json.merged,
      headSha: json.head.sha,
      body: json.body ?? "",
      mergeable: json.mergeable ?? null,
      additions: json.additions,
      deletions: json.deletions,
      changedFiles: json.changed_files,
    };
  }

  async listPullRequestFiles(params: GitHubRepoRef & { pullNumber: number; perPage: number; page: number }) {
    const files = await this.request(
      "GET",
      `${repoPath(params)}/pulls/${params.pullNumber}/files?${pageQuery(params)}`,
      z.array(pullFileJson),
    );
    return files.map((file) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      patch: file.patch ?? null,
    }));
  }

  async createPullRequestReview(
    params: GitHubRepoRef & { pullNumber: number; commitId: string; event: GitHubReviewEvent; body: string },
  ) {
    const json = await this.request(
      "POST",
      `${repoPath(params)}/pulls/${params.pullNumber}/reviews`,
      z.object({ id: z.number(), state: z.string(), html_url: z.string() }),
      { commit_id: params.commitId, event: params.event, body: params.body },
    );
    return { id: json.id, state: json.state, htmlUrl: json.html_url };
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
    const json = await this.request(
      "PUT",
      `${repoPath(params)}/pulls/${params.pullNumber}/merge`,
      z.object({ sha: z.string(), merged: z.boolean(), message: z.string() }),
      {
        sha: params.sha,
        merge_method: params.mergeMethod,
        ...(params.commitTitle !== undefined ? { commit_title: params.commitTitle } : {}),
        ...(params.commitMessage !== undefined ? { commit_message: params.commitMessage } : {}),
      },
    );
    return { sha: json.sha, merged: json.merged, message: json.message };
  }

  async listBranches(params: GitHubRepoRef & { perPage: number; page: number }) {
    const branches = await this.request(
      "GET",
      `${repoPath(params)}/branches?${pageQuery(params)}`,
      z.array(branchJson),
    );
    return {
      branches: branches.map((branch) => ({ name: branch.name, sha: branch.commit.sha, protected: branch.protected })),
      hasMore: branches.length === params.perPage,
    };
  }

  async getCommitSha(params: GitHubRepoRef & { ref: string }) {
    const json = await this.request(
      "GET",
      `${repoPath(params)}/commits/${encodeSegments(params.ref)}`,
      z.object({ sha: z.string() }),
    );
    return json.sha;
  }

  async createBranch(params: GitHubRepoRef & { branch: string; sha: string }) {
    const json = await this.request(
      "POST",
      `${repoPath(params)}/git/refs`,
      z.object({ object: z.object({ sha: z.string() }) }),
      { ref: `refs/heads/${params.branch}`, sha: params.sha },
    );
    return { sha: json.object.sha };
  }

  async listCommits(params: GitHubRepoRef & { ref?: string; path?: string; perPage: number; page: number }) {
    const query = pageQuery(params, {
      ...(params.ref ? { sha: params.ref } : {}),
      ...(params.path ? { path: params.path } : {}),
    });
    const commits = await this.request("GET", `${repoPath(params)}/commits?${query}`, z.array(commitJson));
    return {
      commits: commits.map((commit) => ({
        sha: commit.sha,
        message: commit.commit.message,
        author: commit.author?.login ?? commit.commit.author?.name ?? "",
        date: commit.commit.author?.date ?? "",
        htmlUrl: commit.html_url,
      })),
      hasMore: commits.length === params.perPage,
    };
  }

  async searchCode(params: { q: string; perPage: number; page: number }) {
    const json = await this.request(
      "GET",
      `/search/code?${pageQuery(params, { q: params.q })}`,
      z.object({ total_count: z.number(), items: z.array(codeHitJson) }),
    );
    return {
      totalCount: json.total_count,
      items: json.items.map((item) => ({
        repo: item.repository.full_name,
        path: item.path,
        sha: item.sha,
        htmlUrl: item.html_url,
      })),
    };
  }
}

// GitHub's error body is { message, documentation_url, errors? }. A 422's message is often only
// "Unprocessable Entity" or "Validation Failed"; the reason is in errors, as strings or { message }.
function errorFromResponse(response: Response, text: string): GitHubApiError {
  let message = "";
  try {
    const json = JSON.parse(text) as { message?: unknown; errors?: unknown };
    const reasons = (Array.isArray(json.errors) ? json.errors : [])
      .map((entry: unknown) =>
        typeof entry === "object" && entry !== null ? (entry as { message?: unknown }).message : entry,
      )
      .filter((reason): reason is string => typeof reason === "string" && reason !== "");
    if (typeof json.message === "string") message = [json.message, reasons.join("; ")].filter(Boolean).join(": ");
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = errorMessage(GITHUB_API, response, message);
  const rateLimited =
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
  if (rateLimited) return new GitHubApiError(429, `GitHub rate limit: ${message}`, "rate_limited");
  return new GitHubApiError(response.status, message);
}

// The REST client the gateway registers for the github connector.
export function createGitHubClient(options: GitHubRestClientOptions): GitHubClient {
  return new GitHubRestClient(options);
}
