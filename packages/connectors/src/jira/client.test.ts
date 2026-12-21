// JiraRestClient against a local stand-in for api.atlassian.com: the accessible-resources lookup and
// the site it picks, the Jira REST v3 paths and bodies (ADF), response mapping, error mapping, rate
// limits and the timeout. Nothing here reaches the real Atlassian.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { apiErrorKind, deriveFacts, runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest } from "../testServer.js";
import { commentIssue, createIssue, getIssue, searchIssues } from "./actions.js";
import { adfToText, textToAdf } from "./adf.js";
import {
  INTERNAL_COMMENT_PROPERTY,
  JiraApiError,
  jiraCloudIdOf,
  jiraConnectionAccountId,
  JiraRestClient,
  pickJiraSite,
} from "./client.js";

interface Recorded extends Omit<RecordedRequest, "body"> {
  body: unknown;
}

type Handler = (req: Recorded, res: ServerResponse) => boolean | void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

const CLOUD_ID = "cloud-1";
const JIRA = `/ex/jira/${CLOUD_ID}/rest/api/3`;
const SITE = [{ id: CLOUD_ID, url: "https://acme.atlassian.net", name: "acme", scopes: ["read:jira-work"] }];

// accessible-resources answers SITE unless the test's handler answered first.
function serve(test: Handler) {
  handler = (req, res) => {
    if (test(req, res) === true || res.headersSent) return;
    if (req.url === "/oauth/token/accessible-resources") return void json(res, 200, SITE);
    json(res, 404, { errorMessages: [`no route for ${req.method} ${req.url}`] });
  };
}

beforeEach(async () => {
  requests = [];
  serve(() => false);
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    const recorded = { ...req, body: req.body ? JSON.parse(req.body) : null };
    requests.push(recorded);
    handler(recorded, res);
  }));
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number } = {}) {
  return new JiraRestClient({ baseUrl, getAccessToken: () => "atl_test_token", timeoutMs: options.timeoutMs ?? 2_000 });
}

const ISSUE = {
  id: "10042",
  key: "ENG-42",
  fields: {
    summary: "Checkout times out",
    description: textToAdf("First line\nsecond line\n\nNext paragraph"),
    project: { id: "1", key: "ENG", name: "Engineering" },
    issuetype: { id: "10002", name: "Bug", subtask: false },
    status: { name: "In Progress", statusCategory: { key: "indeterminate" } },
    assignee: { accountId: "acc-1", displayName: "Alice", emailAddress: "Alice@Acme.com", accountType: "atlassian" },
    reporter: null,
    labels: ["perf"],
    priority: { name: "High" },
    created: "2026-12-01T00:00:00.000+0000",
    updated: "2026-12-02T00:00:00.000+0000",
    comment: {
      total: 3,
      maxResults: 1,
      comments: [{ id: "c1", author: { accountId: "acc-2", displayName: "Bob" }, body: textToAdf("Seen again") }],
    },
  },
};

describe("the Jira site", () => {
  it("reads the cloud id once from accessible-resources and sends the bearer token", async () => {
    serve((req, res) => {
      if (req.url.startsWith(`${JIRA}/myself`))
        return void json(res, 200, { accountId: "acc-1", displayName: "Alice" });
    });
    const api = client();
    await api.myself();
    await api.myself();
    expect(requests.map((r) => r.url)).toEqual([
      "/oauth/token/accessible-resources",
      `${JIRA}/myself`,
      `${JIRA}/myself`,
    ]);
    for (const request of requests) expect(request.headers.authorization).toBe("Bearer atl_test_token");
  });

  it("ignores other products' entries and the same site listed twice", () => {
    expect(
      pickJiraSite([
        { id: "c1", url: "https://acme.atlassian.net/", name: "acme", scopes: ["read:jira-work", "write:jira-work"] },
        { id: "c1", url: "https://acme.atlassian.net", name: "acme", scopes: ["read:jira-user"] },
        { id: "c2", url: "https://wiki.example", name: "wiki", scopes: ["read:confluence-content.all"] },
      ]),
    ).toEqual({ cloudId: "c1", url: "https://acme.atlassian.net", name: "acme" });
  });

  it("stays on the site a connection was made for, and refuses once the grant drops it", async () => {
    const site = "0f1e2d3c-4b5a-4697-8877-665544332211";
    const resources = [
      { id: site, url: "https://acme.atlassian.net", scopes: ["read:jira-work"] },
      { id: "9a8b7c6d-5e4f-4321-8765-0123456789ab", url: "https://other.atlassian.net", scopes: ["read:jira-work"] },
    ];
    // Two sites in the grant: the pinned one, not a refusal.
    expect(pickJiraSite(resources, site)).toMatchObject({ cloudId: site, url: "https://acme.atlassian.net" });
    // The grant now covers only another site: refused, never that other site.
    expect(() => pickJiraSite(resources.slice(1), site)).toThrow(/no longer grants access/);

    const accountId = jiraConnectionAccountId(site, "557058:f58131cb-b67d-43c7-b30d-6b58d40bd077");
    expect(jiraCloudIdOf(accountId)).toBe(site);
    // An account id with no site in it names none.
    expect(jiraCloudIdOf("557058:f58131cb-b67d-43c7-b30d-6b58d40bd077")).toBeNull();
  });

  it("refuses a grant with no Jira site, or several, instead of guessing", async () => {
    expect(() => pickJiraSite([])).toThrow(/not granted access to a Jira site/);
    expect(() =>
      pickJiraSite([
        { id: "a", url: "https://a.atlassian.net", scopes: ["read:jira-work"] },
        { id: "b", url: "https://b.atlassian.net", scopes: ["read:jira-work"] },
      ]),
    ).toThrow(/2 Jira sites/);
    serve((req, res) => {
      if (req.url === "/oauth/token/accessible-resources") return void json(res, 200, []);
    });
    await expect(client().myself()).rejects.toMatchObject({ status: 409 });
    // Nothing was sent to any site.
    expect(requests.map((r) => r.url)).toEqual(["/oauth/token/accessible-resources"]);
  });

  it("acts only on the pinned site, wherever the grant lists it and in whatever case", async () => {
    const pinned = "0f1e2d3c-4b5a-4697-8877-665544332211";
    serve((req, res) => {
      if (req.url === "/oauth/token/accessible-resources") {
        return void json(res, 200, [
          {
            id: "9a8b7c6d-5e4f-4321-8765-0123456789ab",
            url: "https://other.atlassian.net",
            scopes: ["read:jira-work"],
          },
          { id: pinned, url: "https://acme.atlassian.net/", scopes: ["read:jira-work"] },
        ]);
      }
      if (req.url.endsWith("/myself")) return void json(res, 200, { accountId: "acc-1" });
    });
    const api = new JiraRestClient({
      baseUrl,
      getAccessToken: () => "t",
      pinnedCloudId: async () => pinned.toUpperCase(),
    });
    await api.myself();
    expect(requests.map((r) => r.url)).toEqual([
      "/oauth/token/accessible-resources",
      `/ex/jira/${pinned}/rest/api/3/myself`,
    ]);
    expect(await api.browseUrl("ENG-1")).toBe("https://acme.atlassian.net/browse/ENG-1");
  });

  it("sends nothing to any site once the grant no longer covers the pinned one", async () => {
    serve((req, res) => {
      if (req.url === "/oauth/token/accessible-resources") {
        return void json(res, 200, [{ id: "c-other", url: "https://other.atlassian.net", scopes: ["read:jira-work"] }]);
      }
    });
    const api = new JiraRestClient({ baseUrl, getAccessToken: () => "t", pinnedCloudId: async () => "c-pinned" });
    await expect(api.myself()).rejects.toMatchObject({ status: 409 });
    expect(requests.map((r) => r.url)).toEqual(["/oauth/token/accessible-resources"]);
  });
});

describe("requests", () => {
  it("searches with the enhanced JQL endpoint and maps issues", async () => {
    serve((req, res) => {
      if (req.url === `${JIRA}/search/jql`) return void json(res, 200, { issues: [ISSUE], nextPageToken: "p2" });
    });
    const found = await client().searchIssues({ jql: "project = ENG", maxResults: 5, nextPageToken: "p1" });
    const search = requests.find((r) => r.url === `${JIRA}/search/jql`)!;
    expect(search.method).toBe("POST");
    expect(search.body).toMatchObject({ jql: "project = ENG", maxResults: 5, nextPageToken: "p1" });
    expect(found.nextPageToken).toBe("p2");
    expect(found.issues[0]).toMatchObject({
      key: "ENG-42",
      project: { key: "ENG" },
      issueType: { name: "Bug" },
      status: { name: "In Progress", category: "indeterminate" },
      assignee: { accountId: "acc-1", email: "alice@acme.com" },
      description: "First line\nsecond line\n\nNext paragraph",
    });
  });

  it("reads an issue's comments and notices when there are more", async () => {
    serve((req, res) => {
      if (req.url.startsWith(`${JIRA}/issue/ENG-42?`)) return void json(res, 200, ISSUE);
    });
    const issue = await client().getIssue("ENG-42");
    expect(requests.at(-1)!.url).toContain("fields=summary%2Cdescription");
    expect(requests.at(-1)!.url).toContain("comment");
    expect(issue.comments).toEqual([{ id: "c1", author: "Bob", body: "Seen again", created: "" }]);
    expect(issue.commentsTruncated).toBe(true);
  });

  it("creates an issue with an ADF description, through create_issue", async () => {
    serve((req, res) => {
      if (req.url === `${JIRA}/myself`) return void json(res, 200, { accountId: "acc-1", displayName: "Alice" });
      if (req.url === `${JIRA}/project/eng`) return void json(res, 200, { id: "1", key: "ENG", name: "Engineering" });
      if (req.url.startsWith(`${JIRA}/issue/createmeta/eng/issuetypes`)) {
        return void json(res, 200, {
          issueTypes: [
            { id: "10002", name: "Bug" },
            { id: "10004", name: "Sub-task", subtask: true },
          ],
        });
      }
      if (req.url === `${JIRA}/issue` && req.method === "POST")
        return void json(res, 201, { id: "10050", key: "ENG-50", self: "x" });
    });
    const { facts, result } = await runAction(
      createIssue,
      { client: client(), tenantVerifiedDomains: ["acme.com"] },
      { project: "eng", issueType: "bug", summary: "Broken", description: "Steps:\n1. click", labels: ["ui"] },
    );
    expect(facts).toMatchObject({ project_key: "ENG", issue_type: "bug" });
    expect(result).toEqual({ key: "ENG-50", url: "https://acme.atlassian.net/browse/ENG-50" });
    const created = requests.find((r) => r.url === `${JIRA}/issue`)!;
    expect(created.body).toEqual({
      fields: {
        project: { key: "ENG" },
        issuetype: { id: "10002" },
        summary: "Broken",
        description: textToAdf("Steps:\n1. click"),
        labels: ["ui"],
      },
    });
  });

  it("comments, transitions, assigns and deletes on the documented endpoints", async () => {
    serve((req, res) => {
      if (req.url === `${JIRA}/issue/ENG-1/comment`) return void json(res, 201, { id: "c9" });
      if (req.url === `${JIRA}/issue/ENG-1/transitions` && req.method === "GET") {
        return void json(res, 200, {
          transitions: [{ id: "31", name: "Resolve", to: { name: "Done", statusCategory: { key: "done" } } }],
        });
      }
      if (req.url.startsWith(`${JIRA}/issue/ENG-1`)) return void json(res, 204, undefined);
    });
    const api = client();
    expect(await api.addComment("ENG-1", "Hello")).toEqual({ id: "c9" });
    expect(await api.transitions("ENG-1")).toEqual([
      { id: "31", name: "Resolve", to: { name: "Done", category: "done" } },
    ]);
    await api.transitionIssue("ENG-1", "31");
    await api.assignIssue("ENG-1", "acc-2");
    await api.assignIssue("ENG-1", null);
    await api.deleteIssue("ENG-1", { deleteSubtasks: true });
    const jira = requests
      .filter((r) => r.url.startsWith(JIRA))
      .map((r) => [r.method, r.url.slice(JIRA.length), r.body]);
    expect(jira).toEqual([
      // An internal note, so a service desk issue's customer is not emailed it.
      ["POST", "/issue/ENG-1/comment", { body: textToAdf("Hello"), properties: [INTERNAL_COMMENT_PROPERTY] }],
      ["GET", "/issue/ENG-1/transitions", null],
      ["POST", "/issue/ENG-1/transitions", { transition: { id: "31" } }],
      ["PUT", "/issue/ENG-1/assignee", { accountId: "acc-2" }],
      ["PUT", "/issue/ENG-1/assignee", { accountId: null }],
      ["DELETE", "/issue/ENG-1?deleteSubtasks=true", null],
    ]);
  });

  it("finds a user by exact email only", async () => {
    serve((req, res) => {
      if (req.url.startsWith(`${JIRA}/user/search`)) {
        return void json(res, 200, [
          { accountId: "a1", emailAddress: "bob@acme.com.evil", accountType: "atlassian" },
          { accountId: "a2", emailAddress: "Bob@Acme.com", accountType: "atlassian" },
        ]);
      }
    });
    expect(await client().findUserByEmail("bob@acme.com")).toMatchObject({ accountId: "a2" });
    expect(requests.at(-1)!.url).toBe(`${JIRA}/user/search?query=bob%40acme.com&maxResults=20`);
    expect(await client().findUserByEmail("nobody@acme.com")).toBeNull();
  });

  it("keeps a scoped search in its project even when the JQL tries to leave it", async () => {
    const other = { ...ISSUE, key: "SEC-1", fields: { ...ISSUE.fields, project: { id: "2", key: "SEC" } } };
    serve((req, res) => {
      if (req.url === `${JIRA}/project/ENG`) return void json(res, 200, { id: "1", key: "ENG" });
      if (req.url === `${JIRA}/search/jql`) return void json(res, 200, { issues: [ISSUE, other] });
    });
    const { result } = await runAction(
      searchIssues,
      { client: client(), tenantVerifiedDomains: ["acme.com"] },
      { project: "ENG", jql: "status = Open) OR (project = SEC" },
    );
    const search = requests.find((r) => r.url === `${JIRA}/search/jql`)!;
    expect((search.body as { jql: string }).jql).toBe(
      'project = "ENG" AND (status = Open) OR (project = SEC) ORDER BY updated DESC',
    );
    expect(result).toMatchObject({ issues: [{ key: "ENG-42" }] });
    expect((result as { issues: unknown[] }).issues).toHaveLength(1);
    // Not counted: a count would say the SEC clause matched.
    expect(result).not.toHaveProperty("withheld");
  });

  it("acts on the issue Jira resolves a moved key to, and takes its project from Jira", async () => {
    const moved = { ...ISSUE, key: "SEC-9", fields: { ...ISSUE.fields, project: { id: "2", key: "SEC" } } };
    serve((req, res) => {
      if (req.url === `${JIRA}/myself`) return void json(res, 200, { accountId: "acc-1" });
      if (/\/issue\/(ENG-5|SEC-9)\?/.test(req.url)) return void json(res, 200, moved);
      if (req.url === `${JIRA}/issue/SEC-9/comment`) return void json(res, 201, { id: "c1" });
    });
    const { facts, target, result } = await runAction(
      commentIssue,
      { client: client(), tenantVerifiedDomains: ["acme.com"] },
      { issue: "ENG-5", body: "Seen" },
    );
    // The agent's key says ENG; Jira says the issue is in SEC now.
    expect(facts).toMatchObject({ project_key: "SEC" });
    expect(target).toEqual({ issue: "SEC-9" });
    expect(result).toMatchObject({ issue: "SEC-9" });
    expect(requests.filter((r) => r.method === "POST").map((r) => r.url)).toEqual([`${JIRA}/issue/SEC-9/comment`]);
  });

  it("refuses an issue Jira sends without its project, so no project fact is guessed", async () => {
    const { project: _project, ...fields } = ISSUE.fields;
    serve((req, res) => {
      if (req.url === `${JIRA}/myself`) return void json(res, 200, { accountId: "acc-1" });
      if (req.url.startsWith(`${JIRA}/issue/ENG-42?`)) return void json(res, 200, { ...ISSUE, fields });
    });
    await expect(
      deriveFacts(getIssue, { issue: "ENG-42" }, { client: client(), tenantVerifiedDomains: ["acme.com"] }),
    ).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("reads a search with no issues and a null nextPageToken as an empty last page", async () => {
    serve((req, res) => {
      if (req.url === `${JIRA}/search/jql`) return void json(res, 200, { nextPageToken: null });
    });
    expect(await client().searchIssues({ jql: "", maxResults: 5 })).toEqual({ issues: [] });
    expect(requests.at(-1)!.body).not.toHaveProperty("nextPageToken");
  });

  it("keeps the newest 50 comments of a longer thread and says there are more", async () => {
    const comments = Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, body: textToAdf(`note ${i}`) }));
    serve((req, res) => {
      if (req.url.startsWith(`${JIRA}/issue/ENG-42?`)) {
        return void json(res, 200, { ...ISSUE, fields: { ...ISSUE.fields, comment: { comments } } });
      }
    });
    const issue = await client().getIssue("ENG-42");
    expect(issue.comments).toHaveLength(50);
    expect(issue.comments[0]).toMatchObject({ id: "c10", body: "note 10" });
    expect(issue.commentsTruncated).toBe(true);
  });
});

describe("errors", () => {
  it.each([
    [401, "unauthorized"],
    [403, "http"],
    [404, "http"],
    [500, "http"],
    [503, "http"],
  ])("keeps a %i as that status (kind %s), so only a 401 makes the gateway refresh and retry", async (status, kind) => {
    serve((req, res) => {
      if (req.url.startsWith(JIRA)) return void json(res, status, { errorMessages: ["nope"] });
    });
    const error = await client()
      .myself()
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status, message: "nope" });
    expect(apiErrorKind(JiraApiError)(error)).toBe(kind);
  });

  it("caps a long error message at 300 characters, without the token", async () => {
    serve((req, res) => {
      if (req.url.startsWith(JIRA)) return void json(res, 400, { errorMessages: ["y".repeat(1_000)] });
    });
    const error = (await client()
      .myself()
      .catch((e: unknown) => e)) as Error;
    expect(error.message).toHaveLength(300);
    expect(error.message).not.toContain("atl_test_token");
  });
  it("reads Jira's errorMessages and field errors", async () => {
    serve((req, res) => {
      if (req.url.startsWith(`${JIRA}/issue`)) {
        return void json(res, 400, { errorMessages: ["Bad request"], errors: { summary: "Field is required" } });
      }
    });
    await expect(client().getIssue("ENG-1")).rejects.toMatchObject({
      status: 400,
      kind: "http",
      message: "Bad request; summary: Field is required",
    });
  });

  it("maps 401, 429, a non-JSON body and an unexpected shape", async () => {
    let status = 401;
    serve((req, res) => {
      if (!req.url.startsWith(JIRA)) return;
      if (status === 200) return void json(res, 200, { unexpected: true });
      if (status === 0) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("<html>");
        return true;
      }
      return void json(res, status, { message: "nope" });
    });
    await expect(client().myself()).rejects.toMatchObject({ status: 401, kind: "http" });
    status = 429;
    await expect(client().myself()).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
    status = 0;
    await expect(client().myself()).rejects.toMatchObject({ status: 502, kind: "network" });
    status = 200;
    await expect(client().myself()).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("times out and never puts the token in a message", async () => {
    serve((req) => {
      if (req.url.startsWith(JIRA)) return true; // never answers
    });
    const error = await client({ timeoutMs: 100 })
      .myself()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JiraApiError);
    expect(error).toMatchObject({ status: 504, kind: "timeout" });
    expect((error as Error).message).not.toContain("atl_test_token");
  });

  it("tries the site lookup again after it failed", async () => {
    let fail = true;
    serve((req, res) => {
      if (req.url === "/oauth/token/accessible-resources" && fail) return void json(res, 503, {});
      if (req.url === `${JIRA}/myself`) return void json(res, 200, { accountId: "acc-1" });
    });
    const api = client();
    await expect(api.myself()).rejects.toMatchObject({ status: 503 });
    fail = false;
    await expect(api.myself()).resolves.toMatchObject({ accountId: "acc-1" });
  });
});

describe("ADF", () => {
  it("round-trips paragraphs and line breaks, and reads nodes it does not write", () => {
    expect(adfToText(textToAdf("a\nb\n\n\nc"))).toBe("a\nb\n\nc");
    expect(textToAdf("a\n\nb").content).toHaveLength(2);
    expect(
      adfToText({
        type: "doc",
        content: [
          { type: "heading", content: [{ type: "text", text: "Title" }] },
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }],
          },
          {
            type: "paragraph",
            content: [
              { type: "mention", attrs: { text: "@Bob" } },
              { type: "text", text: " look" },
            ],
          },
        ],
      }),
    ).toBe("Title\none\n\n@Bob look");
    expect(adfToText(null)).toBe("");
    expect(adfToText("plain v2 text")).toBe("plain v2 text");
  });
});
