// The slice of the GitHub REST API the actions use, as the GitHubClient interface, and a fetch-based
// implementation of it. The gateway builds a GitHubRestClient from the user's vaulted GitHub App token;
// FakeGitHubClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH, DEFAULT_USER_AGENT } from "../http.js";

// GitHub App permissions ("<permission>:<access>"), listed per action the way Gmail lists OAuth scopes.
// `metadata:read` is granted to every GitHub App; it is listed where an action reads repository details.
export const GITHUB_PERMISSIONS = {
  metadataRead: "metadata:read",
  contentsRead: "contents:read",
  contentsWrite: "contents:write",
  issuesRead: "issues:read",
  issuesWrite: "issues:write",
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
}

export type GitHubApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is GitHub's HTTP status (404 for an unknown repository or file, 409 or
// 422 for a conflicting write), 429 for a rate limit (GitHub sends 403 or 429), 504 for a timeout and
// 502 when GitHub could not be reached or answered with something that is not the API.
export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: GitHubApiErrorKind = "http",
  ) {
    super(message);
    this.name = "GitHubApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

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

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new GitHubApiError(504, `GitHub did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new GitHubApiError(502, `Could not reach GitHub: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (response.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new GitHubApiError(502, `GitHub answered ${method} ${path} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new GitHubApiError(502, `GitHub answered ${method} ${path} in an unexpected shape`, "network");
    }
    return parsed.data;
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
      items: json.items.map((item): GitHubIssueSummary => ({
        repo: item.repository_url.split("/").slice(-2).join("/"),
        number: item.number,
        title: item.title,
        state: item.state,
        isPullRequest: item.pull_request !== undefined,
        author: item.user?.login ?? "",
        labels: item.labels.map((label) => (typeof label === "string" ? label : (label.name ?? ""))),
        body: item.body ?? "",
        createdAt: item.created_at,
        updatedAt: item.updated_at,
        htmlUrl: item.html_url,
      })),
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
}

// GitHub's error body is { message, documentation_url, errors? }. The message is kept short and the
// token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): GitHubApiError {
  let message = "";
  try {
    const json = JSON.parse(text) as { message?: unknown };
    if (typeof json.message === "string") message = json.message;
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "GitHub request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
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
