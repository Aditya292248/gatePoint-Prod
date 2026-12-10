// An in-memory Linear for tests, CI and the offline demo. FakeLinearClient implements LinearClient over
// a seeded workspace (users, teams with workflow states and labels, projects, issues with comments) and
// records every write; FakeLinearExecutor runs the Linear actions against it. It answers the way Linear
// does where the actions depend on it: an issue by id or identifier (any case), a team by key (any case)
// or id, 404 for anything unknown, 400 for a state or label from another team. It does not model team
// membership: the viewer sees every team, private ones included.
import { runAction, type ActionContext, type DerivedFacts } from "../types.js";
import {
  isLinearUuid,
  LINEAR_ISSUE_LABEL_PAGE,
  LinearApiError,
  type LinearClient,
  type LinearComment,
  type LinearIssue,
  type LinearIssueCreateInput,
  type LinearIssueUpdateInput,
  type LinearIssueWithComments,
  type LinearLabel,
  type LinearProject,
  type LinearSearchParams,
  type LinearState,
  type LinearTeam,
  type LinearUser,
} from "./client.js";
import { linearConnector } from "./manifest.js";
import { demoLinear, LINEAR_DEMO_TENANT_DOMAINS } from "./seed.js";

export interface SeedLinearUser {
  id: string;
  name: string;
  email: string;
  guest?: boolean;
}

export interface SeedLinearTeam {
  id: string;
  key: string;
  name: string;
  private?: boolean;
  // In workflow order. The first one is where new issues start.
  states: LinearState[];
  // The team's own labels; the workspace labels apply too.
  labels?: LinearLabel[];
}

export interface SeedLinearComment {
  id: string;
  // The author's email (a seeded user).
  author: string;
  body: string;
  createdAt: string;
}

export interface SeedLinearIssue {
  id: string;
  // Team key.
  team: string;
  number: number;
  title: string;
  description?: string;
  // State name within the team.
  state: string;
  priority?: number;
  // Assignee email.
  assignee?: string;
  // Label names.
  labels?: string[];
  // Project id.
  project?: string;
  createdAt: string;
  archived?: boolean;
  comments?: SeedLinearComment[];
}

export interface LinearSeed {
  // The workspace's URL key, as in https://linear.app/<workspace>/issue/ENG-1.
  workspace: string;
  // The connected user (a seeded user).
  viewerEmail: string;
  users: SeedLinearUser[];
  workspaceLabels?: LinearLabel[];
  teams: SeedLinearTeam[];
  projects?: LinearProject[];
  issues?: SeedLinearIssue[];
}

// A write the fake received, for assertions.
export type FakeLinearWrite =
  | { kind: "create_issue"; identifier: string; input: LinearIssueCreateInput }
  | { kind: "comment"; identifier: string; body: string }
  | { kind: "update_issue"; identifier: string; input: LinearIssueUpdateInput }
  | { kind: "archive_issue"; identifier: string };

interface FakeIssue {
  id: string;
  teamId: string;
  number: number;
  title: string;
  description: string;
  stateId: string;
  priority: number;
  assigneeId: string | null;
  labelIds: string[];
  projectId: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  comments: LinearComment[];
}

const FAKE_CLOCK = "2026-12-01T12:00:00Z";

function notFound(entity: string): LinearApiError {
  return new LinearApiError(404, `Entity not found: ${entity}`, "http", "INVALID_INPUT");
}

function invalid(message: string): LinearApiError {
  return new LinearApiError(400, message, "http", "INVALID_INPUT");
}

export class FakeLinearClient implements LinearClient {
  private readonly workspace: string;
  private readonly users = new Map<string, LinearUser>();
  private readonly teams = new Map<string, SeedLinearTeam>();
  private readonly workspaceLabels: LinearLabel[];
  private readonly projects = new Map<string, LinearProject>();
  private readonly issues = new Map<string, FakeIssue>();
  private readonly writeLog: FakeLinearWrite[] = [];
  private readonly viewerId: string;
  private nextId = 1;

  constructor(seed: LinearSeed = demoLinear()) {
    this.workspace = seed.workspace;
    for (const user of seed.users) this.users.set(user.id, { ...user, guest: user.guest ?? false });
    const viewer = this.userByEmail(seed.viewerEmail);
    if (!viewer) throw new Error(`Seed viewer ${seed.viewerEmail} is not a seeded user`);
    this.viewerId = viewer.id;
    this.workspaceLabels = [...(seed.workspaceLabels ?? [])];
    for (const team of seed.teams) {
      if (team.states.length === 0) throw new Error(`Seed team ${team.key} has no states`);
      this.teams.set(team.id, { ...team, states: [...team.states], labels: [...(team.labels ?? [])] });
    }
    for (const project of seed.projects ?? []) this.projects.set(project.id, { ...project });
    for (const issue of seed.issues ?? []) this.seedIssue(issue);
  }

  private seedIssue(seed: SeedLinearIssue): void {
    const team = this.teamByRef(seed.team);
    const state = team.states.find((candidate) => candidate.name === seed.state);
    if (!state) throw new Error(`Seed issue ${seed.team}-${seed.number}: no state ${seed.state}`);
    const labels = this.teamLabels(team);
    this.issues.set(seed.id, {
      id: seed.id,
      teamId: team.id,
      number: seed.number,
      title: seed.title,
      description: seed.description ?? "",
      stateId: state.id,
      priority: seed.priority ?? 0,
      assigneeId: seed.assignee ? this.requireUserByEmail(seed.assignee).id : null,
      labelIds: (seed.labels ?? []).map((name) => {
        const label = labels.find((candidate) => candidate.name === name);
        if (!label) throw new Error(`Seed issue ${seed.team}-${seed.number}: no label ${name}`);
        return label.id;
      }),
      projectId: seed.project ?? null,
      createdAt: seed.createdAt,
      updatedAt: seed.createdAt,
      archivedAt: seed.archived ? seed.createdAt : null,
      comments: (seed.comments ?? []).map((comment) => {
        const author = this.requireUserByEmail(comment.author);
        return {
          id: comment.id,
          body: comment.body,
          author: author.name,
          authorEmail: author.email,
          createdAt: comment.createdAt,
        };
      }),
    });
  }

  // ---- Inspection, for tests and the demo ----

  get writes(): readonly FakeLinearWrite[] {
    return [...this.writeLog];
  }

  // The issue as Linear would return it now, or undefined.
  issue(idOrIdentifier: string): LinearIssueWithComments | undefined {
    const found = this.findIssue(idOrIdentifier);
    return found ? this.toIssue(found) : undefined;
  }

  identifiers(): string[] {
    return [...this.issues.values()].map((issue) => this.identifier(issue));
  }

  // Moves an issue to another team, as a workspace member could at any time. Linear gives it a new
  // identifier in that team; the old one stops resolving in the fake. Labels of the old team are
  // dropped, as Linear drops them: only workspace labels and the new team's own stay.
  moveIssue(idOrIdentifier: string, teamKey: string): string {
    const issue = this.findIssue(idOrIdentifier);
    if (!issue) throw new Error(`No issue ${idOrIdentifier}`);
    const team = this.teamByRef(teamKey);
    const kept = new Set(this.teamLabels(team).map((label) => label.id));
    issue.labelIds = issue.labelIds.filter((id) => kept.has(id));
    issue.number = this.nextNumber(team.id);
    issue.teamId = team.id;
    issue.stateId = team.states[0].id;
    return this.identifier(issue);
  }

  // ---- Lookups ----

  private userByEmail(email: string): LinearUser | undefined {
    return [...this.users.values()].find((user) => user.email.toLowerCase() === email.toLowerCase());
  }

  private requireUserByEmail(email: string): LinearUser {
    const user = this.userByEmail(email);
    if (!user) throw new Error(`No seeded user ${email}`);
    return user;
  }

  private teamByRef(keyOrId: string): SeedLinearTeam {
    const team = isLinearUuid(keyOrId)
      ? this.teams.get(keyOrId.toLowerCase())
      : [...this.teams.values()].find((candidate) => candidate.key.toLowerCase() === keyOrId.toLowerCase());
    if (!team) throw notFound("Team");
    return team;
  }

  private teamLabels(team: SeedLinearTeam): LinearLabel[] {
    return [...(team.labels ?? []), ...this.workspaceLabels];
  }

  private identifier(issue: FakeIssue): string {
    return `${this.teams.get(issue.teamId)!.key}-${issue.number}`;
  }

  private findIssue(ref: string): FakeIssue | undefined {
    if (isLinearUuid(ref)) return this.issues.get(ref.toLowerCase());
    return [...this.issues.values()].find((issue) => this.identifier(issue).toLowerCase() === ref.toLowerCase());
  }

  private nextNumber(teamId: string): number {
    const numbers = [...this.issues.values()].filter((issue) => issue.teamId === teamId).map((issue) => issue.number);
    return Math.max(0, ...numbers) + 1;
  }

  private newId(prefix: string): string {
    return `${prefix}0000-0000-4000-9000-${String(this.nextId++).padStart(12, "0")}`;
  }

  private toIssue(issue: FakeIssue): LinearIssueWithComments {
    const team = this.teams.get(issue.teamId)!;
    const labels = this.teamLabels(team);
    const identifier = this.identifier(issue);
    const project = issue.projectId ? this.projects.get(issue.projectId) : undefined;
    const assignee = issue.assigneeId ? this.users.get(issue.assigneeId) : undefined;
    return {
      id: issue.id,
      identifier,
      title: issue.title,
      description: issue.description,
      url: `https://linear.app/${this.workspace}/issue/${identifier}`,
      priority: issue.priority,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      archivedAt: issue.archivedAt,
      team: { id: team.id, key: team.key, name: team.name, private: team.private ?? false },
      state: { ...team.states.find((state) => state.id === issue.stateId)! },
      assignee: assignee ? { ...assignee } : null,
      // One page, as Linear returns it: labelsTruncated when there are more.
      labels: issue.labelIds
        .slice(0, LINEAR_ISSUE_LABEL_PAGE)
        .map((id) => ({ ...labels.find((label) => label.id === id)! })),
      labelsTruncated: issue.labelIds.length > LINEAR_ISSUE_LABEL_PAGE,
      project: project ? { id: project.id, name: project.name } : null,
      comments: issue.comments.map((comment) => ({ ...comment })),
    };
  }

  private touch(issue: FakeIssue): void {
    issue.updatedAt = FAKE_CLOCK;
  }

  // ---- LinearClient ----

  async viewer() {
    return { ...this.users.get(this.viewerId)! };
  }

  async getTeam(keyOrId: string): Promise<LinearTeam> {
    const team = this.teamByRef(keyOrId);
    return {
      id: team.id,
      key: team.key,
      name: team.name,
      private: team.private ?? false,
      states: team.states.map((state) => ({ ...state })),
      labels: this.teamLabels(team).map((label) => ({ ...label })),
    };
  }

  async getIssue(idOrIdentifier: string) {
    const issue = this.findIssue(idOrIdentifier);
    if (!issue) throw notFound("Issue");
    return this.toIssue(issue);
  }

  async searchIssues(params: LinearSearchParams) {
    const query = params.query.trim().toLowerCase();
    const matches = [...this.issues.values()]
      .filter((issue) => issue.archivedAt === null)
      .map((issue) => this.toIssue(issue))
      .filter(
        (issue) =>
          (!params.teamId || issue.team.id === params.teamId) &&
          (!params.stateTypes || params.stateTypes.includes(issue.state.type)) &&
          (!params.assigneeId || issue.assignee?.id === params.assigneeId) &&
          (query === "" || `${issue.title}\n${issue.description}`.toLowerCase().includes(query)),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
    const start = params.after ? Number.parseInt(params.after, 10) : 0;
    if (!Number.isInteger(start) || start < 0) throw invalid("Invalid cursor");
    const end = start + params.first;
    return {
      issues: matches.slice(start, end).map(({ comments: _comments, ...issue }): LinearIssue => issue),
      endCursor: end < matches.length ? String(end) : null,
    };
  }

  async findUserByEmail(email: string) {
    const user = this.userByEmail(email);
    return user ? { ...user } : null;
  }

  async getProject(id: string) {
    const project = this.projects.get(id.toLowerCase());
    if (!project) throw notFound("Project");
    return { ...project, teamKeys: [...project.teamKeys] };
  }

  private checkAssignee(assigneeId: string | null | undefined): void {
    if (assigneeId && !this.users.has(assigneeId)) throw notFound("User");
  }

  private checkLabels(team: SeedLinearTeam, labelIds: readonly string[] | undefined): void {
    const labels = this.teamLabels(team);
    for (const id of labelIds ?? []) {
      if (!labels.some((label) => label.id === id)) throw invalid("Label does not belong to the issue's team");
    }
  }

  async createIssue(input: LinearIssueCreateInput) {
    const team = this.teams.get(input.teamId);
    if (!team) throw notFound("Team");
    this.checkAssignee(input.assigneeId);
    this.checkLabels(team, input.labelIds);
    if (input.projectId && !this.projects.has(input.projectId)) throw notFound("Project");
    const issue: FakeIssue = {
      id: this.newId("1550"),
      teamId: team.id,
      number: this.nextNumber(team.id),
      title: input.title,
      description: input.description,
      stateId: team.states[0].id,
      priority: input.priority ?? 0,
      assigneeId: input.assigneeId ?? null,
      labelIds: [...(input.labelIds ?? [])],
      projectId: input.projectId ?? null,
      createdAt: FAKE_CLOCK,
      updatedAt: FAKE_CLOCK,
      archivedAt: null,
      comments: [],
    };
    this.issues.set(issue.id, issue);
    const identifier = this.identifier(issue);
    this.writeLog.push({ kind: "create_issue", identifier, input: { ...input } });
    return { id: issue.id, identifier, url: `https://linear.app/${this.workspace}/issue/${identifier}` };
  }

  async createComment(input: { issueId: string; body: string }) {
    const issue = this.findIssue(input.issueId);
    if (!issue) throw notFound("Issue");
    const viewer = this.users.get(this.viewerId)!;
    const id = this.newId("c0de");
    issue.comments.push({
      id,
      body: input.body,
      author: viewer.name,
      authorEmail: viewer.email,
      createdAt: FAKE_CLOCK,
    });
    this.touch(issue);
    const identifier = this.identifier(issue);
    this.writeLog.push({ kind: "comment", identifier, body: input.body });
    return { id, url: `https://linear.app/${this.workspace}/issue/${identifier}#comment-${id}` };
  }

  async updateIssue(id: string, input: LinearIssueUpdateInput) {
    const issue = this.findIssue(id);
    if (!issue) throw notFound("Issue");
    const team = this.teams.get(issue.teamId)!;
    if (input.stateId !== undefined && !team.states.some((state) => state.id === input.stateId)) {
      throw invalid("State does not belong to the issue's team");
    }
    this.checkAssignee(input.assigneeId);
    this.checkLabels(team, input.labelIds);
    if (
      input.priority !== undefined &&
      !(Number.isInteger(input.priority) && input.priority >= 0 && input.priority <= 4)
    ) {
      throw invalid("Priority must be 0 to 4");
    }
    if (input.stateId !== undefined) issue.stateId = input.stateId;
    if (input.assigneeId !== undefined) issue.assigneeId = input.assigneeId;
    if (input.priority !== undefined) issue.priority = input.priority;
    if (input.labelIds !== undefined) issue.labelIds = [...input.labelIds];
    this.touch(issue);
    const identifier = this.identifier(issue);
    this.writeLog.push({ kind: "update_issue", identifier, input: { ...input } });
    return { id: issue.id, identifier, url: `https://linear.app/${this.workspace}/issue/${identifier}` };
  }

  async archiveIssue(id: string) {
    const issue = this.findIssue(id);
    if (!issue) throw notFound("Issue");
    issue.archivedAt = FAKE_CLOCK;
    this.writeLog.push({ kind: "archive_issue", identifier: this.identifier(issue) });
  }
}

// Runs Linear actions against a FakeLinearClient: validate arguments, look up the issue, derive facts,
// execute. There is no policy step; the gateway's pipeline adds that between derive and execute.
export class FakeLinearExecutor {
  readonly client: FakeLinearClient;
  readonly tenantVerifiedDomains: readonly string[];

  constructor(
    options: { client?: FakeLinearClient; seed?: LinearSeed; tenantVerifiedDomains?: readonly string[] } = {},
  ) {
    this.client = options.client ?? new FakeLinearClient(options.seed ?? demoLinear());
    this.tenantVerifiedDomains = options.tenantVerifiedDomains ?? [];
  }

  // An executor over the demo workspace, including the prompt-injection comment, with acme.com verified.
  static demo(): FakeLinearExecutor {
    return new FakeLinearExecutor({ tenantVerifiedDomains: LINEAR_DEMO_TENANT_DOMAINS });
  }

  context(): ActionContext<LinearClient> {
    return { client: this.client, tenantVerifiedDomains: this.tenantVerifiedDomains };
  }

  async run(actionId: string, rawArgs: unknown): Promise<{ facts: DerivedFacts; result: unknown }> {
    const action = linearConnector.actions.find((a) => a.id === actionId);
    if (!action) throw new Error(`Unknown Linear action: ${actionId}`);
    return runAction(action, this.context(), rawArgs);
  }
}
