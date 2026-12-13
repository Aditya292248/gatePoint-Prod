// The slice of the Dropbox API v2 the actions use, as the DropboxClient interface, and a fetch-based
// implementation of it. The gateway builds a DropboxRestClient from the user's vaulted Dropbox token;
// FakeDropboxClient (fake.ts) stands in for it in tests, CI and CONNECTOR_MODE=fake.
//
// Dropbox has two hosts: RPC endpoints on api.dropboxapi.com take and return JSON; content endpoints
// (download, upload) on content.dropboxapi.com take their arguments as JSON in the Dropbox-API-Arg header
// and return the result in the Dropbox-API-Result header.
import { z } from "zod";
import { DEFAULT_TIMEOUT_MS, MAX_ERROR_MESSAGE_LENGTH } from "../http.js";

// Dropbox OAuth scopes (an app with "scoped access"). Dropbox grants account_info.read to every app; the
// gateway asks for it to learn which account connected.
export const DROPBOX_SCOPES = {
  // Names, paths, sizes and dates of files and folders: search, list, get_metadata.
  metadataRead: "files.metadata.read",
  // File contents: download.
  contentRead: "files.content.read",
  // Upload, move and delete.
  contentWrite: "files.content.write",
  // Read existing shared links: list_shared_links.
  sharingRead: "sharing.read",
  // Create shared links.
  sharingWrite: "sharing.write",
  accountInfoRead: "account_info.read",
} as const;

export type DropboxEntryTag = "file" | "folder";

// One file or folder. Paths are as Dropbox reports them: pathLower is the canonical, lowercase form.
export interface DropboxEntry {
  tag: DropboxEntryTag;
  id: string;
  name: string;
  pathLower: string;
  pathDisplay: string;
  // Files only.
  size?: number;
  serverModified?: string;
  rev?: string;
}

// Who can open a shared link. "public": anyone with the link; "team": members of the user's Dropbox team;
// "no_one": only people who already have access to the file.
export const DROPBOX_LINK_AUDIENCES = ["public", "team", "no_one"] as const;
export type DropboxLinkAudience = (typeof DROPBOX_LINK_AUDIENCES)[number];

export interface DropboxSharedLink {
  url: string;
  pathLower: string;
  // Dropbox's resolved_visibility: "public", "team_only", "password", "team_and_password",
  // "shared_folder_only", "no_one", "only_you" or "other". Only "public" opens for anyone.
  visibility: string;
}

export type DropboxWriteMode = "add" | "overwrite";

export interface DropboxClient {
  // files/search_v2, file and folder names under `path` ("" for the whole Dropbox).
  search(params: { query: string; path: string; maxResults: number }): Promise<{
    entries: DropboxEntry[];
    hasMore: boolean;
  }>;
  // files/list_folder. `path` is "" for the root.
  listFolder(params: { path: string; recursive: boolean; limit: number }): Promise<{
    entries: DropboxEntry[];
    hasMore: boolean;
  }>;
  // files/get_metadata. Throws DropboxApiError 409 "path/not_found" for a path that does not exist.
  getMetadata(path: string): Promise<DropboxEntry>;
  // files/download. Refuses (DropboxApiError 413) a body over maxBytes rather than reading it all.
  download(path: string, maxBytes: number): Promise<Uint8Array>;
  // files/upload, up to 150 MB. "add" fails with 409 "path/conflict" when the path is taken.
  upload(params: { path: string; content: Uint8Array; mode: DropboxWriteMode }): Promise<DropboxEntry>;
  // files/move_v2. Moving a folder moves everything in it.
  move(params: { fromPath: string; toPath: string }): Promise<DropboxEntry>;
  // files/delete_v2. Deleting a folder deletes everything in it.
  delete(path: string): Promise<DropboxEntry>;
  // sharing/create_shared_link_with_settings. 409 "shared_link_already_exists" when the path has one.
  createSharedLink(params: { path: string; audience: DropboxLinkAudience }): Promise<DropboxSharedLink>;
  // sharing/list_shared_links with direct_only: the links on exactly this path.
  listSharedLinks(path: string): Promise<DropboxSharedLink[]>;
}

export type DropboxApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Dropbox's HTTP status (401 for a token it refused, 409 for an
// endpoint error such as a path that does not exist, 429 for a rate limit), 504 for a timeout and 502
// when Dropbox could not be reached or answered with something that is not the API. `summary` is
// Dropbox's error_summary ("path/not_found/..."), for telling endpoint errors apart.
export class DropboxApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: DropboxApiErrorKind = "http",
    readonly summary: string = "",
  ) {
    super(message);
    this.name = "DropboxApiError";
  }

  // Whether Dropbox's error_summary starts with `prefix` ("path/not_found").
  is(prefix: string): boolean {
    return this.summary === prefix || this.summary.startsWith(`${prefix}/`) || this.summary.startsWith(`${prefix}.`);
  }
}

// ---- REST implementation ----------------------------------------------------------------------

export const DROPBOX_API_BASE_URL = "https://api.dropboxapi.com";
export const DROPBOX_CONTENT_BASE_URL = "https://content.dropboxapi.com";

export interface DropboxRestClientOptions {
  // Returns the user's Dropbox access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Default https://api.dropboxapi.com and https://content.dropboxapi.com. A local test server in tests.
  apiBaseUrl?: string;
  contentBaseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const entryJson = z.object({
  ".tag": z.enum(["file", "folder", "deleted"]),
  id: z.string().optional(),
  name: z.string(),
  path_lower: z.string().optional(),
  path_display: z.string().optional(),
  size: z.number().optional(),
  server_modified: z.string().optional(),
  rev: z.string().optional(),
});

const sharedLinkJson = z.object({
  url: z.string(),
  path_lower: z.string().optional(),
  link_permissions: z.object({ resolved_visibility: z.object({ ".tag": z.string() }).optional() }).optional(),
});

function toEntry(json: z.infer<typeof entryJson>): DropboxEntry {
  if (json[".tag"] === "deleted" || json.id === undefined || json.path_lower === undefined) {
    throw new DropboxApiError(502, `Dropbox answered with an entry that is not a file or folder`, "network");
  }
  return {
    tag: json[".tag"],
    id: json.id,
    name: json.name,
    pathLower: json.path_lower,
    pathDisplay: json.path_display ?? json.path_lower,
    ...(json.size !== undefined ? { size: json.size } : {}),
    ...(json.server_modified !== undefined ? { serverModified: json.server_modified } : {}),
    ...(json.rev !== undefined ? { rev: json.rev } : {}),
  };
}

// Entries that are files or folders; deleted ones (which list_folder only returns when asked) are dropped.
const liveEntries = (entries: z.infer<typeof entryJson>[]) =>
  entries.filter((entry) => entry[".tag"] !== "deleted").map(toEntry);

function toSharedLink(json: z.infer<typeof sharedLinkJson>, path: string): DropboxSharedLink {
  return {
    url: json.url,
    pathLower: json.path_lower ?? path.toLowerCase(),
    // A link without a resolved visibility is read as public: never "safer" than it may be.
    visibility: json.link_permissions?.resolved_visibility?.[".tag"] ?? "public",
  };
}

// JSON for the Dropbox-API-Arg header: Dropbox wants it "HTTP header safe", with DEL and every non-ASCII
// character as a \uXXXX escape (a header cannot carry raw UTF-8).
export function dropboxApiArg(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

class DropboxRestClient implements DropboxClient {
  private readonly apiBaseUrl: string;
  private readonly contentBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DropboxRestClientOptions) {
    this.apiBaseUrl = (options.apiBaseUrl ?? DROPBOX_API_BASE_URL).replace(/\/+$/, "");
    this.contentBaseUrl = (options.contentBaseUrl ?? DROPBOX_CONTENT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // Sends one request and returns the response; every transport failure becomes a DropboxApiError.
  private async send(
    url: string,
    endpoint: string,
    headers: Record<string, string>,
    body: string | Uint8Array | undefined,
    signal: AbortSignal,
  ): Promise<Response> {
    const token = await this.options.getAccessToken();
    try {
      return await this.fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, ...headers },
        ...(body !== undefined ? { body } : {}),
        signal,
      });
    } catch (error) {
      throw this.transportError(endpoint, error, signal);
    }
  }

  private transportError(endpoint: string, error: unknown, signal: AbortSignal): DropboxApiError {
    if (error instanceof DropboxApiError) return error;
    if (signal.aborted) {
      return new DropboxApiError(504, `Dropbox did not answer ${endpoint} within ${this.timeoutMs} ms`, "timeout");
    }
    return new DropboxApiError(502, `Could not reach Dropbox: ${(error as Error).message}`, "network");
  }

  // An RPC endpoint: JSON in, parsed JSON out.
  private async rpc<T extends z.ZodTypeAny>(endpoint: string, args: unknown, schema: T): Promise<z.output<T>> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    const response = await this.send(
      `${this.apiBaseUrl}/2/${endpoint}`,
      endpoint,
      { "Content-Type": "application/json" },
      JSON.stringify(args),
      signal,
    );
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.transportError(endpoint, error, signal);
    }
    if (!response.ok) throw errorFromResponse(response, text);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new DropboxApiError(502, `Dropbox answered ${endpoint} with a body that is not JSON`, "network");
    }
    return parseShape(endpoint, schema, json);
  }

  async search(params: { query: string; path: string; maxResults: number }) {
    const json = await this.rpc(
      "files/search_v2",
      {
        query: params.query,
        options: { path: params.path, max_results: params.maxResults, file_status: "active" },
      },
      z.object({
        matches: z.array(z.object({ metadata: z.object({ metadata: entryJson }) })),
        has_more: z.boolean(),
      }),
    );
    return { entries: liveEntries(json.matches.map((match) => match.metadata.metadata)), hasMore: json.has_more };
  }

  async listFolder(params: { path: string; recursive: boolean; limit: number }) {
    const json = await this.rpc(
      "files/list_folder",
      { path: params.path, recursive: params.recursive, limit: params.limit, include_deleted: false },
      z.object({ entries: z.array(entryJson), has_more: z.boolean() }),
    );
    return { entries: liveEntries(json.entries), hasMore: json.has_more };
  }

  async getMetadata(path: string) {
    return toEntry(await this.rpc("files/get_metadata", { path, include_deleted: false }, entryJson));
  }

  async download(path: string, maxBytes: number) {
    const endpoint = "files/download";
    const signal = AbortSignal.timeout(this.timeoutMs);
    const response = await this.send(
      `${this.contentBaseUrl}/2/${endpoint}`,
      endpoint,
      { "Dropbox-API-Arg": dropboxApiArg({ path }) },
      undefined,
      signal,
    );
    if (!response.ok) {
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        throw this.transportError(endpoint, error, signal);
      }
      throw errorFromResponse(response, text);
    }
    const declared = Number(response.headers.get("Content-Length") ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new DropboxApiError(413, `The file is larger than ${maxBytes} bytes`);
    }
    try {
      return await readCapped(response, maxBytes);
    } catch (error) {
      throw this.transportError(endpoint, error, signal);
    }
  }

  async upload(params: { path: string; content: Uint8Array; mode: DropboxWriteMode }) {
    const endpoint = "files/upload";
    const signal = AbortSignal.timeout(this.timeoutMs);
    const response = await this.send(
      `${this.contentBaseUrl}/2/${endpoint}`,
      endpoint,
      {
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": dropboxApiArg({ path: params.path, mode: params.mode, autorename: false, mute: false }),
      },
      params.content,
      signal,
    );
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw this.transportError(endpoint, error, signal);
    }
    if (!response.ok) throw errorFromResponse(response, text);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new DropboxApiError(502, `Dropbox answered ${endpoint} with a body that is not JSON`, "network");
    }
    // The upload result is a FileMetadata without its ".tag".
    return toEntry(parseShape(endpoint, entryJson, { ".tag": "file", ...(json as object) }));
  }

  async move(params: { fromPath: string; toPath: string }) {
    const json = await this.rpc(
      "files/move_v2",
      { from_path: params.fromPath, to_path: params.toPath, autorename: false, allow_ownership_transfer: false },
      z.object({ metadata: entryJson }),
    );
    return toEntry(json.metadata);
  }

  async delete(path: string) {
    return toEntry((await this.rpc("files/delete_v2", { path }, z.object({ metadata: entryJson }))).metadata);
  }

  async createSharedLink(params: { path: string; audience: DropboxLinkAudience }) {
    const json = await this.rpc(
      "sharing/create_shared_link_with_settings",
      { path: params.path, settings: { audience: params.audience, access: "viewer" } },
      sharedLinkJson,
    );
    return toSharedLink(json, params.path);
  }

  async listSharedLinks(path: string) {
    const json = await this.rpc(
      "sharing/list_shared_links",
      { path, direct_only: true },
      z.object({ links: z.array(sharedLinkJson) }),
    );
    return json.links.map((link) => toSharedLink(link, path));
  }
}

function parseShape<T extends z.ZodTypeAny>(endpoint: string, schema: T, json: unknown): z.output<T> {
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new DropboxApiError(502, `Dropbox answered ${endpoint} in an unexpected shape`, "network");
  }
  return parsed.data;
}

// Reads at most maxBytes of the body; a longer body is refused (413) as soon as it passes the cap.
async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new DropboxApiError(413, `The file is larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Dropbox's error body is { error_summary, error: { ".tag": ... } } (409 for an endpoint error, 401 for
// an auth error, 429 with Retry-After for a rate limit); a 400 is plain text. The message is kept short
// and the token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): DropboxApiError {
  let summary = "";
  try {
    const json = JSON.parse(text) as { error_summary?: unknown };
    if (typeof json.error_summary === "string") summary = json.error_summary.slice(0, 200);
  } catch {
    // Not JSON (Dropbox's 400s are plain text): fall back to the text itself.
  }
  const detail = (summary || text.trim() || response.statusText || "Dropbox request failed").slice(
    0,
    MAX_ERROR_MESSAGE_LENGTH,
  );
  if (response.status === 429 || summary.startsWith("too_many_requests") || summary.startsWith("too_many_write")) {
    const retry = response.headers.get("Retry-After");
    return new DropboxApiError(
      429,
      `Dropbox rate limit: ${detail}${retry ? ` (retry after ${retry.slice(0, 8)} s)` : ""}`,
      "rate_limited",
      summary,
    );
  }
  return new DropboxApiError(response.status, `Dropbox: ${detail}`, "http", summary);
}

export function createDropboxClient(options: DropboxRestClientOptions): DropboxClient {
  return new DropboxRestClient(options);
}
