// LinearGraphQLClient against a local stand-in for the Linear GraphQL API: auth, operations and
// variables, response mapping, errors[] mapping, rate limits and the timeout. Nothing here reaches
// the real Linear.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest } from "../testServer.js";
import { getIssue, updateIssue } from "./actions.js";
import { createLinearClient, LinearApiError, LinearGraphQLClient } from "./client.js";
import { FakeLinearClient } from "./fake.js";
import { linearConnector } from "./manifest.js";

interface Recorded extends Omit<RecordedRequest, "body"> {
  body: { query: string; variables: Record<string, unknown>; operationName: string };
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let endpoint: string;
let requests: Recorded[];
let handler: Handler;

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => json(res, 200, { data: null });
  const upstream = await startUpstream((req, res) => {
    const recorded = { ...req, body: JSON.parse(req.body || "{}") };
    requests.push(recorded);
    handler(recorded, res);
  });
  server = upstream.server;
  endpoint = `${upstream.origin}/graphql`;
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new LinearGraphQLClient({
    endpoint,
    getAccessToken: options.token ?? (() => "lin_oauth_test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

const VIEWER = { id: "u1", name: "Priya Raman", email: "priya@acme.com", guest: false };

const ISSUE = {
  id: "11111111-1111-4111-8111-111111111111",
  identifier: "SEC-12",
  title: "Staging API key published",
  description: null,
  url: "https://linear.app/acme/issue/SEC-12",
  priority: 1,
  createdAt: "2026-11-27T07:30:00Z",
  updatedAt: "2026-11-27T07:30:00Z",
  archivedAt: null,
  team: { id: "t-sec", key: "SEC", name: "Security", private: true },
  state: { id: "s-inv", name: "Investigating", type: "started" },
  assignee: { id: "u3", name: "Sam Lee", email: "sam@acme.com", guest: false },
  labels: {
    nodes: [{ id: "l1", name: "Leaked credential", parent: { name: "Incident" } }],
    pageInfo: { hasNextPage: false },
  },
  project: { id: "p1", name: "Q4 Hardening" },
};

const TEAM = {
  id: "t-sec",
  key: "SEC",
  name: "Security",
  private: true,
  states: {
    nodes: [
      { id: "s-res", name: "Resolved", type: "completed", position: 3 },
      { id: "s-tri", name: "Triage", type: "triage", position: 0 },
    ],
  },
  labels: { nodes: [{ id: "l1", name: "Leaked credential", parent: { name: "Incident" } }] },
};

describe("requests", () => {
  it("POSTs the operation with a bearer token, fetching the token per request", async () => {
    handler = (_req, res) => json(res, 200, { data: { viewer: VIEWER } });
    let n = 0;
    const linear = client({ token: () => `lin_token_${++n}` });

    await expect(linear.viewer()).resolves.toEqual(VIEWER);
    await linear.viewer();

    expect(requests[0]).toMatchObject({ method: "POST", url: "/graphql", body: { operationName: "Viewer" } });
    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer lin_token_1",
      "content-type": "application/json",
      "user-agent": "gatepoint-gateway",
    });
    expect(requests[1].headers.authorization).toBe("Bearer lin_token_2");
  });

  it("reads an issue by identifier and maps it", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        data: {
          issue: {
            ...ISSUE,
            comments: {
              nodes: [
                { id: "c2", body: "second", createdAt: "2026-11-28T00:00:00Z", user: null },
                {
                  id: "c1",
                  body: "first",
                  createdAt: "2026-11-27T00:00:00Z",
                  user: { name: "Sam Lee", email: "sam@acme.com" },
                },
              ],
            },
          },
        },
      });
    const issue = await client().getIssue("SEC-12");
    expect(requests[0].body.variables).toEqual({ id: "SEC-12" });
    expect(issue).toMatchObject({
      identifier: "SEC-12",
      description: "",
      team: { key: "SEC", private: true },
      labels: [{ name: "Leaked credential", parentName: "Incident" }],
      project: { id: "p1" },
    });
    expect(issue.comments.map((c) => [c.id, c.author])).toEqual([
      ["c1", "Sam Lee"],
      ["c2", ""],
    ]);
  });

  it("finds a team by key case-insensitively, or by id, and orders its states", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        data: { teams: { nodes: [TEAM] }, issueLabels: { nodes: [{ id: "lw", name: "Security", parent: null }] } },
      });
    const team = await client().getTeam("sec");
    expect(requests[0].body.variables).toEqual({ filter: { key: { eqIgnoreCase: "sec" } } });
    expect(team.states.map((state) => state.name)).toEqual(["Triage", "Resolved"]);
    expect(team.labels.map((label) => label.name)).toEqual(["Leaked credential", "Security"]);

    await client().getTeam("7ea30000-0000-4000-8000-000000000002");
    expect(requests[1].body.variables).toEqual({ filter: { id: { eq: "7ea30000-0000-4000-8000-000000000002" } } });

    handler = (_req, res) => json(res, 200, { data: { teams: { nodes: [] }, issueLabels: { nodes: [] } } });
    await expect(client().getTeam("OPS")).rejects.toMatchObject({ status: 404 });
  });

  it("builds the search filter and returns the cursor only when there is a next page", async () => {
    handler = (_req, res) =>
      json(res, 200, { data: { issues: { nodes: [ISSUE], pageInfo: { hasNextPage: true, endCursor: "cur-2" } } } });
    const found = await client().searchIssues({
      query: " key ",
      teamId: "t-sec",
      stateTypes: ["started"],
      assigneeId: "u3",
      first: 5,
      after: "cur-1",
    });
    expect(found.endCursor).toBe("cur-2");
    expect(requests[0].body.variables).toEqual({
      first: 5,
      after: "cur-1",
      filter: {
        team: { id: { eq: "t-sec" } },
        state: { type: { in: ["started"] } },
        assignee: { id: { eq: "u3" } },
        or: [{ title: { containsIgnoreCase: "key" } }, { description: { containsIgnoreCase: "key" } }],
      },
    });

    handler = (_req, res) =>
      json(res, 200, { data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: "cur-9" } } } });
    expect(await client().searchIssues({ query: "", first: 5 })).toEqual({ issues: [], endCursor: null });
    expect(requests[1].body.variables).toEqual({ filter: {}, first: 5, after: null });
  });

  it("sends mutations with their input, and refuses success: false", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        data: { issueUpdate: { success: true, issue: { id: ISSUE.id, identifier: "SEC-12", url: ISSUE.url } } },
      });
    await client().updateIssue(ISSUE.id, { stateId: "s-res", assigneeId: null });
    expect(requests[0].body).toMatchObject({
      operationName: "IssueUpdate",
      variables: { id: ISSUE.id, input: { stateId: "s-res", assigneeId: null } },
    });

    handler = (_req, res) => json(res, 200, { data: { issueArchive: { success: false } } });
    await expect(client().archiveIssue(ISSUE.id)).rejects.toMatchObject({ status: 502 });
  });
});

describe("errors", () => {
  it("maps an authentication error to 401 without the token in the message", async () => {
    handler = (_req, res) =>
      json(res, 400, {
        errors: [
          {
            message: "Authentication required, not authenticated",
            extensions: { type: "authentication error", code: "AUTHENTICATION_ERROR", userError: true },
          },
        ],
      });
    const error = await client({ token: () => "lin_secret_value" })
      .viewer()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearApiError);
    expect(error).toMatchObject({ status: 401, kind: "http", code: "AUTHENTICATION_ERROR" });
    expect((error as Error).message).not.toContain("lin_secret_value");
  });

  it("maps errors[] in a 200 response: not found, forbidden, invalid input", async () => {
    const cases: [unknown, number][] = [
      [
        {
          message: "Entity not found: Issue",
          extensions: {
            code: "INVALID_INPUT",
            userError: true,
            userPresentableMessage: "Could not find referenced Issue.",
          },
        },
        404,
      ],
      [{ message: "Forbidden", extensions: { code: "FORBIDDEN" } }, 403],
      [{ message: "Argument Validation Error", extensions: { code: "INVALID_INPUT", userError: true } }, 400],
      [{ message: "Something broke" }, 502],
    ];
    for (const [graphQLError, status] of cases) {
      handler = (_req, res) => json(res, 200, { data: null, errors: [graphQLError] });
      await expect(client().getIssue("SEC-12")).rejects.toMatchObject({ status, kind: "http" });
    }
  });

  it("prefers the user-presentable message", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        errors: [
          {
            message: "internal detail",
            extensions: { code: "FORBIDDEN", userPresentableMessage: "You cannot edit this team" },
          },
        ],
      });
    await expect(client().viewer()).rejects.toThrow("You cannot edit this team");
  });

  it("maps RATELIMITED in errors[], an HTTP 429 and exhausted rate-limit headers to 429", async () => {
    handler = (_req, res) =>
      json(res, 400, { errors: [{ message: "Rate limit exceeded", extensions: { code: "RATELIMITED" } }] });
    await expect(client().viewer()).rejects.toMatchObject({ status: 429, kind: "rate_limited", code: "RATELIMITED" });

    handler = (_req, res) => {
      res.writeHead(429, { "Retry-After": "30" });
      res.end("Too Many Requests");
    };
    await expect(client().viewer()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });

    handler = (_req, res) =>
      json(res, 400, { errors: [{ message: "Query too complex" }] }, { "X-RateLimit-Complexity-Remaining": "0" });
    await expect(client().viewer()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
  });

  it("maps a 5xx, a non-JSON body and an unexpected shape to 502", async () => {
    handler = (_req, res) => {
      res.writeHead(503);
      res.end("<html>down</html>");
    };
    await expect(client().viewer()).rejects.toMatchObject({ status: 502 });

    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>proxy</html>");
    };
    await expect(client().viewer()).rejects.toMatchObject({ status: 502, kind: "network" });

    handler = (_req, res) => json(res, 200, { data: { viewer: { id: 1 } } });
    await expect(client().viewer()).rejects.toMatchObject({
      status: 502,
      message: expect.stringContaining("unexpected shape"),
    });
  });

  it.each([
    ["AUTHENTICATION_ERROR", 200, 401, "unauthorized"],
    ["FORBIDDEN", 200, 403, "http"],
    ["FORBIDDEN", 403, 403, "http"],
    ["RATELIMITED", 200, 429, "rate_limited"],
  ])("reads errors[] code %s in an HTTP %i as %i, %s for the gateway", async (code, httpStatus, status, kind) => {
    handler = (_req, res) => json(res, httpStatus, { data: null, errors: [{ message: "nope", extensions: { code } }] });
    const error = await client()
      .viewer()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status });
    expect(linearConnector.client!.errorKind(error)).toBe(kind);
  });

  it("keeps the HTTP status of a 401 or 403 that has no JSON body or no error code", async () => {
    for (const status of [401, 403]) {
      handler = (_req, res) => {
        res.writeHead(status);
        res.end("denied");
      };
      await expect(client().viewer()).rejects.toMatchObject({ status, kind: "http" });
      handler = (_req, res) => json(res, status, { errors: [{ message: "denied" }] });
      await expect(client().viewer()).rejects.toMatchObject({ status, kind: "http" });
    }
  });

  it("refuses partial data that comes with errors, and reads the rate limit from any error or header", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        data: { viewer: VIEWER },
        errors: [{ message: "Cannot return null for non-nullable field", path: ["viewer", "email"] }],
      });
    await expect(client().viewer()).rejects.toMatchObject({ status: 502, kind: "http" });

    handler = (_req, res) =>
      json(res, 200, {
        errors: [{ message: "first", extensions: { code: "INVALID_INPUT" } }, { extensions: { code: "RATELIMITED" } }],
      });
    await expect(client().viewer()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });

    handler = (_req, res) => json(res, 400, { errors: [{ message: "x" }] }, { "X-RateLimit-Requests-Remaining": "0" });
    await expect(client().viewer()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
  });

  it.todo(
    "a mutation answered with its payload and errors[] reads as may-have-happened - today it is a plain error, so a created issue can be reported as failed and retried",
  );

  it("an empty errors[] is no error", async () => {
    handler = (_req, res) => json(res, 200, { data: { viewer: VIEWER }, errors: [] });
    await expect(client().viewer()).resolves.toEqual(VIEWER);
  });

  it("caps a long error message and never includes the token", async () => {
    handler = (_req, res) => json(res, 400, { errors: [{ message: "m".repeat(1_000) }] });
    const error = (await client({ token: () => "lin_secret_value" })
      .viewer()
      .catch((e: unknown) => e)) as LinearApiError;
    expect(error.message).toHaveLength(300);
    expect(error.message).not.toContain("lin_secret_value");
  });

  it("times out as 504", async () => {
    handler = () => {
      // Never answers.
    };
    await expect(client({ timeoutMs: 50 }).viewer()).rejects.toMatchObject({ status: 504, kind: "timeout" });
  });

  it("maps a refused connection to 502", async () => {
    const closed = new LinearGraphQLClient({ endpoint: "http://127.0.0.1:1/graphql", getAccessToken: () => "t" });
    await expect(closed.viewer()).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});

describe("unicode and shapes", () => {
  it("sends unicode and JSON-special characters in mutation variables unchanged", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        data: { issueCreate: { success: true, issue: { id: ISSUE.id, identifier: "ENG-1", url: "u" } } },
      });
    const title = 'Fix "quotes" \\ <script> — Ünïcødé 日本語 🎉';
    await client().createIssue({ teamId: "t-eng", title, description: "line 1\nline 2 $x" });
    expect(requests[0].body.variables).toEqual({
      input: { teamId: "t-eng", title, description: "line 1\nline 2 $x" },
    });
  });

  it("maps an issue to the same shape the fake answers with", async () => {
    handler = (_req, res) => json(res, 200, { data: { issue: { ...ISSUE, comments: { nodes: [] } } } });
    const real = await client().getIssue("SEC-12");
    const fake = await new FakeLinearClient().getIssue("SEC-12");
    expect(Object.keys(real).sort()).toEqual(Object.keys(fake).sort());
    expect(Object.keys(real.team).sort()).toEqual(Object.keys(fake.team).sort());
    expect(Object.keys(real.assignee!).sort()).toEqual(Object.keys(fake.assignee!).sort());
  });
});

describe("labels past the first page", () => {
  it("asks for pageInfo and marks the issue's labels truncated, so policy treats it as confidential", async () => {
    const issue = {
      ...ISSUE,
      team: { id: "t-eng", key: "ENG", name: "Engineering", private: false },
      labels: { nodes: [{ id: "l2", name: "Frontend", parent: null }], pageInfo: { hasNextPage: true } },
      comments: { nodes: [] },
    };
    handler = (req, res) =>
      req.body.operationName === "Viewer"
        ? json(res, 200, { data: { viewer: VIEWER } })
        : json(res, 200, { data: { issue } });
    const linear = client();
    expect((await linear.getIssue("ENG-7")).labelsTruncated).toBe(true);
    expect(requests[0].body.query).toMatch(
      /labels\(first: 50\) \{ nodes \{[^}]*\{ name \} \} pageInfo \{ hasNextPage \} \}/,
    );

    const { facts } = await runAction(getIssue, { client: linear, tenantVerifiedDomains: [] }, { issue: "ENG-7" });
    expect(facts).toMatchObject({ team_key: "ENG", issue_is_confidential: true });
  });

  it("refuses an issue whose labels come back without pageInfo", async () => {
    const { pageInfo: _pageInfo, ...labels } = ISSUE.labels;
    handler = (_req, res) => json(res, 200, { data: { issue: { ...ISSUE, labels, comments: { nodes: [] } } } });
    await expect(client().getIssue("SEC-12")).rejects.toMatchObject({ status: 502 });
  });
});

describe("an action over the GraphQL client", () => {
  it("update_issue looks up, derives and writes through the same client", async () => {
    handler = (req, res) => {
      switch (req.body.operationName) {
        case "Viewer":
          return json(res, 200, { data: { viewer: VIEWER } });
        case "Issue":
          return json(res, 200, { data: { issue: { ...ISSUE, comments: { nodes: [] } } } });
        case "Team":
          return json(res, 200, { data: { teams: { nodes: [TEAM] }, issueLabels: { nodes: [] } } });
        case "IssueUpdate":
          return json(res, 200, {
            data: { issueUpdate: { success: true, issue: { id: ISSUE.id, identifier: "SEC-12", url: ISSUE.url } } },
          });
        default:
          return json(res, 400, { errors: [{ message: `unexpected ${req.body.operationName}` }] });
      }
    };
    const linear = createLinearClient({ endpoint, getAccessToken: () => "t" });
    const { facts, result } = await runAction(
      updateIssue,
      { client: linear, tenantVerifiedDomains: ["acme.com"] },
      {
        issue: "SEC-12",
        state: "resolved",
      },
    );
    expect(facts).toMatchObject({ team_key: "SEC", closes_issue: true, issue_is_confidential: true });
    expect(result).toEqual({ identifier: "SEC-12", url: ISSUE.url, changed: ["state"] });
    const write = requests.find((req) => req.body.operationName === "IssueUpdate")!;
    expect(write.body.variables).toEqual({ id: ISSUE.id, input: { stateId: "s-res" } });
  });
});
