// The slice of the Linear GraphQL API the actions use, as the LinearClient interface, and a fetch-based
// implementation of it. The gateway builds a LinearGraphQLClient from the user's vaulted Linear OAuth
// token; FakeLinearClient (fake.ts) stands in for it in tests and the demo.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH, DEFAULT_USER_AGENT } from "../http.js";

// Linear OAuth scopes. `read` is needed by every action (the gateway reads the issue and its team before
// policy runs). `issues:create` covers creating and updating issues and `comments:create` creating
// comments, without general write access; only archiving needs `write`.
export const LINEAR_SCOPES = {
  read: "read",
  write: "write",
  issuesCreate: "issues:create",
  commentsCreate: "comments:create",
} as const;

// Linear's workflow state categories. Every team names its own states ("Done", "Shipped", "Resolved")
// but each one has one of these types, so policy keys on the type.
export const LINEAR_STATE_TYPES = ["triage", "backlog", "unstarted", "started", "completed", "canceled"] as const;
export type LinearStateType = (typeof LINEAR_STATE_TYPES)[number];

// The state types that count as closed: done or canceled.
export const LINEAR_CLOSED_STATE_TYPES: readonly LinearStateType[] = ["completed", "canceled"];
export const LINEAR_OPEN_STATE_TYPES: readonly LinearStateType[] = ["triage", "backlog", "unstarted", "started"];

// The most labels read per issue; a fuller page sets labelsTruncated.
export const LINEAR_ISSUE_LABEL_PAGE = 50;

// Linear's priorities: 0 none, 1 urgent, 2 high, 3 medium, 4 low.
export const LINEAR_PRIORITIES = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 } as const;
export const LINEAR_PRIORITY_LABELS = ["No priority", "Urgent", "High", "Medium", "Low"] as const;

export interface LinearUser {
  id: string;
  name: string;
  email: string;
  // A guest is invited to some teams only, typically from outside the organization.
  guest: boolean;
}

export interface LinearState {
  id: string;
  name: string;
  type: LinearStateType;
}

export interface LinearLabel {
  id: string;
  name: string;
  // The label group it sits in ("Security" for "Security/Vulnerability"), or null.
  parentName: string | null;
}

export interface LinearTeamRef {
  id: string;
  // The issue identifier prefix, e.g. "ENG" in ENG-42.
  key: string;
  name: string;
  // A private team is visible only to its members.
  private: boolean;
}

export interface LinearTeam extends LinearTeamRef {
  // In workflow order.
  states: LinearState[];
  // Labels usable on the team's issues: the team's own and the workspace-wide ones.
  labels: LinearLabel[];
}

export interface LinearProject {
  id: string;
  name: string;
  // Keys of the teams the project belongs to.
  teamKeys: string[];
}

export interface LinearComment {
  id: string;
  body: string;
  // The author's name, or "" for an integration or a deleted user.
  author: string;
  authorEmail: string;
  createdAt: string;
}

export interface LinearIssue {
  id: string;
  // "ENG-42".
  identifier: string;
  title: string;
  description: string;
  url: string;
  priority: number;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  team: LinearTeamRef;
  state: LinearState;
  assignee: LinearUser | null;
  labels: LinearLabel[];
  // The issue has more labels than one page holds, so `labels` is not all of them. Policy then treats
  // the issue as confidential: a label past the page could be "Security".
  labelsTruncated: boolean;
  project: { id: string; name: string } | null;
}

export interface LinearIssueWithComments extends LinearIssue {
  // Oldest first, at most 50.
  comments: LinearComment[];
}

export interface LinearSearchParams {
  // Matched against the title and description, case-insensitively. Empty matches every issue.
  query: string;
  teamId?: string;
  stateTypes?: readonly LinearStateType[];
  assigneeId?: string;
  first: number;
  // The endCursor of the previous page.
  after?: string;
}

export interface LinearIssueCreateInput {
  teamId: string;
  title: string;
  description: string;
  priority?: number;
  assigneeId?: string;
  labelIds?: string[];
  projectId?: string;
}

export interface LinearIssueUpdateInput {
  stateId?: string;
  // null unassigns.
  assigneeId?: string | null;
  priority?: number;
  // Replaces the issue's labels.
  labelIds?: string[];
}

export interface LinearIssueRef {
  id: string;
  identifier: string;
  url: string;
}

export interface LinearClient {
  // The user the token belongs to.
  viewer(): Promise<LinearUser>;
  // A team by key ("ENG", any case) or id, with its workflow states and labels. 404 when unknown.
  getTeam(keyOrId: string): Promise<LinearTeam>;
  // An issue by id or identifier ("ENG-42"), archived or not, with its comments. 404 when unknown.
  getIssue(idOrIdentifier: string): Promise<LinearIssueWithComments>;
  // Non-archived issues, most recently updated first.
  searchIssues(params: LinearSearchParams): Promise<{ issues: LinearIssue[]; endCursor: string | null }>;
  // A workspace member by email (any case), or null.
  findUserByEmail(email: string): Promise<LinearUser | null>;
  getProject(id: string): Promise<LinearProject>;
  createIssue(input: LinearIssueCreateInput): Promise<LinearIssueRef>;
  createComment(input: { issueId: string; body: string }): Promise<{ id: string; url: string }>;
  updateIssue(id: string, input: LinearIssueUpdateInput): Promise<LinearIssueRef>;
  archiveIssue(id: string): Promise<void>;
}

export type LinearApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is an HTTP-style status: 400 for input Linear refused, 401 for a bad
// or revoked token, 403 for a missing scope or team access, 404 for an unknown issue, team, user or
// project, 429 for a rate or complexity limit, 504 for a timeout and 502 when Linear could not be
// reached or answered with something that is not the API. `code` is Linear's extensions.code
// ("RATELIMITED", "AUTHENTICATION_ERROR", ...) when it sent one.
export class LinearApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: LinearApiErrorKind = "http",
    readonly code?: string,
  ) {
    super(message);
    this.name = "LinearApiError";
  }
}

// ---- GraphQL implementation --------------------------------------------------------------------

export const LINEAR_GRAPHQL_URL = "https://api.linear.app/graphql";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isLinearUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export interface LinearGraphQLClientOptions {
  // Returns the user's Linear OAuth access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://api.linear.app/graphql. A local test server in tests.
  endpoint?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
  userAgent?: string;
}

const USER_FIELDS = "id name email guest";
const LABEL_FIELDS = "id name parent { name }";
const ISSUE_FIELDS = `
  id identifier title description url priority createdAt updatedAt archivedAt
  team { id key name private }
  state { id name type }
  assignee { ${USER_FIELDS} }
  labels(first: ${LINEAR_ISSUE_LABEL_PAGE}) { nodes { ${LABEL_FIELDS} } pageInfo { hasNextPage } }
  project { id name }
`;

const userJson = z.object({ id: z.string(), name: z.string(), email: z.string(), guest: z.boolean().optional() });
const labelJson = z.object({
  id: z.string(),
  name: z.string(),
  parent: z.object({ name: z.string() }).nullable().optional(),
});
const stateJson = z.object({ id: z.string(), name: z.string(), type: z.enum(LINEAR_STATE_TYPES) });
const teamRefJson = z.object({ id: z.string(), key: z.string(), name: z.string(), private: z.boolean().optional() });
const issueJson = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  url: z.string(),
  priority: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  archivedAt: z.string().nullable().optional(),
  team: teamRefJson,
  state: stateJson,
  assignee: userJson.nullable().optional(),
  labels: z.object({ nodes: z.array(labelJson), pageInfo: z.object({ hasNextPage: z.boolean() }) }),
  project: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
});
const commentJson = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: z.string(),
  user: z.object({ name: z.string(), email: z.string() }).nullable().optional(),
});
const issueRefJson = z.object({ id: z.string(), identifier: z.string(), url: z.string() });

function toUser(json: z.infer<typeof userJson>): LinearUser {
  return { id: json.id, name: json.name, email: json.email, guest: json.guest ?? false };
}

function toLabel(json: z.infer<typeof labelJson>): LinearLabel {
  return { id: json.id, name: json.name, parentName: json.parent?.name ?? null };
}

function toTeamRef(json: z.infer<typeof teamRefJson>): LinearTeamRef {
  return { id: json.id, key: json.key, name: json.name, private: json.private ?? false };
}

function toIssue(json: z.infer<typeof issueJson>): LinearIssue {
  return {
    id: json.id,
    identifier: json.identifier,
    title: json.title,
    description: json.description ?? "",
    url: json.url,
    priority: json.priority,
    createdAt: json.createdAt,
    updatedAt: json.updatedAt,
    archivedAt: json.archivedAt ?? null,
    team: toTeamRef(json.team),
    state: json.state,
    assignee: json.assignee ? toUser(json.assignee) : null,
    labels: json.labels.nodes.map(toLabel),
    labelsTruncated: json.labels.pageInfo.hasNextPage,
    project: json.project ?? null,
  };
}

// A mutation payload Linear answered with success: false.
function requireSuccess(operation: string, success: boolean): void {
  if (!success) throw new LinearApiError(502, `Linear did not apply ${operation}`, "network");
}

const graphQLErrorJson = z.object({
  message: z.string().optional(),
  extensions: z
    .object({
      code: z.string().optional(),
      type: z.string().optional(),
      userError: z.boolean().optional(),
      userPresentableMessage: z.string().optional(),
    })
    .passthrough()
    .optional(),
});

export class LinearGraphQLClient implements LinearClient {
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(private readonly options: LinearGraphQLClientOptions) {
    this.endpoint = options.endpoint ?? LINEAR_GRAPHQL_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  }

  // One GraphQL operation. Every failure, including a 200 that carries errors[], becomes a
  // LinearApiError; `data` is then checked against `schema`.
  private async request<T extends z.ZodTypeAny>(
    operation: string,
    query: string,
    variables: Record<string, unknown>,
    schema: T,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": this.userAgent,
        },
        body: JSON.stringify({ query, variables, operationName: operation }),
        signal,
      });
      text = await response.text();
    } catch (error) {
      if (signal.aborted) {
        throw new LinearApiError(504, `Linear did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new LinearApiError(502, `Could not reach Linear: ${(error as Error).message}`, "network");
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      if (!response.ok) throw errorFromStatus(response, "");
      throw new LinearApiError(502, `Linear answered ${operation} with a body that is not JSON`, "network");
    }

    const body = z
      .object({ data: z.unknown().optional(), errors: z.array(graphQLErrorJson).optional() })
      .safeParse(json);
    if (body.success && body.data.errors && body.data.errors.length > 0) {
      throw errorFromGraphQL(response, body.data.errors);
    }
    if (!response.ok) throw errorFromStatus(response, "");
    if (!body.success) {
      throw new LinearApiError(502, `Linear answered ${operation} in an unexpected shape`, "network");
    }
    const parsed = schema.safeParse(body.data.data);
    if (!parsed.success) {
      throw new LinearApiError(502, `Linear answered ${operation} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async viewer() {
    const data = await this.request(
      "Viewer",
      `query Viewer { viewer { ${USER_FIELDS} } }`,
      {},
      z.object({ viewer: userJson }),
    );
    return toUser(data.viewer);
  }

  async getTeam(keyOrId: string) {
    const filter = isLinearUuid(keyOrId) ? { id: { eq: keyOrId } } : { key: { eqIgnoreCase: keyOrId } };
    const data = await this.request(
      "Team",
      `query Team($filter: TeamFilter) {
        teams(filter: $filter, first: 1) {
          nodes {
            id key name private
            states(first: 100) { nodes { id name type position } }
            labels(first: 250) { nodes { ${LABEL_FIELDS} } }
          }
        }
        issueLabels(filter: { team: { null: true } }, first: 250) { nodes { ${LABEL_FIELDS} } }
      }`,
      { filter },
      z.object({
        teams: z.object({
          nodes: z.array(
            teamRefJson.extend({
              states: z.object({ nodes: z.array(stateJson.extend({ position: z.number().optional() })) }),
              labels: z.object({ nodes: z.array(labelJson) }),
            }),
          ),
        }),
        issueLabels: z.object({ nodes: z.array(labelJson) }),
      }),
    );
    const team = data.teams.nodes[0];
    if (!team) throw new LinearApiError(404, "Unknown Linear team");
    const states = [...team.states.nodes].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return {
      ...toTeamRef(team),
      states: states.map(({ id, name, type }) => ({ id, name, type })),
      labels: [...team.labels.nodes, ...data.issueLabels.nodes].map(toLabel),
    };
  }

  async getIssue(idOrIdentifier: string) {
    const data = await this.request(
      "Issue",
      `query Issue($id: String!) {
        issue(id: $id) {
          ${ISSUE_FIELDS}
          comments(first: 50, orderBy: createdAt) { nodes { id body createdAt user { name email } } }
        }
      }`,
      { id: idOrIdentifier },
      z.object({
        issue: issueJson.extend({ comments: z.object({ nodes: z.array(commentJson) }) }).nullable(),
      }),
    );
    if (!data.issue) throw new LinearApiError(404, "Unknown Linear issue");
    const comments = [...data.issue.comments.nodes].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return {
      ...toIssue(data.issue),
      comments: comments.map((comment) => ({
        id: comment.id,
        body: comment.body,
        author: comment.user?.name ?? "",
        authorEmail: comment.user?.email ?? "",
        createdAt: comment.createdAt,
      })),
    };
  }

  async searchIssues(params: LinearSearchParams) {
    const filter: Record<string, unknown> = {};
    if (params.teamId) filter.team = { id: { eq: params.teamId } };
    if (params.stateTypes) filter.state = { type: { in: [...params.stateTypes] } };
    if (params.assigneeId) filter.assignee = { id: { eq: params.assigneeId } };
    const query = params.query.trim();
    if (query !== "") {
      filter.or = [{ title: { containsIgnoreCase: query } }, { description: { containsIgnoreCase: query } }];
    }
    const data = await this.request(
      "Issues",
      `query Issues($filter: IssueFilter, $first: Int!, $after: String) {
        issues(filter: $filter, first: $first, after: $after, orderBy: updatedAt) {
          nodes { ${ISSUE_FIELDS} }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { filter, first: params.first, after: params.after ?? null },
      z.object({
        issues: z.object({
          nodes: z.array(issueJson),
          pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable().optional() }),
        }),
      }),
    );
    const { nodes, pageInfo } = data.issues;
    return { issues: nodes.map(toIssue), endCursor: pageInfo.hasNextPage ? (pageInfo.endCursor ?? null) : null };
  }

  async findUserByEmail(email: string) {
    const data = await this.request(
      "UserByEmail",
      `query UserByEmail($email: String!) {
        users(filter: { email: { eqIgnoreCase: $email } }, first: 1) { nodes { ${USER_FIELDS} } }
      }`,
      { email },
      z.object({ users: z.object({ nodes: z.array(userJson) }) }),
    );
    const user = data.users.nodes[0];
    return user ? toUser(user) : null;
  }

  async getProject(id: string) {
    const data = await this.request(
      "Project",
      `query Project($id: String!) { project(id: $id) { id name teams(first: 50) { nodes { key } } } }`,
      { id },
      z.object({
        project: z
          .object({
            id: z.string(),
            name: z.string(),
            teams: z.object({ nodes: z.array(z.object({ key: z.string() })) }),
          })
          .nullable(),
      }),
    );
    if (!data.project) throw new LinearApiError(404, "Unknown Linear project");
    return { id: data.project.id, name: data.project.name, teamKeys: data.project.teams.nodes.map((t) => t.key) };
  }

  async createIssue(input: LinearIssueCreateInput) {
    const data = await this.request(
      "IssueCreate",
      `mutation IssueCreate($input: IssueCreateInput!) {
        issueCreate(input: $input) { success issue { id identifier url } }
      }`,
      { input },
      z.object({ issueCreate: z.object({ success: z.boolean(), issue: issueRefJson.nullable().optional() }) }),
    );
    requireSuccess("the new issue", data.issueCreate.success && !!data.issueCreate.issue);
    return data.issueCreate.issue!;
  }

  async createComment(input: { issueId: string; body: string }) {
    const data = await this.request(
      "CommentCreate",
      `mutation CommentCreate($input: CommentCreateInput!) {
        commentCreate(input: $input) { success comment { id url } }
      }`,
      { input },
      z.object({
        commentCreate: z.object({
          success: z.boolean(),
          comment: z.object({ id: z.string(), url: z.string() }).nullable().optional(),
        }),
      }),
    );
    requireSuccess("the comment", data.commentCreate.success && !!data.commentCreate.comment);
    return data.commentCreate.comment!;
  }

  async updateIssue(id: string, input: LinearIssueUpdateInput) {
    const data = await this.request(
      "IssueUpdate",
      `mutation IssueUpdate($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success issue { id identifier url } }
      }`,
      { id, input },
      z.object({ issueUpdate: z.object({ success: z.boolean(), issue: issueRefJson.nullable().optional() }) }),
    );
    requireSuccess("the update", data.issueUpdate.success && !!data.issueUpdate.issue);
    return data.issueUpdate.issue!;
  }

  async archiveIssue(id: string) {
    const data = await this.request(
      "IssueArchive",
      `mutation IssueArchive($id: String!) { issueArchive(id: $id) { success } }`,
      { id },
      z.object({ issueArchive: z.object({ success: z.boolean() }) }),
    );
    requireSuccess("the archive", data.issueArchive.success);
  }
}

// ---- Error mapping -----------------------------------------------------------------------------

// Linear's extensions.code values, mapped to an HTTP-style status.
const CODE_STATUS: Record<string, number> = {
  AUTHENTICATION_ERROR: 401,
  FORBIDDEN: 403,
  ENTITY_NOT_FOUND: 404,
  INVALID_INPUT: 400,
  BAD_USER_INPUT: 400,
  GRAPHQL_VALIDATION_FAILED: 400,
  GRAPHQL_PARSE_FAILED: 400,
  INPUT_ERROR: 400,
};

function shorten(message: string): string {
  return message.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function isRateLimited(response: Response, codes: readonly string[]): boolean {
  return (
    response.status === 429 ||
    codes.includes("RATELIMITED") ||
    response.headers.get("x-ratelimit-requests-remaining") === "0" ||
    response.headers.get("x-ratelimit-complexity-remaining") === "0"
  );
}

// Linear answers most failures with HTTP 400 (or 200) and errors[]: the first error's code decides the
// status. The token never appears in a message (it is only ever in the request headers).
function errorFromGraphQL(response: Response, errors: z.infer<typeof graphQLErrorJson>[]): LinearApiError {
  const codes = errors.map((error) => error.extensions?.code ?? "").filter(Boolean);
  const first = errors[0];
  const message = shorten(
    first.extensions?.userPresentableMessage || first.message || response.statusText || "Linear request failed",
  );
  if (isRateLimited(response, codes)) {
    return new LinearApiError(429, `Linear rate limit: ${message}`, "rate_limited", "RATELIMITED");
  }
  const code = first.extensions?.code;
  // Linear reports an unknown id as INVALID_INPUT with "Entity not found: Issue", so the message is
  // checked before the code.
  const notFound = /entity not found|could not find/i.test(
    `${first.message ?? ""}\n${first.extensions?.userPresentableMessage ?? ""}`,
  );
  let status = notFound ? 404 : code ? CODE_STATUS[code] : undefined;
  if (status === undefined && response.status === 401) status = 401;
  if (status === undefined && response.status === 403) status = 403;
  if (status === undefined) status = first.extensions?.userError || response.status === 400 ? 400 : 502;
  return new LinearApiError(status, message, "http", code);
}

function errorFromStatus(response: Response, detail: string): LinearApiError {
  const message = shorten(detail || response.statusText || "Linear request failed");
  if (isRateLimited(response, [])) return new LinearApiError(429, `Linear rate limit: ${message}`, "rate_limited");
  return new LinearApiError(response.status >= 500 ? 502 : response.status, message);
}

// The GraphQL client the gateway registers for the linear connector.
export function createLinearClient(options: LinearGraphQLClientOptions): LinearClient {
  return new LinearGraphQLClient(options);
}
