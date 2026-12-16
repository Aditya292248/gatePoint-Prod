// NotionRestClient against a local stand-in for the Notion API: headers, paths, bodies, response mapping,
// error mapping and the timeout. Nothing here reaches the real Notion.
import type { Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deriveFacts, runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest, type UpstreamHandler } from "../testServer.js";
import { createNotionPage, getNotionPage, searchNotion } from "./actions.js";
import {
  blockJsonOf,
  createNotionClient,
  NOTION_API_VERSION,
  NotionApiError,
  NotionRestClient,
  normalizeNotionId,
  propertyText,
} from "./client.js";
import { FakeNotionClient } from "./fake.js";
import { notionConnector } from "./manifest.js";
import { demoNotion } from "./seed.js";

let server: Server;
let baseUrl: string;
let requests: RecordedRequest[];
let handler: UpstreamHandler;

const ENGINEERING = "e0000000-0000-4000-8000-000000000001";
const RUNBOOKS = "e0000000-0000-4000-8000-000000000002";
const TASKS = "e0000000-0000-4000-8000-000000000004";
const TOGGLE = "e0000000-0000-4000-8000-0000000b0001";
const undashed = (id: string) => id.replace(/-/g, "");

function pageJson(id: string, parent: Record<string, unknown>, title: string, extra: Record<string, unknown> = {}) {
  return {
    object: "page",
    id: undashed(id),
    created_time: "2026-11-20T09:00:00.000Z",
    last_edited_time: "2026-11-21T09:00:00.000Z",
    archived: false,
    url: `https://www.notion.so/${title}-${undashed(id)}`,
    public_url: null,
    parent,
    properties: { title: { id: "title", type: "title", title: [{ type: "text", plain_text: title }] } },
    ...extra,
  };
}

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => json(res, 404, { object: "error", status: 404, code: "object_not_found", message: "Nope" });
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    requests.push(req);
    handler(req, res);
  }));
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new NotionRestClient({
    baseUrl: `${baseUrl}/v1/`,
    getAccessToken: options.token ?? (() => "ntn_test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("sends the bearer token and Notion-Version, fetching the token per request, and maps a page", async () => {
    handler = (_req, res) =>
      json(
        res,
        200,
        pageJson(RUNBOOKS, { type: "page_id", page_id: ENGINEERING }, "Runbooks", {
          public_url: "https://acme.notion.site/Runbooks",
        }),
      );
    let n = 0;
    const notion = client({ token: () => `ntn_token_${++n}` });

    await expect(notion.getPage(undashed(RUNBOOKS))).resolves.toEqual({
      id: RUNBOOKS,
      url: `https://www.notion.so/Runbooks-${undashed(RUNBOOKS)}`,
      publicUrl: "https://acme.notion.site/Runbooks",
      archived: false,
      parent: { type: "page", id: ENGINEERING },
      title: "Runbooks",
      properties: { title: { type: "title", text: "Runbooks" } },
      createdTime: "2026-11-20T09:00:00.000Z",
      lastEditedTime: "2026-11-21T09:00:00.000Z",
    });
    await notion.getPage(RUNBOOKS);

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /v1/pages/${undashed(RUNBOOKS)}`,
      `GET /v1/pages/${RUNBOOKS}`,
    ]);
    expect(requests[0].headers).toMatchObject({
      authorization: "Bearer ntn_token_1",
      "notion-version": NOTION_API_VERSION,
      accept: "application/json",
    });
    expect(requests[0].headers["content-type"]).toBeUndefined();
    expect(requests[1].headers.authorization).toBe("Bearer ntn_token_2");
  });

  it("maps database, block and workspace parents, and the database's title property", async () => {
    handler = (req, res) => {
      if (req.url.startsWith("/v1/databases/")) {
        return json(res, 200, {
          object: "database",
          id: TASKS,
          url: "https://www.notion.so/tasks",
          public_url: null,
          archived: false,
          last_edited_time: "2026-11-21T09:00:00.000Z",
          parent: { type: "workspace", workspace: true },
          title: [{ plain_text: "Engineering " }, { plain_text: "tasks" }],
          properties: { Status: { id: "s", type: "status" }, Task: { id: "title", type: "title" } },
        });
      }
      return json(res, 200, {
        object: "block",
        id: TOGGLE,
        type: "toggle",
        has_children: true,
        parent: { type: "block_id", block_id: undashed(ENGINEERING) },
        toggle: { rich_text: [{ plain_text: "Con" }, { plain_text: "tractors" }] },
      });
    };
    const notion = client();
    await expect(notion.getDatabase(TASKS)).resolves.toMatchObject({
      id: TASKS,
      title: "Engineering tasks",
      titleProperty: "Task",
      parent: { type: "workspace" },
    });
    await expect(notion.getBlock(TOGGLE)).resolves.toEqual({
      id: TOGGLE,
      type: "toggle",
      text: "Contractors",
      hasChildren: true,
      parent: { type: "block", id: ENGINEERING },
    });
  });

  it("refuses a parent type it does not understand rather than guessing", async () => {
    handler = (_req, res) =>
      json(res, 200, pageJson(RUNBOOKS, { type: "data_source_id", data_source_id: TASKS }, "Row"));
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("POSTs a search with the filter, sort and cursor, and maps pages and databases", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        object: "list",
        results: [
          pageJson(RUNBOOKS, { type: "page_id", page_id: ENGINEERING }, "Runbooks"),
          {
            object: "database",
            id: TASKS,
            url: "https://www.notion.so/tasks",
            last_edited_time: "2026-11-22T09:00:00.000Z",
            parent: { type: "page_id", page_id: ENGINEERING },
            title: [{ plain_text: "Tasks" }],
            properties: { Name: { type: "title" } },
          },
        ],
        next_cursor: "cursor-2",
        has_more: true,
      });
    const found = await client().search({ query: "run", filter: "page", pageSize: 5, startCursor: "cursor-1" });
    expect(found).toEqual({
      results: [
        expect.objectContaining({ object: "page", id: RUNBOOKS, title: "Runbooks" }),
        expect.objectContaining({
          object: "database",
          id: TASKS,
          title: "Tasks",
          parent: { type: "page", id: ENGINEERING },
        }),
      ],
      nextCursor: "cursor-2",
    });
    expect(requests[0].method).toBe("POST");
    expect(requests[0].url).toBe("/v1/search");
    expect(requests[0].headers["content-type"]).toBe("application/json");
    expect(JSON.parse(requests[0].body)).toEqual({
      query: "run",
      filter: { property: "object", value: "page" },
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: 5,
      start_cursor: "cursor-1",
    });
  });

  it("lists block children with page_size and start_cursor", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        object: "list",
        results: [
          {
            object: "block",
            id: TOGGLE,
            type: "to_do",
            has_children: false,
            parent: { type: "page_id", page_id: ENGINEERING },
            to_do: { rich_text: [{ plain_text: "Ship it" }], checked: true },
          },
          {
            object: "block",
            id: RUNBOOKS,
            type: "child_page",
            has_children: true,
            parent: { type: "page_id", page_id: ENGINEERING },
            child_page: { title: "Runbooks" },
          },
        ],
        next_cursor: null,
      });
    const listed = await client().listBlockChildren({ blockId: ENGINEERING, pageSize: 50, startCursor: "c" });
    expect(listed.blocks.map((b) => [b.type, b.text, b.checked])).toEqual([
      ["to_do", "Ship it", true],
      ["child_page", "Runbooks", undefined],
    ]);
    expect(listed.nextCursor).toBeNull();
    expect(requests[0].url).toBe(`/v1/blocks/${ENGINEERING}/children?page_size=50&start_cursor=c`);
  });

  it("creates a page, appends blocks and archives with Notion's JSON shapes", async () => {
    handler = (req, res) => {
      if (req.url.endsWith("/children")) return json(res, 200, { object: "list", results: [], next_cursor: null });
      return json(res, 200, pageJson(RUNBOOKS, { type: "database_id", database_id: TASKS }, "New"));
    };
    const notion = client();
    await notion.createPage({
      parent: { type: "database", id: TASKS },
      titleProperty: "Task",
      title: [{ text: "New" }],
      children: [{ type: "to_do", richText: [{ text: "a" }, { text: "link", url: "https://acme.com/" }] }],
    });
    await notion.appendBlockChildren({ blockId: RUNBOOKS, children: [{ type: "divider", richText: [] }] });
    await notion.archivePage(RUNBOOKS);

    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      "POST /v1/pages",
      `PATCH /v1/blocks/${RUNBOOKS}/children`,
      `PATCH /v1/pages/${RUNBOOKS}`,
    ]);
    expect(JSON.parse(requests[0].body)).toEqual({
      parent: { database_id: TASKS },
      properties: { Task: { title: [{ type: "text", text: { content: "New", link: null } }] } },
      children: [
        {
          object: "block",
          type: "to_do",
          to_do: {
            rich_text: [
              { type: "text", text: { content: "a", link: null } },
              { type: "text", text: { content: "link", link: { url: "https://acme.com/" } } },
            ],
            checked: false,
          },
        },
      ],
    });
    expect(JSON.parse(requests[1].body)).toEqual({ children: [{ object: "block", type: "divider", divider: {} }] });
    expect(JSON.parse(requests[2].body)).toEqual({ archived: true });
  });

  it("splits text over Notion's 2,000-character limit and sets a code block's language", () => {
    const long = "x".repeat(4_500);
    const block = blockJsonOf({ type: "code", richText: [{ text: long }] });
    const items = (block.code as { rich_text: { text: { content: string } }[]; language: string }).rich_text;
    expect(items.map((item) => item.text.content.length)).toEqual([2_000, 2_000, 500]);
    expect((block.code as { language: string }).language).toBe("plain text");
  });

  it("never splits an emoji across two text objects", () => {
    const text = `${"x".repeat(1_999)}😀${"y".repeat(10)}`;
    const block = blockJsonOf({ type: "paragraph", richText: [{ text }] });
    const contents = (block.paragraph as { rich_text: { text: { content: string } }[] }).rich_text.map(
      (item) => item.text.content,
    );
    expect(contents.join("")).toBe(text);
    expect(contents.map((content) => content.length)).toEqual([1_999, 12]);
    expect(contents[1].startsWith("😀")).toBe(true);
  });

  it("sends unicode and JSON-special characters in a title unchanged", async () => {
    handler = (_req, res) => json(res, 200, pageJson(RUNBOOKS, { type: "page_id", page_id: ENGINEERING }, "x"));
    const title = 'Café "quotes" \\ <b>bold</b> 日本語 🎉';
    await client().createPage({
      parent: { type: "page", id: ENGINEERING },
      titleProperty: "title",
      title: [{ text: title }],
      children: [],
    });
    expect(JSON.parse(requests[0].body).properties.title.title[0].text.content).toBe(title);
  });

  it("get_page follows next_cursor up to maxBlocks and says when blocks remain", async () => {
    const block = (n: number) => ({
      object: "block",
      id: `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      type: "paragraph",
      has_children: false,
      parent: { type: "page_id", page_id: ENGINEERING },
      paragraph: { rich_text: [{ plain_text: `p${n}` }] },
    });
    handler = (req, res) => {
      if (req.url.startsWith(`/v1/pages/`)) {
        return json(res, 200, pageJson(ENGINEERING, { type: "workspace", workspace: true }, "Engineering"));
      }
      const start = req.url.includes("start_cursor=") ? 100 : 0;
      const size = Number(new URL(req.url, baseUrl).searchParams.get("page_size"));
      const results = Array.from({ length: size }, (_, i) => block(start + i + 1));
      return json(res, 200, { object: "list", results, next_cursor: `c${start + size}`, has_more: true });
    };
    const ctx = { client: client(), tenantVerifiedDomains: [] };
    const { result } = await runAction(getNotionPage, ctx, { pageId: ENGINEERING, maxBlocks: 150 });
    const page = result as { blocks: { text: string }[]; blocksTruncated: boolean };
    expect(page.blocks).toHaveLength(150);
    expect(page.blocks.at(-1)?.text).toBe("p150");
    expect(page.blocksTruncated).toBe(true);
    expect(requests.filter((r) => r.url.includes("/children")).map((r) => r.url)).toEqual([
      `/v1/blocks/${ENGINEERING}/children?page_size=100`,
      `/v1/blocks/${ENGINEERING}/children?page_size=50&start_cursor=c100`,
    ]);
  });

  it("search leaves out pages in the trash", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        object: "list",
        results: [
          pageJson(RUNBOOKS, { type: "page_id", page_id: ENGINEERING }, "Runbooks"),
          pageJson(TASKS, { type: "workspace", workspace: true }, "Old", { archived: undefined, in_trash: true }),
        ],
        next_cursor: null,
      });
    const { result } = await runAction(searchNotion, { client: client(), tenantVerifiedDomains: [] }, {});
    expect(result).toEqual({ results: [expect.objectContaining({ id: RUNBOOKS })] });
  });

  it("maps a page to the same shape the fake answers with", async () => {
    handler = (_req, res) => json(res, 200, pageJson(RUNBOOKS, { type: "page_id", page_id: ENGINEERING }, "Runbooks"));
    const real = await client().getPage(RUNBOOKS);
    const fake = await new FakeNotionClient(demoNotion()).getPage(RUNBOOKS);
    expect(Object.keys(real).sort()).toEqual(Object.keys(fake).sort());
    expect(fake.parent).toEqual(real.parent);
  });

  it("drives an action end to end: create_page walks the parent, reads the title property, then POSTs", async () => {
    handler = (req, res) => {
      if (req.url === `/v1/databases/${TASKS}`) {
        return json(res, 200, {
          object: "database",
          id: TASKS,
          url: "u",
          last_edited_time: "t",
          parent: { type: "page_id", page_id: ENGINEERING },
          title: [],
          properties: { Task: { type: "title" } },
        });
      }
      if (req.url === `/v1/pages/${ENGINEERING}`) {
        return json(res, 200, pageJson(ENGINEERING, { type: "workspace", workspace: true }, "Engineering"));
      }
      return json(res, 200, pageJson(RUNBOOKS, { type: "database_id", database_id: TASKS }, "Row"));
    };
    const ctx = {
      client: createNotionClient({ baseUrl: `${baseUrl}/v1`, getAccessToken: () => "t" }),
      tenantVerifiedDomains: [],
    };
    const args = { parentId: TASKS, parentType: "database", title: "Row" };
    expect(await deriveFacts(createNotionPage, createNotionPage.args.parse(args), ctx)).toMatchObject({
      ancestor_ids: [TASKS, ENGINEERING],
      parent_type: "database",
    });
    requests = [];
    const { result } = await runAction(createNotionPage, ctx, args);
    expect(result).toEqual({ id: RUNBOOKS, url: expect.any(String), title: "Row", parentId: TASKS });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /v1/databases/${TASKS}`,
      `GET /v1/pages/${ENGINEERING}`,
      `GET /v1/databases/${TASKS}`,
      "POST /v1/pages",
    ]);
    expect(JSON.parse(requests[3].body).properties).toHaveProperty("Task");
  });
});

describe("errors", () => {
  it("keeps Notion's status, code and message, never the token", async () => {
    handler = (_req, res) =>
      json(res, 403, {
        object: "error",
        status: 403,
        code: "restricted_resource",
        message: "Insufficient permissions for this endpoint.",
      });
    const error = await client({ token: () => "ntn_secret_value" })
      .archivePage(RUNBOOKS)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotionApiError);
    expect(error).toMatchObject({ status: 403, code: "restricted_resource", kind: "http" });
    expect(String((error as Error).message)).not.toContain("ntn_secret_value");
  });

  it("a page that is not shared is a 404 object_not_found, and get_page's lookup fails with it", async () => {
    const ctx = { client: client(), tenantVerifiedDomains: [] };
    await expect(deriveFacts(getNotionPage, { pageId: RUNBOOKS, maxBlocks: 10 }, ctx)).rejects.toMatchObject({
      status: 404,
      code: "object_not_found",
    });
  });

  it.each([
    [429, "rate_limited"],
    [529, "service_overload"],
  ])("maps %i %s to a 429 rate limit with Retry-After", async (status, code) => {
    handler = (_req, res) =>
      json(res, status, { object: "error", status, code, message: "Slow down" }, { "Retry-After": "7" });
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({
      status: 429,
      kind: "rate_limited",
      code,
      retryAfterSeconds: 7,
    });
  });

  it.each([
    [401, "unauthorized", 401, "unauthorized"],
    [404, "object_not_found", 404, "http"],
    [409, "conflict_error", 409, "http"],
    [503, "service_unavailable", 503, "http"],
  ])("maps %i %s to status %i, %s for the gateway", async (httpStatus, code, status, kind) => {
    handler = (_req, res) => json(res, httpStatus, { object: "error", status: httpStatus, code, message: code });
    const error = await client()
      .appendBlockChildren({ blockId: RUNBOOKS, children: [{ type: "divider", richText: [] }] })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status, code, kind: "http" });
    expect(notionConnector.client!.errorKind(error)).toBe(kind);
  });

  it("leaves retryAfterSeconds unset when Retry-After is missing or not a number of seconds", async () => {
    handler = (_req, res) => json(res, 429, { object: "error", status: 429, code: "rate_limited", message: "Slow" });
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: undefined,
    });
    handler = (_req, res) =>
      json(res, 429, { object: "error", code: "rate_limited" }, { "Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT" });
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: undefined,
    });
  });

  it("an error code Notion does not document is kept out of `code`", async () => {
    handler = (_req, res) => json(res, 400, { object: "error", code: "made_up", message: "x" });
    const error = (await client()
      .getPage(RUNBOOKS)
      .catch((e: unknown) => e)) as NotionApiError;
    expect(error).toMatchObject({ status: 400, kind: "http" });
    expect(error.code).toBeUndefined();
  });

  it("uses the status text for a body that is not JSON, and caps long messages", async () => {
    handler = (_req, res) => {
      res.writeHead(502, "Bad Gateway");
      res.end("<html>oops</html>");
    };
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({ status: 502, message: "Bad Gateway" });
    handler = (_req, res) => json(res, 400, { object: "error", code: "validation_error", message: "m".repeat(1_000) });
    const error = (await client()
      .getPage(RUNBOOKS)
      .catch((e: unknown) => e)) as NotionApiError;
    expect(error.message).toHaveLength(300);
    expect(error.code).toBe("validation_error");
  });

  it("a success body that is not the API's shape is a 502", async () => {
    handler = (_req, res) => json(res, 200, { object: "block", id: RUNBOOKS });
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("not json");
    };
    await expect(client().getPage(RUNBOOKS)).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("times out a request Notion never answers", async () => {
    handler = () => {
      // Never answers.
    };
    await expect(client({ timeoutMs: 100 }).getPage(RUNBOOKS)).rejects.toMatchObject({ status: 504, kind: "timeout" });
  });

  it("a server that cannot be reached is a 502", async () => {
    const closed = new NotionRestClient({ baseUrl: "http://127.0.0.1:1", getAccessToken: () => "t", timeoutMs: 2_000 });
    await expect(closed.getPage(RUNBOOKS)).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});

describe("ids and properties", () => {
  it.each([
    [RUNBOOKS, RUNBOOKS],
    [undashed(RUNBOOKS), RUNBOOKS],
    [` ${RUNBOOKS.toUpperCase()} `, RUNBOOKS],
    [`https://www.notion.so/acme/Runbooks-${undashed(RUNBOOKS)}?pvs=4`, RUNBOOKS],
    [`https://notion.so/${undashed(RUNBOOKS)}?v=abc`, RUNBOOKS],
    [`https://acme.notion.site/Runbooks-${undashed(RUNBOOKS)}`, RUNBOOKS],
    [`http://www.notion.so/Runbooks-${undashed(RUNBOOKS)}`, null],
    [`https://notion.so.evil.example/Runbooks-${undashed(RUNBOOKS)}`, null],
    [`https://www.notion.so/Runbooks`, null],
    [`${undashed(RUNBOOKS)}0`, null],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeNotionId(input)).toBe(expected);
  });

  it.each([
    [{ type: "number", number: 42 }, "42"],
    [{ type: "checkbox", checkbox: true }, "true"],
    [{ type: "select", select: { name: "High" } }, "High"],
    [{ type: "status", status: { name: "Done" } }, "Done"],
    [{ type: "multi_select", multi_select: [{ name: "a" }, { name: "b" }] }, "a, b"],
    [{ type: "date", date: { start: "2026-12-01", end: "2026-12-03" } }, "2026-12-01 → 2026-12-03"],
    [{ type: "people", people: [{ id: "u1", name: "Priya" }, { id: "u2" }] }, "Priya, u2"],
    [{ type: "url", url: "https://acme.com" }, "https://acme.com"],
    [{ type: "formula", formula: { type: "number", number: 3 } }, "3"],
    [{ type: "unique_id", unique_id: { prefix: "ENG", number: 12 } }, "ENG-12"],
    [{ type: "rich_text", rich_text: [{ plain_text: "a" }, { plain_text: "b" }] }, "ab"],
    [{ type: "rollup", rollup: {} }, ""],
  ])("reads the property %j as %j", (property, text) => {
    expect(propertyText(property)).toBe(text);
  });
});
