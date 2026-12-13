// The slice of Jira Cloud's REST API v3 the actions use, as the JiraClient interface, and a fetch-based
// implementation of it. The gateway builds a JiraRestClient from the user's Atlassian access token
// (OAuth 2.0 3LO); FakeJiraClient (fake.ts) stands in for it in tests, CI and CONNECTOR_MODE=fake.
//
// A 3LO token is not tied to one Jira site, so every request goes to
// https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/..., with the cloud id read from
// https://api.atlassian.com/oauth/token/accessible-resources. A grant that covers several Jira sites is
// refused rather than guessed at (see pickJiraSite).
import { z } from "zod";

import { adfToText, textToAdf } from "./adf.js";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// Atlassian's classic scopes, which Atlassian recommends over the granular ones. Every Jira action
// needs read:jira-work; writes add write:jira-work. read:jira-user resolves an assignee's email to an
// account and reads the connected user (myself). offline_access is the connect flow's (refresh tokens).
export const JIRA_SCOPES = {
  // Read projects, issues, comments and transitions, and search with JQL.
  read: "read:jira-work",
  // Create and edit issues, post comments, transition, assign and delete issues.
  write: "write:jira-work",
  // Look users up by email address, and read the connected user.
  readUser: "read:jira-user",
} as const;

// Jira's three status categories: To Do ("new"), In Progress ("indeterminate") and Done ("done").
export const JIRA_STATUS_CATEGORIES = ["new", "indeterminate", "done"] as const;
export type JiraStatusCategory = (typeof JIRA_STATUS_CATEGORIES)[number];

// "ENG": a project key starts with a letter, then letters, digits or underscores (Jira's default rule,
// upper case; Jira matches keys in any case).
const PROJECT_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,254}$/;
// "ENG-42".
const ISSUE_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,254}-[1-9][0-9]{0,9}$/;

export function isJiraProjectKey(value: string): boolean {
  return PROJECT_KEY_PATTERN.test(value);
}

export function isJiraIssueKey(value: string): boolean {
  return ISSUE_KEY_PATTERN.test(value);
}

export interface JiraSite {
  // The cloud id in every API path.
  cloudId: string;
  // "https://acme.atlassian.net", for browse links.
  url: string;
  name: string;
}

export interface JiraUser {
  accountId: string;
  displayName: string;
  // Empty when the user's profile visibility hides it.
  email: string;
  // "atlassian" for a person; "app" and "customer" (a Jira Service Management portal customer) are not.
  accountType: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
  subtask: boolean;
}

export interface JiraComment {
  id: string;
  author: string;
  body: string;
  created: string;
}

export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
  description: string;
  project: JiraProject;
  issueType: JiraIssueType;
  status: { name: string; category: JiraStatusCategory };
  assignee: JiraUser | null;
  reporter: JiraUser | null;
  labels: string[];
  // The priority's name, or "" when the project has none.
  priority: string;
  created: string;
  updated: string;
  // Present on getIssue only; searches leave comments out.
  comments: JiraComment[];
  // More comments than one page holds.
  commentsTruncated: boolean;
}

export interface JiraTransition {
  id: string;
  // The transition's own name ("Start progress"); `to` is the status it leads to.
  name: string;
  to: { name: string; category: JiraStatusCategory };
}

export interface JiraCreateIssueInput {
  projectKey: string;
  issueTypeId: string;
  summary: string;
  description: string;
  labels: string[];
  assigneeAccountId?: string;
}

export interface JiraClient {
  // The connected user (GET /myself).
  myself(): Promise<JiraUser>;
  // An enhanced JQL search (POST /search/jql). `nextPageToken` pages.
  searchIssues(params: {
    jql: string;
    maxResults: number;
    nextPageToken?: string;
  }): Promise<{ issues: JiraIssue[]; nextPageToken?: string }>;
  // 404 for an unknown issue, or one the user cannot see.
  getIssue(key: string): Promise<JiraIssue>;
  // 404 for an unknown project, or one the user cannot see.
  getProject(key: string): Promise<JiraProject>;
  // The issue types the user can create in the project.
  issueTypes(projectKey: string): Promise<JiraIssueType[]>;
  createIssue(input: JiraCreateIssueInput): Promise<{ id: string; key: string }>;
  addComment(issueKey: string, body: string): Promise<{ id: string }>;
  // The transitions open to the user from the issue's current status.
  transitions(issueKey: string): Promise<JiraTransition[]>;
  transitionIssue(issueKey: string, transitionId: string): Promise<void>;
  // An exact, case-insensitive email match among users the connected user can see, or null.
  findUserByEmail(email: string): Promise<JiraUser | null>;
  // null unassigns.
  assignIssue(issueKey: string, accountId: string | null): Promise<void>;
  deleteIssue(issueKey: string, options: { deleteSubtasks: boolean }): Promise<void>;
  // "https://acme.atlassian.net/browse/ENG-42".
  browseUrl(issueKey: string): Promise<string>;
}

export type JiraApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Jira's HTTP status (401 for a refused token, 403 without permission,
// 404 for an unknown issue or project, 400 for an invalid field), 429 for a rate limit, 504 for a
// timeout and 502 when Atlassian could not be reached or answered with something that is not the API.
// 409 when the grant covers no Jira site, or more than one.
export class JiraApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: JiraApiErrorKind = "http",
  ) {
    super(message);
    this.name = "JiraApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

export const ATLASSIAN_API_BASE_URL = "https://api.atlassian.com";
// The comments getIssue reads, newest kept when there are more.
const MAX_COMMENTS = 50;
const ISSUE_FIELDS = [
  "summary",
  "description",
  "project",
  "issuetype",
  "status",
  "assignee",
  "reporter",
  "labels",
  "priority",
  "created",
  "updated",
];

export interface JiraRestClientOptions {
  // Returns the user's Atlassian access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // The site this connection was made for (jiraCloudIdOf), so the client never acts on another one.
  // Without it, or when it returns null, the client uses the grant's one Jira site.
  pinnedCloudId?: () => Promise<string | null>;
  // Defaults to https://api.atlassian.com. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const accessibleResourcesJson = z.array(
  z.object({
    id: z.string().min(1),
    url: z.string(),
    name: z.string().optional(),
    scopes: z.array(z.string()).optional(),
  }),
);

// The one Jira site a grant covers. accessible-resources lists every site (and product) the user
// granted this app; an entry without a Jira scope is another product's (Confluence), and one site can
// appear once per product. Zero or several Jira sites is refused: picking one would mean acting on a
// site nobody chose.
// A connection's externalAccountId is "<cloudId>:<accountId>": the Jira site it was made for, then the
// Atlassian account (whose own id may contain ":"). Pinning the site keeps a connection on the site its
// rules were written for when the grant later covers another one.
export function jiraConnectionAccountId(cloudId: string, accountId: string): string {
  return `${cloudId}:${accountId}`;
}

const CLOUD_ID = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):./i;

/** The site a connection's externalAccountId names, or null when it names none. */
export function jiraCloudIdOf(externalAccountId: string): string | null {
  return CLOUD_ID.exec(externalAccountId)?.[1]?.toLowerCase() ?? null;
}

// The Jira site a grant covers. With `pinned`, that site and no other, or a 409 when the grant no
// longer covers it; without, the grant's one Jira site.
export function pickJiraSite(resources: z.infer<typeof accessibleResourcesJson>, pinned?: string | null): JiraSite {
  const jira = new Map<string, JiraSite>();
  for (const resource of resources) {
    if (!(resource.scopes ?? []).some((scope) => scope.includes("jira"))) continue;
    jira.set(resource.id, {
      cloudId: resource.id,
      url: resource.url.replace(/\/+$/, ""),
      name: resource.name ?? resource.url,
    });
  }
  const sites = [...jira.values()];
  if (pinned) {
    const site = sites.find((candidate) => candidate.cloudId.toLowerCase() === pinned.toLowerCase());
    if (site) return site;
    throw new JiraApiError(
      409,
      "This Atlassian account no longer grants access to the Jira site this connection was made for; reconnect Jira.",
    );
  }
  if (sites.length === 1) return sites[0];
  if (sites.length === 0) throw new JiraApiError(409, "This Atlassian account has not granted access to a Jira site");
  throw new JiraApiError(
    409,
    `This Atlassian account granted access to ${sites.length} Jira sites; Gatepoint works with one. ` +
      "Remove the others under Connected apps in the Atlassian account settings, then reconnect.",
  );
}

const userJson = z.object({
  accountId: z.string(),
  displayName: z.string().optional(),
  emailAddress: z.string().optional(),
  accountType: z.string().optional(),
});

const projectJson = z.object({ id: z.string(), key: z.string(), name: z.string().optional() });
const issueTypeJson = z.object({ id: z.string(), name: z.string(), subtask: z.boolean().optional() });
const statusCategoryKey = z
  .string()
  .transform((key): JiraStatusCategory =>
    key === "done" ? "done" : key === "indeterminate" ? "indeterminate" : "new",
  );
const statusJson = z.object({
  name: z.string(),
  statusCategory: z.object({ key: statusCategoryKey }).optional(),
});

const commentJson = z.object({
  id: z.string(),
  author: userJson.optional(),
  body: z.unknown().optional(),
  created: z.string().optional(),
});

const issueJson = z.object({
  id: z.string(),
  key: z.string(),
  fields: z.object({
    summary: z.string().nullish(),
    description: z.unknown().optional(),
    project: projectJson,
    issuetype: issueTypeJson,
    status: statusJson,
    assignee: userJson.nullish(),
    reporter: userJson.nullish(),
    labels: z.array(z.string()).nullish(),
    priority: z.object({ name: z.string() }).nullish(),
    created: z.string().nullish(),
    updated: z.string().nullish(),
    comment: z
      .object({ comments: z.array(commentJson), total: z.number().optional(), maxResults: z.number().optional() })
      .nullish(),
  }),
});

function toUser(json: z.infer<typeof userJson>): JiraUser {
  return {
    accountId: json.accountId,
    displayName: json.displayName ?? "",
    email: (json.emailAddress ?? "").toLowerCase(),
    accountType: json.accountType ?? "atlassian",
  };
}

function toProject(json: z.infer<typeof projectJson>): JiraProject {
  return { id: json.id, key: json.key, name: json.name ?? json.key };
}

function toIssueType(json: z.infer<typeof issueTypeJson>): JiraIssueType {
  return { id: json.id, name: json.name, subtask: json.subtask ?? false };
}

function toIssue(json: z.infer<typeof issueJson>): JiraIssue {
  const { fields } = json;
  const comments = fields.comment?.comments ?? [];
  const total = fields.comment?.total ?? comments.length;
  return {
    id: json.id,
    key: json.key,
    summary: fields.summary ?? "",
    description: adfToText(fields.description),
    project: toProject(fields.project),
    issueType: toIssueType(fields.issuetype),
    status: { name: fields.status.name, category: fields.status.statusCategory?.key ?? "new" },
    assignee: fields.assignee ? toUser(fields.assignee) : null,
    reporter: fields.reporter ? toUser(fields.reporter) : null,
    labels: fields.labels ?? [],
    priority: fields.priority?.name ?? "",
    created: fields.created ?? "",
    updated: fields.updated ?? "",
    comments: comments.map((comment) => ({
      id: comment.id,
      author: comment.author?.displayName || comment.author?.emailAddress || "",
      body: adfToText(comment.body),
      created: comment.created ?? "",
    })),
    commentsTruncated: total > comments.length,
  };
}

const enc = encodeURIComponent;

// Jira Service Management's property for an internal (agent-only) comment.
export const INTERNAL_COMMENT_PROPERTY = { key: "sd.public.comment", value: { internal: true } } as const;

export class JiraRestClient implements JiraClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  // One lookup per client; the gateway builds a client per call.
  private sitePromise: Promise<JiraSite> | undefined;

  constructor(private readonly options: JiraRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? ATLASSIAN_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // The Jira site this grant covers. A failed lookup is not remembered, so the next call tries again.
  site(): Promise<JiraSite> {
    this.sitePromise ??= Promise.all([
      this.request("GET", "/oauth/token/accessible-resources", accessibleResourcesJson),
      this.options.pinnedCloudId?.() ?? null,
    ])
      .then(([resources, pinned]) => pickJiraSite(resources, pinned))
      .catch((error: unknown) => {
        this.sitePromise = undefined;
        throw error;
      });
    return this.sitePromise;
  }

  private async jira<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const { cloudId } = await this.site();
    return this.request(method, `/ex/jira/${enc(cloudId)}/rest/api/3${path}`, schema, body);
  }

  // One API call: JSON in, parsed JSON out (null for 204). Every failure becomes a JiraApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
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
      if (signal.aborted) throw new JiraApiError(504, `Jira did not answer within ${this.timeoutMs} ms`, "timeout");
      throw new JiraApiError(502, `Could not reach Jira: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown = null;
    if (response.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new JiraApiError(502, `Jira answered ${method} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new JiraApiError(502, `Jira answered ${method} in an unexpected shape`, "network");
    return parsed.data;
  }

  async myself() {
    return toUser(await this.jira("GET", "/myself", userJson));
  }

  async searchIssues(params: { jql: string; maxResults: number; nextPageToken?: string }) {
    const json = await this.jira(
      "POST",
      "/search/jql",
      z.object({ issues: z.array(issueJson).optional(), nextPageToken: z.string().nullish() }),
      {
        jql: params.jql,
        maxResults: params.maxResults,
        fields: ISSUE_FIELDS,
        ...(params.nextPageToken ? { nextPageToken: params.nextPageToken } : {}),
      },
    );
    return {
      issues: (json.issues ?? []).map(toIssue),
      ...(json.nextPageToken ? { nextPageToken: json.nextPageToken } : {}),
    };
  }

  async getIssue(key: string) {
    const query = new URLSearchParams({ fields: [...ISSUE_FIELDS, "comment"].join(",") });
    const issue = toIssue(await this.jira("GET", `/issue/${enc(key)}?${query}`, issueJson));
    return issue.comments.length > MAX_COMMENTS
      ? { ...issue, comments: issue.comments.slice(-MAX_COMMENTS), commentsTruncated: true }
      : issue;
  }

  async getProject(key: string) {
    return toProject(await this.jira("GET", `/project/${enc(key)}`, projectJson));
  }

  async issueTypes(projectKey: string) {
    const json = await this.jira(
      "GET",
      `/issue/createmeta/${enc(projectKey)}/issuetypes?maxResults=200`,
      z.object({ issueTypes: z.array(issueTypeJson).optional(), values: z.array(issueTypeJson).optional() }),
    );
    return (json.issueTypes ?? json.values ?? []).map(toIssueType);
  }

  async createIssue(input: JiraCreateIssueInput) {
    const json = await this.jira("POST", "/issue", z.object({ id: z.string(), key: z.string() }), {
      fields: {
        project: { key: input.projectKey },
        issuetype: { id: input.issueTypeId },
        summary: input.summary,
        ...(input.description ? { description: textToAdf(input.description) } : {}),
        ...(input.labels.length > 0 ? { labels: input.labels } : {}),
        ...(input.assigneeAccountId ? { assignee: { accountId: input.assigneeAccountId } } : {}),
      },
    });
    return { id: json.id, key: json.key };
  }

  // Always an internal note: on a Jira Service Management issue a comment without this property is
  // public and emailed to the customer, which no fact tells policy about. Other projects ignore it.
  async addComment(issueKey: string, body: string) {
    const json = await this.jira("POST", `/issue/${enc(issueKey)}/comment`, z.object({ id: z.string() }), {
      body: textToAdf(body),
      properties: [INTERNAL_COMMENT_PROPERTY],
    });
    return { id: json.id };
  }

  async transitions(issueKey: string) {
    const json = await this.jira(
      "GET",
      `/issue/${enc(issueKey)}/transitions`,
      z.object({
        transitions: z.array(z.object({ id: z.string(), name: z.string(), to: statusJson })).optional(),
      }),
    );
    return (json.transitions ?? []).map((transition) => ({
      id: transition.id,
      name: transition.name,
      to: { name: transition.to.name, category: transition.to.statusCategory?.key ?? "new" },
    }));
  }

  async transitionIssue(issueKey: string, transitionId: string) {
    await this.jira("POST", `/issue/${enc(issueKey)}/transitions`, z.null(), { transition: { id: transitionId } });
  }

  async findUserByEmail(email: string) {
    const wanted = email.toLowerCase();
    const query = new URLSearchParams({ query: email, maxResults: "20" });
    const users = await this.jira("GET", `/user/search?${query}`, z.array(userJson));
    const match = users.map(toUser).find((user) => user.email === wanted);
    return match ?? null;
  }

  async assignIssue(issueKey: string, accountId: string | null) {
    await this.jira("PUT", `/issue/${enc(issueKey)}/assignee`, z.null(), { accountId });
  }

  async deleteIssue(issueKey: string, options: { deleteSubtasks: boolean }) {
    const query = new URLSearchParams({ deleteSubtasks: String(options.deleteSubtasks) });
    await this.jira("DELETE", `/issue/${enc(issueKey)}?${query}`, z.null());
  }

  async browseUrl(issueKey: string) {
    return `${(await this.site()).url}/browse/${enc(issueKey)}`;
  }
}

export function createJiraClient(options: JiraRestClientOptions): JiraRestClient {
  return new JiraRestClient(options);
}

// Jira's error body is { errorMessages: [...], errors: { field: message } }; the gateway at
// api.atlassian.com answers { code, message }. The message is kept short and the token never appears in
// it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): JiraApiError {
  let message = "";
  try {
    const json = JSON.parse(text) as { errorMessages?: unknown; errors?: unknown; message?: unknown };
    const parts: string[] = [];
    if (Array.isArray(json.errorMessages)) {
      parts.push(...json.errorMessages.filter((entry): entry is string => typeof entry === "string"));
    }
    if (json.errors && typeof json.errors === "object") {
      for (const [field, value] of Object.entries(json.errors as Record<string, unknown>)) {
        if (typeof value === "string") parts.push(`${field}: ${value}`);
      }
    }
    if (typeof json.message === "string") parts.push(json.message);
    message = parts.join("; ");
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Jira request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  if (response.status === 429) return new JiraApiError(429, `Jira rate limit: ${message}`, "rate_limited");
  return new JiraApiError(response.status, message);
}
