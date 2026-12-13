// The slice of the Notion API the actions use, as the NotionClient interface, and a fetch-based
// implementation of it. The gateway builds a NotionRestClient from the user's vaulted Notion OAuth token;
// FakeNotionClient (fake.ts) stands in for it in tests and the demo.
//
// The client speaks Notion-Version 2022-06-28: pages live under a page, a database, a block or the
// workspace, and a database is one table (not the 2025-09-03 split into databases and data sources).
// Actions see Notion's objects reduced to plain text, never Notion's raw JSON.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// Notion has no OAuth scopes. A public integration declares capabilities once, in its settings, and the
// person installing it picks which pages it may reach. Actions list the capabilities they need the way
// Gmail lists scopes.
export const NOTION_CAPABILITIES = {
  readContent: "read_content",
  insertContent: "insert_content",
  updateContent: "update_content",
} as const;

// Where a page, database or block sits. Ids are dashed lowercase UUIDs.
export type NotionParent =
  | { type: "workspace" }
  | { type: "page"; id: string }
  | { type: "database"; id: string }
  | { type: "block"; id: string };

// One run of text, optionally a link.
export interface NotionRichText {
  text: string;
  url?: string;
}

// The block types the actions write.
export const NOTION_WRITABLE_BLOCK_TYPES = [
  "paragraph",
  "heading_1",
  "heading_2",
  "heading_3",
  "bulleted_list_item",
  "numbered_list_item",
  "to_do",
  "quote",
  "callout",
  "code",
  "divider",
] as const;
export type NotionWritableBlockType = (typeof NOTION_WRITABLE_BLOCK_TYPES)[number];

// Languages Notion accepts on a code block (a subset of its list).
export const NOTION_CODE_LANGUAGES = [
  "plain text",
  "bash",
  "c",
  "css",
  "go",
  "html",
  "java",
  "javascript",
  "json",
  "markdown",
  "python",
  "ruby",
  "rust",
  "shell",
  "sql",
  "typescript",
  "yaml",
] as const;
export type NotionCodeLanguage = (typeof NOTION_CODE_LANGUAGES)[number];

export interface NotionBlockInput {
  type: NotionWritableBlockType;
  // Empty for a divider.
  richText: NotionRichText[];
  // to_do only.
  checked?: boolean;
  // code only.
  language?: NotionCodeLanguage;
}

// A block as read back: its type and its text with formatting dropped. A child_page or child_database
// block's text is the child's title; a bookmark or embed's is its URL.
export interface NotionBlock {
  id: string;
  type: string;
  text: string;
  hasChildren: boolean;
  parent: NotionParent;
  // to_do only.
  checked?: boolean;
}

// A property value as plain text ("Done", "2026-12-01 → 2026-12-03", "Priya, Dan").
export interface NotionPropertyValue {
  type: string;
  text: string;
}

export interface NotionPage {
  id: string;
  url: string;
  // Set when the page is published to the web ("Share to web").
  publicUrl: string | null;
  archived: boolean;
  parent: NotionParent;
  title: string;
  properties: Record<string, NotionPropertyValue>;
  createdTime: string;
  lastEditedTime: string;
}

export interface NotionDatabase {
  id: string;
  url: string;
  publicUrl: string | null;
  archived: boolean;
  parent: NotionParent;
  title: string;
  // The name of the database's title property ("Name" by default); a new row's title goes there.
  titleProperty: string;
}

export interface NotionSearchResult {
  object: "page" | "database";
  id: string;
  title: string;
  url: string;
  parent: NotionParent;
  archived: boolean;
  lastEditedTime: string;
}

export interface NotionClient {
  // Pages and databases shared with the integration whose title matches `query` (all when empty), most
  // recently edited first.
  search(params: {
    query: string;
    filter?: "page" | "database";
    pageSize: number;
    startCursor?: string;
  }): Promise<{ results: NotionSearchResult[]; nextCursor: string | null }>;
  // 404 object_not_found for a page the integration cannot reach (or a database id).
  getPage(pageId: string): Promise<NotionPage>;
  getDatabase(databaseId: string): Promise<NotionDatabase>;
  getBlock(blockId: string): Promise<NotionBlock>;
  // A page's (or block's) direct children, in order.
  listBlockChildren(params: {
    blockId: string;
    pageSize: number;
    startCursor?: string;
  }): Promise<{ blocks: NotionBlock[]; nextCursor: string | null }>;
  // A new page under a page, or a new row in a database. `titleProperty` is "title" under a page and the
  // database's title property otherwise.
  createPage(params: {
    parent: { type: "page" | "database"; id: string };
    titleProperty: string;
    title: NotionRichText[];
    children: NotionBlockInput[];
  }): Promise<NotionPage>;
  // Appends blocks after a page's (or block's) last child. At most 100 per call.
  appendBlockChildren(params: { blockId: string; children: NotionBlockInput[] }): Promise<{ blocks: NotionBlock[] }>;
  // Moves a page, and every page under it, to the trash.
  archivePage(pageId: string): Promise<NotionPage>;
}

// Notion's error codes (the `code` of an error body), per its status-code reference.
export const NOTION_ERROR_CODES = [
  "invalid_json",
  "invalid_request_url",
  "invalid_request",
  "invalid_grant",
  "validation_error",
  "missing_version",
  "unauthorized",
  "restricted_resource",
  "object_not_found",
  "conflict_error",
  "rate_limited",
  "internal_server_error",
  "bad_gateway",
  "service_unavailable",
  "database_connection_unavailable",
  "gateway_timeout",
  "service_overload",
] as const;
export type NotionErrorCode = (typeof NOTION_ERROR_CODES)[number];

export type NotionApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Notion's HTTP status (404 object_not_found for a page that does not
// exist or is not shared with the integration, 403 restricted_resource for a missing capability, 409
// conflict_error), 429 for a rate limit (Notion sends 429 rate_limited, or 529 service_overload), 504 for
// a timeout and 502 when Notion could not be reached or answered with something that is not the API.
// `code` is Notion's error code when it sent one.
export class NotionApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: NotionApiErrorKind = "http",
    readonly code?: NotionErrorCode,
    // From Retry-After on a rate limit, in seconds.
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "NotionApiError";
  }
}

// The page or parent is gone, or the integration was never given access to it. Notion answers both
// the same way so an integration cannot probe for pages it was not shared.
export function isNotFoundOrRestricted(error: unknown): boolean {
  return (
    error instanceof NotionApiError &&
    (error.code === "object_not_found" || error.code === "restricted_resource" || error.status === 404)
  );
}

// ---- Ids -----------------------------------------------------------------------------------------

const DASHED_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPACT_UUID = /^[0-9a-f]{32}$/i;
const NOTION_HOSTS = /^(?:www\.)?notion\.so$|^(?:[a-z0-9-]+\.)?notion\.site$|^app\.notion\.com$/;

function dashed(hex: string): string {
  const h = hex.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// A Notion id in its canonical form (dashed, lowercase), from a dashed or undashed UUID or a Notion page
// URL ("https://www.notion.so/acme/Payroll-0f1e...?pvs=4"). Null for anything else. Every id the
// actions compare (in arguments, facts and upstream answers) goes through this, so one page cannot pass
// for another by spelling.
export function normalizeNotionId(input: string): string | null {
  const value = input.trim();
  if (DASHED_UUID.test(value) || COMPACT_UUID.test(value)) return dashed(value.replace(/-/g, ""));
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !NOTION_HOSTS.test(url.hostname)) return null;
  const last = url.pathname.split("/").filter(Boolean).pop() ?? "";
  const match = /(?:^|-)([0-9a-f]{32})$/i.exec(last);
  return match ? dashed(match[1]) : null;
}

function canonicalId(raw: string): string {
  const id = normalizeNotionId(raw);
  if (!id) throw new NotionApiError(502, `Notion answered with an id that is not a UUID`, "network");
  return id;
}

// ---- REST implementation ----------------------------------------------------------------------

export const NOTION_API_BASE_URL = "https://api.notion.com/v1";
export const NOTION_API_VERSION = "2022-06-28";
// Notion's limit on one text object's content.
const MAX_TEXT_CONTENT = 2_000;

export interface NotionRestClientOptions {
  // Returns the user's Notion access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://api.notion.com/v1. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const parentJson = z
  .object({
    type: z.string(),
    page_id: z.string().optional(),
    database_id: z.string().optional(),
    block_id: z.string().optional(),
    workspace: z.boolean().optional(),
  })
  .passthrough();

const richTextJson = z.array(z.object({ plain_text: z.string().optional() }).passthrough());

const pageJson = z
  .object({
    object: z.literal("page"),
    id: z.string(),
    url: z.string(),
    public_url: z.string().nullable().optional(),
    archived: z.boolean().optional(),
    in_trash: z.boolean().optional(),
    parent: parentJson,
    properties: z.record(z.record(z.unknown())),
    created_time: z.string(),
    last_edited_time: z.string(),
  })
  .passthrough();

const databaseJson = z
  .object({
    object: z.literal("database"),
    id: z.string(),
    url: z.string(),
    public_url: z.string().nullable().optional(),
    archived: z.boolean().optional(),
    in_trash: z.boolean().optional(),
    parent: parentJson,
    title: richTextJson,
    properties: z.record(z.object({ type: z.string() }).passthrough()),
    last_edited_time: z.string(),
  })
  .passthrough();

const blockJson = z
  .object({
    object: z.literal("block"),
    id: z.string(),
    type: z.string(),
    has_children: z.boolean(),
    parent: parentJson,
  })
  .passthrough();

const listJson = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ results: z.array(item), next_cursor: z.string().nullable().optional() }).passthrough();

// Unknown parent types (a data source, under a newer Notion-Version) are refused rather than guessed:
// the ancestor walk policy depends on would otherwise stop early.
function toParent(json: z.infer<typeof parentJson>): NotionParent {
  switch (json.type) {
    case "workspace":
      return { type: "workspace" };
    case "page_id":
      if (json.page_id) return { type: "page", id: canonicalId(json.page_id) };
      break;
    case "database_id":
      if (json.database_id) return { type: "database", id: canonicalId(json.database_id) };
      break;
    case "block_id":
      if (json.block_id) return { type: "block", id: canonicalId(json.block_id) };
      break;
  }
  throw new NotionApiError(502, `Notion answered with a parent of type ${json.type}`, "network");
}

function plainText(rich: unknown): string {
  const parsed = richTextJson.safeParse(rich);
  return parsed.success ? parsed.data.map((item) => item.plain_text ?? "").join("") : "";
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function obj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function names(value: unknown): string {
  return Array.isArray(value)
    ? value
        .map((item) => str(obj(item).name) || str(obj(item).id))
        .filter(Boolean)
        .join(", ")
    : "";
}

function dateText(value: unknown): string {
  const date = obj(value);
  const start = str(date.start);
  const end = str(date.end);
  return end ? `${start} → ${end}` : start;
}

// A property value of any type as plain text. Unknown types read as "".
export function propertyText(property: Record<string, unknown>): string {
  const type = str(property.type);
  const value = property[type];
  switch (type) {
    case "title":
    case "rich_text":
      return plainText(value);
    case "number":
      return typeof value === "number" ? String(value) : "";
    case "checkbox":
      return value === true ? "true" : "false";
    case "select":
    case "status":
      return str(obj(value).name);
    case "multi_select":
    case "people":
    case "relation":
      return names(value);
    case "date":
      return dateText(value);
    case "url":
    case "email":
    case "phone_number":
    case "created_time":
    case "last_edited_time":
      return str(value);
    case "created_by":
    case "last_edited_by":
      return str(obj(value).name) || str(obj(value).id);
    case "files":
      return names(value);
    case "unique_id": {
      const id = obj(value);
      return typeof id.number === "number" ? `${id.prefix ? `${str(id.prefix)}-` : ""}${id.number}` : "";
    }
    case "formula": {
      const formula = obj(value);
      const kind = str(formula.type);
      const result = formula[kind];
      if (kind === "date") return dateText(result);
      return result === null || result === undefined ? "" : String(result);
    }
    default:
      return "";
  }
}

function pageTitle(properties: Record<string, Record<string, unknown>>): string {
  const title = Object.values(properties).find((property) => property.type === "title");
  return title ? plainText(title.title) : "";
}

function toPage(json: z.infer<typeof pageJson>): NotionPage {
  return {
    id: canonicalId(json.id),
    url: json.url,
    publicUrl: json.public_url ?? null,
    archived: json.archived ?? json.in_trash ?? false,
    parent: toParent(json.parent),
    title: pageTitle(json.properties),
    properties: Object.fromEntries(
      Object.entries(json.properties).map(([name, property]) => [
        name,
        { type: str(property.type), text: propertyText(property) },
      ]),
    ),
    createdTime: json.created_time,
    lastEditedTime: json.last_edited_time,
  };
}

function toDatabase(json: z.infer<typeof databaseJson>): NotionDatabase {
  const titleProperty = Object.entries(json.properties).find(([, property]) => property.type === "title")?.[0];
  return {
    id: canonicalId(json.id),
    url: json.url,
    publicUrl: json.public_url ?? null,
    archived: json.archived ?? json.in_trash ?? false,
    parent: toParent(json.parent),
    title: plainText(json.title),
    titleProperty: titleProperty ?? "Name",
  };
}

function toBlock(json: z.infer<typeof blockJson>): NotionBlock {
  const content = obj((json as Record<string, unknown>)[json.type]);
  let text = plainText(content.rich_text);
  if (json.type === "child_page" || json.type === "child_database") text = str(content.title);
  if (json.type === "bookmark" || json.type === "embed" || json.type === "link_preview") text = str(content.url);
  return {
    id: canonicalId(json.id),
    type: json.type,
    text,
    hasChildren: json.has_children,
    parent: toParent(json.parent),
    ...(json.type === "to_do" ? { checked: content.checked === true } : {}),
  };
}

// Notion caps one text object at 2,000 characters, so longer runs are split (same link on each piece).
export function richTextJsonOf(runs: readonly NotionRichText[]): unknown[] {
  const items: unknown[] = [];
  for (const run of runs) {
    for (let i = 0; i < run.text.length; i += MAX_TEXT_CONTENT) {
      items.push({
        type: "text",
        text: { content: run.text.slice(i, i + MAX_TEXT_CONTENT), link: run.url ? { url: run.url } : null },
      });
    }
  }
  return items;
}

export function blockJsonOf(block: NotionBlockInput): Record<string, unknown> {
  if (block.type === "divider") return { object: "block", type: "divider", divider: {} };
  const content: Record<string, unknown> = { rich_text: richTextJsonOf(block.richText) };
  if (block.type === "to_do") content.checked = block.checked ?? false;
  if (block.type === "code") content.language = block.language ?? "plain text";
  return { object: "block", type: block.type, [block.type]: content };
}

function idPath(id: string): string {
  return encodeURIComponent(id);
}

export class NotionRestClient implements NotionClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: NotionRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? NOTION_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call: JSON in, parsed JSON out. Every failure becomes a NotionApiError.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_API_VERSION,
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
        throw new NotionApiError(504, `Notion did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new NotionApiError(502, `Could not reach Notion: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, text);

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new NotionApiError(502, `Notion answered ${method} ${path} with a body that is not JSON`, "network");
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new NotionApiError(502, `Notion answered ${method} ${path} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async search(params: { query: string; filter?: "page" | "database"; pageSize: number; startCursor?: string }) {
    const json = await this.request("POST", "/search", listJson(z.unknown()), {
      ...(params.query ? { query: params.query } : {}),
      ...(params.filter ? { filter: { property: "object", value: params.filter } } : {}),
      sort: { direction: "descending", timestamp: "last_edited_time" },
      page_size: params.pageSize,
      ...(params.startCursor ? { start_cursor: params.startCursor } : {}),
    });
    const results: NotionSearchResult[] = [];
    for (const item of json.results) {
      const page = pageJson.safeParse(item);
      if (page.success) {
        const mapped = toPage(page.data);
        results.push({
          object: "page",
          id: mapped.id,
          title: mapped.title,
          url: mapped.url,
          parent: mapped.parent,
          archived: mapped.archived,
          lastEditedTime: mapped.lastEditedTime,
        });
        continue;
      }
      const database = databaseJson.safeParse(item);
      if (database.success) {
        const mapped = toDatabase(database.data);
        results.push({
          object: "database",
          id: mapped.id,
          title: mapped.title,
          url: mapped.url,
          parent: mapped.parent,
          archived: mapped.archived,
          lastEditedTime: database.data.last_edited_time,
        });
        continue;
      }
      throw new NotionApiError(502, "Notion answered POST /search in an unexpected shape", "network");
    }
    return { results, nextCursor: json.next_cursor ?? null };
  }

  async getPage(pageId: string) {
    return toPage(await this.request("GET", `/pages/${idPath(pageId)}`, pageJson));
  }

  async getDatabase(databaseId: string) {
    return toDatabase(await this.request("GET", `/databases/${idPath(databaseId)}`, databaseJson));
  }

  async getBlock(blockId: string) {
    return toBlock(await this.request("GET", `/blocks/${idPath(blockId)}`, blockJson));
  }

  async listBlockChildren(params: { blockId: string; pageSize: number; startCursor?: string }) {
    const query = new URLSearchParams({ page_size: String(params.pageSize) });
    if (params.startCursor) query.set("start_cursor", params.startCursor);
    const json = await this.request("GET", `/blocks/${idPath(params.blockId)}/children?${query}`, listJson(blockJson));
    return { blocks: json.results.map(toBlock), nextCursor: json.next_cursor ?? null };
  }

  async createPage(params: {
    parent: { type: "page" | "database"; id: string };
    titleProperty: string;
    title: NotionRichText[];
    children: NotionBlockInput[];
  }) {
    const parent = params.parent.type === "page" ? { page_id: params.parent.id } : { database_id: params.parent.id };
    return toPage(
      await this.request("POST", "/pages", pageJson, {
        parent,
        properties: { [params.titleProperty]: { title: richTextJsonOf(params.title) } },
        children: params.children.map(blockJsonOf),
      }),
    );
  }

  async appendBlockChildren(params: { blockId: string; children: NotionBlockInput[] }) {
    const json = await this.request("PATCH", `/blocks/${idPath(params.blockId)}/children`, listJson(blockJson), {
      children: params.children.map(blockJsonOf),
    });
    return { blocks: json.results.map(toBlock) };
  }

  async archivePage(pageId: string) {
    return toPage(await this.request("PATCH", `/pages/${idPath(pageId)}`, pageJson, { archived: true }));
  }
}

// Notion's error body is { object: "error", status, code, message }. The message is kept short and the
// token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): NotionApiError {
  let message = "";
  let code: NotionErrorCode | undefined;
  try {
    const json = JSON.parse(text) as { message?: unknown; code?: unknown };
    if (typeof json.message === "string") message = json.message;
    if (typeof json.code === "string" && (NOTION_ERROR_CODES as readonly string[]).includes(json.code)) {
      code = json.code as NotionErrorCode;
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Notion request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  if (response.status === 429 || response.status === 529 || code === "rate_limited" || code === "service_overload") {
    const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
    return new NotionApiError(
      429,
      `Notion rate limit: ${message}`,
      "rate_limited",
      code ?? "rate_limited",
      Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
    );
  }
  return new NotionApiError(response.status, message, "http", code);
}

// The REST client the gateway registers for the notion connector.
export function createNotionClient(options: NotionRestClientOptions): NotionClient {
  return new NotionRestClient(options);
}
