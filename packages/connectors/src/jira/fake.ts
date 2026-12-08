// An in-memory JiraClient that behaves like Jira Cloud for the calls the actions make: keys match in any
// case, unknown issues and projects are 404s, transitions only reach statuses of the workflow, an issue
// with sub-tasks is not deleted without deleteSubtasks, and writes are recorded for tests. Its JQL is a
// small subset (clauses joined by AND, see matchesJql); anything else is a 400, as Jira answers bad JQL.
import {
  JiraApiError,
  type JiraClient,
  type JiraCreateIssueInput,
  type JiraIssue,
  type JiraIssueType,
  type JiraProject,
  type JiraTransition,
  type JiraUser,
} from "./client.js";
import { demoJira, type JiraSeed, type SeedJiraIssue, type SeedJiraUser } from "./seed.js";

export type FakeJiraWrite =
  | { kind: "create"; key: string; input: JiraCreateIssueInput }
  | { kind: "comment"; key: string; body: string }
  | { kind: "transition"; key: string; status: string }
  | { kind: "assign"; key: string; accountId: string | null }
  | { kind: "delete"; key: string; deleteSubtasks: boolean };

const NOW = "2026-12-07T12:00:00.000+0000";

export class FakeJiraClient implements JiraClient {
  private readonly seed: JiraSeed;
  readonly writes: FakeJiraWrite[] = [];
  private nextId = 90_000;

  constructor(seed: JiraSeed = demoJira()) {
    this.seed = structuredClone(seed);
  }

  // Test helpers.
  issue(key: string): SeedJiraIssue | undefined {
    return this.seed.issues.find((issue) => issue.key.toUpperCase() === key.toUpperCase());
  }

  private user(accountId: string | null): JiraUser | null {
    const user = this.seed.users.find((candidate) => candidate.accountId === accountId);
    return user ? toUser(user) : null;
  }

  private findProject(key: string) {
    const project = this.seed.projects.find((candidate) => candidate.key.toUpperCase() === key.toUpperCase());
    if (!project) throw new JiraApiError(404, "No project could be found with that key");
    return project;
  }

  private requireIssue(key: string): SeedJiraIssue {
    const issue = this.issue(key);
    if (!issue) throw new JiraApiError(404, "Issue does not exist or you do not have permission to see it.");
    return issue;
  }

  private toIssue(issue: SeedJiraIssue, withComments: boolean): JiraIssue {
    const project = this.findProject(issue.projectKey);
    const type = project.issueTypes.find((candidate) => candidate.name === issue.issueType);
    const status = this.seed.statuses.find((candidate) => candidate.name === issue.status);
    return {
      id: issue.id,
      key: issue.key,
      summary: issue.summary,
      description: issue.description,
      project: { id: project.id, key: project.key, name: project.name },
      issueType: { id: type?.id ?? "0", name: issue.issueType, subtask: type?.subtask ?? false },
      status: { name: issue.status, category: status?.category ?? "new" },
      assignee: this.user(issue.assigneeId),
      reporter: this.user(issue.reporterId),
      labels: [...issue.labels],
      priority: issue.priority,
      created: issue.created,
      updated: issue.updated,
      comments: withComments
        ? issue.comments.map((comment) => ({
            id: comment.id,
            author: this.user(comment.authorId)?.displayName ?? "",
            body: comment.body,
            created: comment.created,
          }))
        : [],
      commentsTruncated: false,
    };
  }

  async myself(): Promise<JiraUser> {
    return this.user(this.seed.viewerId)!;
  }

  async searchIssues(params: { jql: string; maxResults: number; nextPageToken?: string }) {
    const { filter, order } = splitOrder(params.jql);
    const clauses = parseJql(filter);
    const matches = this.seed.issues.filter((issue) => clauses.every((clause) => this.matches(issue, clause)));
    const sorted = [...matches].sort(order === "key" ? byKey : (a, b) => b.updated.localeCompare(a.updated));
    const start = params.nextPageToken ? Number(params.nextPageToken) : 0;
    if (!Number.isInteger(start) || start < 0) throw new JiraApiError(400, "Invalid nextPageToken");
    const page = sorted.slice(start, start + params.maxResults);
    const next = start + params.maxResults;
    return {
      issues: page.map((issue) => this.toIssue(issue, false)),
      ...(next < sorted.length ? { nextPageToken: String(next) } : {}),
    };
  }

  private matches(issue: SeedJiraIssue, clause: JqlClause): boolean {
    const actual = (() => {
      switch (clause.field) {
        case "project":
          return [issue.projectKey];
        case "status":
          return [issue.status];
        case "issuetype":
        case "type":
          return [issue.issueType];
        case "labels":
          return issue.labels;
        case "assignee":
          return [issue.assigneeId ?? "EMPTY"];
        case "text":
        case "summary":
          return [issue.summary, issue.description];
      }
    })();
    const wanted = clause.field === "assignee" && clause.value === "currentUser()" ? this.seed.viewerId : clause.value;
    if (clause.operator === "~") {
      return actual.some((value) => value.toLowerCase().includes(wanted.toLowerCase()));
    }
    const equal = actual.some((value) => value.toLowerCase() === wanted.toLowerCase());
    return clause.operator === "=" ? equal : !equal;
  }

  async getIssue(key: string) {
    return this.toIssue(this.requireIssue(key), true);
  }

  async getProject(key: string): Promise<JiraProject> {
    const project = this.findProject(key);
    return { id: project.id, key: project.key, name: project.name };
  }

  async issueTypes(projectKey: string): Promise<JiraIssueType[]> {
    return this.findProject(projectKey).issueTypes.map((type) => ({ ...type, subtask: type.subtask ?? false }));
  }

  async createIssue(input: JiraCreateIssueInput) {
    const project = this.findProject(input.projectKey);
    const type = project.issueTypes.find((candidate) => candidate.id === input.issueTypeId);
    if (!type) throw new JiraApiError(400, "issuetype: Specify a valid issue type");
    if (input.assigneeAccountId && !this.user(input.assigneeAccountId)) {
      throw new JiraApiError(400, "assignee: User does not exist");
    }
    const number = Math.max(0, ...this.seed.issues.filter((i) => i.projectKey === project.key).map(issueNumber)) + 1;
    const key = `${project.key}-${number}`;
    this.seed.issues.push({
      id: String(this.nextId++),
      key,
      projectKey: project.key,
      issueType: type.name,
      summary: input.summary,
      description: input.description,
      status: this.seed.statuses[0].name,
      assigneeId: input.assigneeAccountId ?? null,
      reporterId: this.seed.viewerId,
      labels: [...input.labels],
      priority: "Medium",
      created: NOW,
      updated: NOW,
      comments: [],
    });
    this.writes.push({ kind: "create", key, input });
    return { id: this.issue(key)!.id, key };
  }

  async addComment(issueKey: string, body: string) {
    const issue = this.requireIssue(issueKey);
    const id = String(this.nextId++);
    issue.comments.push({ id, authorId: this.seed.viewerId, body, created: NOW });
    issue.updated = NOW;
    this.writes.push({ kind: "comment", key: issue.key, body });
    return { id };
  }

  // Every status but the current one, each through its own transition.
  async transitions(issueKey: string): Promise<JiraTransition[]> {
    const issue = this.requireIssue(issueKey);
    return this.seed.statuses
      .filter((status) => status.name !== issue.status)
      .map((status) => ({
        id: String(11 + this.seed.statuses.indexOf(status) * 10),
        name: status.transition,
        to: { name: status.name, category: status.category },
      }));
  }

  async transitionIssue(issueKey: string, transitionId: string) {
    const issue = this.requireIssue(issueKey);
    const transition = (await this.transitions(issueKey)).find((candidate) => candidate.id === transitionId);
    if (!transition) throw new JiraApiError(400, "Transition id is not valid for this issue");
    issue.status = transition.to.name;
    issue.updated = NOW;
    this.writes.push({ kind: "transition", key: issue.key, status: transition.to.name });
  }

  async findUserByEmail(email: string) {
    const user = this.seed.users.find((candidate) => candidate.email !== "" && candidate.email === email.toLowerCase());
    return user ? toUser(user) : null;
  }

  async assignIssue(issueKey: string, accountId: string | null) {
    const issue = this.requireIssue(issueKey);
    if (accountId !== null && !this.user(accountId)) throw new JiraApiError(400, "User does not exist");
    issue.assigneeId = accountId;
    issue.updated = NOW;
    this.writes.push({ kind: "assign", key: issue.key, accountId });
  }

  async deleteIssue(issueKey: string, options: { deleteSubtasks: boolean }) {
    const issue = this.requireIssue(issueKey);
    const subtasks = issue.subtasks ?? [];
    if (subtasks.length > 0 && !options.deleteSubtasks) {
      throw new JiraApiError(400, "The issue has subtasks; set deleteSubtasks to delete them too");
    }
    const gone = new Set([issue.key, ...subtasks].map((key) => key.toUpperCase()));
    this.seed.issues = this.seed.issues.filter((candidate) => !gone.has(candidate.key.toUpperCase()));
    this.writes.push({ kind: "delete", key: issue.key, deleteSubtasks: options.deleteSubtasks });
  }

  async browseUrl(issueKey: string) {
    return `${this.seed.site.url}/browse/${encodeURIComponent(issueKey)}`;
  }
}

function toUser(user: SeedJiraUser): JiraUser {
  return {
    accountId: user.accountId,
    displayName: user.displayName,
    email: user.email,
    accountType: user.accountType ?? "atlassian",
  };
}

const issueNumber = (issue: SeedJiraIssue) => Number(issue.key.slice(issue.key.lastIndexOf("-") + 1));
const byKey = (a: SeedJiraIssue, b: SeedJiraIssue) =>
  a.projectKey.localeCompare(b.projectKey) || issueNumber(a) - issueNumber(b);

// ---- The fake's JQL ----------------------------------------------------------------------------

const JQL_FIELDS = ["project", "status", "issuetype", "type", "labels", "assignee", "text", "summary"] as const;

interface JqlClause {
  field: (typeof JQL_FIELDS)[number];
  operator: "=" | "!=" | "~";
  value: string;
}

function splitOrder(jql: string): { filter: string; order: string } {
  const match = /\s*\border\s+by\s+(\w+).*$/i.exec(jql);
  return match ? { filter: jql.slice(0, match.index), order: match[1].toLowerCase() } : { filter: jql, order: "" };
}

// A group's parentheses off a clause: "(status != Done)" -> "status != Done", while "currentUser()"
// keeps its own.
function unwrap(part: string): string {
  let inner = part.trim().replace(/^\(+/, "");
  const count = (char: string) => inner.split(char).length - 1;
  while (inner.endsWith(")") && count(")") > count("(")) inner = inner.slice(0, -1).trimEnd();
  return inner.trim();
}

const CLAUSE = /^(\w+)\s*(!=|=|~)\s*(?:"([^"]*)"|([\w().-]+))$/;

// `field op value` clauses joined by AND, with parentheses around groups ignored. OR, IN and other
// operators are refused, so a test never passes on JQL the fake silently misread.
function parseJql(filter: string): JqlClause[] {
  const trimmed = filter.trim();
  if (!trimmed) return [];
  if (/\bor\b/i.test(trimmed.replace(/"[^"]*"/g, '""'))) throw new JiraApiError(400, "The fake's JQL has no OR");
  return trimmed
    .split(/\s+and\s+/i)
    .map(unwrap)
    .map((part) => {
      const match = CLAUSE.exec(part);
      const field = match?.[1].toLowerCase();
      if (!match || !field || !(JQL_FIELDS as readonly string[]).includes(field)) {
        throw new JiraApiError(400, `Error in the JQL query: ${part}`);
      }
      return {
        field: field as JqlClause["field"],
        operator: match[2] as JqlClause["operator"],
        value: match[3] ?? match[4],
      };
    });
}
