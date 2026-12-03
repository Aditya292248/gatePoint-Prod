// The slice of the Google Drive v3 API the actions use, as the DriveClient interface, and a fetch-based
// implementation of it. The gateway builds a DriveRestClient from the user's vaulted Google token;
// FakeDriveClient (fake.ts) stands in for it in tests and the demo.
import { randomUUID } from "node:crypto";

import { z } from "zod";

// Google OAuth scopes for Drive. Every Drive scope that reaches files the user did not open through
// Gatepoint is a Google "restricted" scope (like gmail.readonly), so it needs a CASA security assessment.
// `drive.file` is not restricted but only reaches files the app created or the user picked in a Google
// Picker, so search would see nothing and share/trash could not act on the user's existing files.
export const DRIVE_SCOPES = {
  // Restricted. Read every file's metadata and content, including Google Docs export.
  readonly: "https://www.googleapis.com/auth/drive.readonly",
  // Restricted. Full access: create, share and trash files the user did not create through Gatepoint.
  full: "https://www.googleapis.com/auth/drive",
} as const;

export const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";
export const GOOGLE_DOC_MIME_TYPE = "application/vnd.google-apps.document";
export const GOOGLE_SHEET_MIME_TYPE = "application/vnd.google-apps.spreadsheet";
export const GOOGLE_SLIDES_MIME_TYPE = "application/vnd.google-apps.presentation";

export type DrivePermissionType = "user" | "group" | "domain" | "anyone";
export type DriveRole = "owner" | "organizer" | "fileOrganizer" | "writer" | "commenter" | "reader";

export interface DriveOwner {
  emailAddress: string;
  displayName?: string;
  // True for the user the token belongs to.
  me: boolean;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  // The folder the file is in. Empty for the My Drive root, a shared drive's root, and a file shared with
  // the user that sits in a folder they cannot see. Drive allows one parent per file.
  parents: string[];
  // Drive's own answer: the token's user owns the file. Always false inside a shared drive.
  ownedByMe: boolean;
  owners: DriveOwner[];
  trashed: boolean;
  webViewLink: string;
  modifiedTime: string;
  // Bytes, for files with binary content. Google Docs, Sheets, Slides and folders have none.
  size?: number;
  // Set for a file in a shared drive.
  driveId?: string;
}

export interface DrivePermission {
  id: string;
  type: DrivePermissionType;
  role: DriveRole;
  // For a user or group.
  emailAddress?: string;
  // For a domain.
  domain?: string;
  // True for an anyone/domain link the file can be found through in search.
  allowFileDiscovery?: boolean;
}

// The permission a share adds. `emailAddress` for a user, `domain` for a domain, neither for anyone.
export interface DrivePermissionInput {
  type: "user" | "domain" | "anyone";
  role: "reader" | "commenter" | "writer";
  emailAddress?: string;
  domain?: string;
}

export interface DriveSearchParams {
  // Matched against names and full text. Empty lists every file.
  text?: string;
  mimeType?: string;
  // Only files directly in this folder.
  parentId?: string;
  pageSize: number;
  pageToken?: string;
}

export interface DriveClient {
  // files.list, newest first, trashed files left out.
  searchFiles(params: DriveSearchParams): Promise<{ files: DriveFile[]; nextPageToken?: string }>;
  // files.get. `fileId` may be "root" for My Drive's root folder; the answer carries the real id.
  getFile(fileId: string): Promise<DriveFile>;
  // permissions.list, every page, including permissions inherited from folders above.
  listPermissions(fileId: string): Promise<DrivePermission[]>;
  // files.export, for a Google Docs editors file, in `mimeType` (text/plain, text/csv).
  exportText(fileId: string, mimeType: string): Promise<string>;
  // files.get with alt=media, for a file with binary content.
  downloadFile(fileId: string): Promise<Uint8Array>;
  // Multipart files.create. With `mimeType` a Google Docs type, Drive converts `content` into it.
  createFile(params: {
    name: string;
    parentId: string;
    mimeType: string;
    content: string;
    contentMimeType: string;
  }): Promise<DriveFile>;
  // permissions.create. `sendNotificationEmail` only applies to a user.
  createPermission(params: {
    fileId: string;
    permission: DrivePermissionInput;
    sendNotificationEmail: boolean;
    emailMessage?: string;
  }): Promise<DrivePermission>;
  // files.update { trashed: true }. Recoverable from the trash for 30 days.
  trashFile(fileId: string): Promise<DriveFile>;
}

export type DriveApiErrorKind = "http" | "rate_limited" | "timeout" | "network";

// An upstream failure. `status` is Drive's HTTP status (404 for a file that does not exist or the user
// cannot see, 403 for a missing permission), 429 for a rate limit (Drive sends 403 or 429), 504 for a
// timeout and 502 when Drive could not be reached or answered with something that is not the API.
export class DriveApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly kind: DriveApiErrorKind = "http",
  ) {
    super(message);
    this.name = "DriveApiError";
  }
}

// ---- REST implementation ----------------------------------------------------------------------

// The API root: Drive's metadata calls are under /drive/v3 and uploads under /upload/drive/v3.
export const DRIVE_API_BASE_URL = "https://www.googleapis.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_ERROR_MESSAGE_LENGTH = 300;
// The most permission pages read for one file (100 each); a file with more is refused rather than judged
// on a partial list.
const MAX_PERMISSION_PAGES = 20;
const RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "sharingRateLimitExceeded",
  "quotaExceeded",
]);

const FILE_FIELDS =
  "id,name,mimeType,parents,ownedByMe,owners(emailAddress,displayName,me),trashed,webViewLink,modifiedTime,size,driveId";
const PERMISSION_FIELDS = "id,type,role,emailAddress,domain,allowFileDiscovery";

export interface DriveRestClientOptions {
  // Returns the user's Google access token; called once per request, so a refreshed token is used.
  getAccessToken: () => string | Promise<string>;
  // Defaults to https://www.googleapis.com. A local test server in tests.
  baseUrl?: string;
  // Per request, including reading the body. Defaults to 15 seconds.
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const fileJson = z.object({
  id: z.string(),
  name: z.string(),
  mimeType: z.string(),
  parents: z.array(z.string()).optional(),
  ownedByMe: z.boolean().optional(),
  owners: z
    .array(
      z.object({
        emailAddress: z.string().optional(),
        displayName: z.string().optional(),
        me: z.boolean().optional(),
      }),
    )
    .optional(),
  trashed: z.boolean().optional(),
  webViewLink: z.string().optional(),
  modifiedTime: z.string().optional(),
  // Drive sends int64 fields as strings.
  size: z.string().optional(),
  driveId: z.string().optional(),
});

const permissionJson = z.object({
  id: z.string(),
  type: z.enum(["user", "group", "domain", "anyone"]),
  role: z.enum(["owner", "organizer", "fileOrganizer", "writer", "commenter", "reader"]),
  emailAddress: z.string().optional(),
  domain: z.string().optional(),
  allowFileDiscovery: z.boolean().optional(),
});

function toFile(json: z.infer<typeof fileJson>): DriveFile {
  const size = json.size === undefined ? undefined : Number(json.size);
  return {
    id: json.id,
    name: json.name,
    mimeType: json.mimeType,
    parents: json.parents ?? [],
    ownedByMe: json.ownedByMe ?? false,
    owners: (json.owners ?? []).map((owner) => ({
      emailAddress: owner.emailAddress ?? "",
      ...(owner.displayName ? { displayName: owner.displayName } : {}),
      me: owner.me ?? false,
    })),
    trashed: json.trashed ?? false,
    webViewLink: json.webViewLink ?? "",
    modifiedTime: json.modifiedTime ?? "",
    ...(size !== undefined && Number.isFinite(size) ? { size } : {}),
    ...(json.driveId ? { driveId: json.driveId } : {}),
  };
}

function toPermission(json: z.infer<typeof permissionJson>): DrivePermission {
  return {
    id: json.id,
    type: json.type,
    role: json.role,
    ...(json.emailAddress !== undefined ? { emailAddress: json.emailAddress } : {}),
    ...(json.domain !== undefined ? { domain: json.domain } : {}),
    ...(json.allowFileDiscovery !== undefined ? { allowFileDiscovery: json.allowFileDiscovery } : {}),
  };
}

// A string literal in a Drive search query: single-quoted, with \ and ' escaped.
export function driveQueryString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

// The files.list `q` for structured search parameters. Exported for tests.
export function driveSearchQuery(params: Pick<DriveSearchParams, "text" | "mimeType" | "parentId">): string {
  const terms = ["trashed = false"];
  const text = params.text?.trim();
  if (text) {
    const literal = driveQueryString(text);
    terms.push(`(name contains ${literal} or fullText contains ${literal})`);
  }
  if (params.mimeType) terms.push(`mimeType = ${driveQueryString(params.mimeType)}`);
  if (params.parentId) terms.push(`${driveQueryString(params.parentId)} in parents`);
  return terms.join(" and ");
}

function filePath(fileId: string): string {
  return `/drive/v3/files/${encodeURIComponent(fileId)}`;
}

interface RawResponse {
  status: number;
  body: Buffer;
}

export class DriveRestClient implements DriveClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: DriveRestClientOptions) {
    this.baseUrl = (options.baseUrl ?? DRIVE_API_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetch ?? fetch;
  }

  // One API call, raw bytes back. Every failure becomes a DriveApiError.
  private async send(
    method: string,
    path: string,
    body?: { contentType: string; data: string | Buffer },
  ): Promise<RawResponse> {
    const token = await this.options.getAccessToken();
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body) headers["Content-Type"] = body.contentType;

    const signal = AbortSignal.timeout(this.timeoutMs);
    let response: Response;
    let bytes: Buffer;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        ...(body ? { body: body.data } : {}),
        signal,
      });
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (signal.aborted) {
        throw new DriveApiError(504, `Google Drive did not answer within ${this.timeoutMs} ms`, "timeout");
      }
      throw new DriveApiError(502, `Could not reach Google Drive: ${(error as Error).message}`, "network");
    }

    if (!response.ok) throw errorFromResponse(response, bytes.toString("utf8"));
    return { status: response.status, body: bytes };
  }

  // A JSON call: JSON body in (if any), parsed and validated JSON out.
  private async request<T extends z.ZodTypeAny>(
    method: string,
    path: string,
    schema: T,
    body?: { contentType: string; data: string | Buffer },
  ): Promise<z.output<T>> {
    const raw = await this.send(method, path, body);
    let json: unknown = null;
    const text = raw.body.toString("utf8");
    if (raw.status !== 204 && text !== "") {
      try {
        json = JSON.parse(text);
      } catch {
        throw new DriveApiError(502, `Google Drive answered ${method} with a body that is not JSON`, "network");
      }
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new DriveApiError(502, `Google Drive answered ${method} in an unexpected shape`, "network");
    }
    return parsed.data;
  }

  async searchFiles(params: DriveSearchParams) {
    const query = new URLSearchParams({
      q: driveSearchQuery(params),
      pageSize: String(params.pageSize),
      orderBy: "modifiedTime desc",
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      corpora: "allDrives",
    });
    if (params.pageToken) query.set("pageToken", params.pageToken);
    const json = await this.request(
      "GET",
      `/drive/v3/files?${query}`,
      z.object({ files: z.array(fileJson).optional(), nextPageToken: z.string().optional() }),
    );
    return {
      files: (json.files ?? []).map(toFile),
      ...(json.nextPageToken ? { nextPageToken: json.nextPageToken } : {}),
    };
  }

  async getFile(fileId: string) {
    const query = new URLSearchParams({ fields: FILE_FIELDS, supportsAllDrives: "true" });
    return toFile(await this.request("GET", `${filePath(fileId)}?${query}`, fileJson));
  }

  async listPermissions(fileId: string) {
    const permissions: DrivePermission[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PERMISSION_PAGES; page++) {
      const query = new URLSearchParams({
        pageSize: "100",
        fields: `nextPageToken,permissions(${PERMISSION_FIELDS})`,
        supportsAllDrives: "true",
      });
      if (pageToken) query.set("pageToken", pageToken);
      const json = await this.request(
        "GET",
        `${filePath(fileId)}/permissions?${query}`,
        z.object({ permissions: z.array(permissionJson).optional(), nextPageToken: z.string().optional() }),
      );
      permissions.push(...(json.permissions ?? []).map(toPermission));
      if (!json.nextPageToken) return permissions;
      pageToken = json.nextPageToken;
    }
    throw new DriveApiError(502, `File ${fileId} has more permissions than Gatepoint reads`, "network");
  }

  async exportText(fileId: string, mimeType: string) {
    const query = new URLSearchParams({ mimeType });
    return (await this.send("GET", `${filePath(fileId)}/export?${query}`)).body.toString("utf8");
  }

  async downloadFile(fileId: string) {
    const query = new URLSearchParams({ alt: "media", supportsAllDrives: "true" });
    return new Uint8Array((await this.send("GET", `${filePath(fileId)}?${query}`)).body);
  }

  async createFile(params: {
    name: string;
    parentId: string;
    mimeType: string;
    content: string;
    contentMimeType: string;
  }) {
    const boundary = `gatepoint-${randomUUID()}`;
    const metadata = JSON.stringify({ name: params.name, mimeType: params.mimeType, parents: [params.parentId] });
    const data = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
          `--${boundary}\r\nContent-Type: ${params.contentMimeType}; charset=UTF-8\r\n\r\n`,
        "utf8",
      ),
      Buffer.from(params.content, "utf8"),
      Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"),
    ]);
    const query = new URLSearchParams({ uploadType: "multipart", supportsAllDrives: "true", fields: FILE_FIELDS });
    return toFile(
      await this.request("POST", `/upload/drive/v3/files?${query}`, fileJson, {
        contentType: `multipart/related; boundary=${boundary}`,
        data,
      }),
    );
  }

  async createPermission(params: {
    fileId: string;
    permission: DrivePermissionInput;
    sendNotificationEmail: boolean;
    emailMessage?: string;
  }) {
    const query = new URLSearchParams({ supportsAllDrives: "true", fields: PERMISSION_FIELDS });
    // Drive refuses sendNotificationEmail=false for a domain or anyone permission, and only mails users.
    if (params.permission.type === "user") {
      query.set("sendNotificationEmail", String(params.sendNotificationEmail));
      if (params.sendNotificationEmail && params.emailMessage) query.set("emailMessage", params.emailMessage);
    }
    const { type, role, emailAddress, domain } = params.permission;
    const body = {
      type,
      role,
      ...(type === "user" ? { emailAddress } : {}),
      ...(type === "domain" ? { domain } : {}),
    };
    return toPermission(
      await this.request("POST", `${filePath(params.fileId)}/permissions?${query}`, permissionJson, {
        contentType: "application/json",
        data: JSON.stringify(body),
      }),
    );
  }

  async trashFile(fileId: string) {
    const query = new URLSearchParams({ supportsAllDrives: "true", fields: FILE_FIELDS });
    return toFile(
      await this.request("PATCH", `${filePath(fileId)}?${query}`, fileJson, {
        contentType: "application/json",
        data: JSON.stringify({ trashed: true }),
      }),
    );
  }
}

// Google's error body is { error: { code, message, errors: [{ reason }] } }. The message is kept short
// and the token never appears in it (it is only ever in the request headers).
function errorFromResponse(response: Response, text: string): DriveApiError {
  let message = "";
  let reasons: string[] = [];
  try {
    const json = JSON.parse(text) as { error?: { message?: unknown; errors?: { reason?: unknown }[] } };
    if (typeof json.error?.message === "string") message = json.error.message;
    if (Array.isArray(json.error?.errors)) {
      reasons = json.error.errors.map((e) => e?.reason).filter((r): r is string => typeof r === "string");
    }
  } catch {
    // Not JSON: fall back to the status text.
  }
  message = (message || response.statusText || "Google Drive request failed").slice(0, MAX_ERROR_MESSAGE_LENGTH);
  const rateLimited =
    response.status === 429 || (response.status === 403 && reasons.some((r) => RATE_LIMIT_REASONS.has(r)));
  if (rateLimited) return new DriveApiError(429, `Google Drive rate limit: ${message}`, "rate_limited");
  return new DriveApiError(response.status, message);
}

// The REST client the gateway registers for the drive connector.
export function createDriveClient(options: DriveRestClientOptions): DriveClient {
  return new DriveRestClient(options);
}
