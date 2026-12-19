// DriveRestClient against a local stand-in for the Drive API: auth header, paths, query strings, bodies,
// response mapping, error mapping and the timeout. Nothing here reaches Google.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deriveFacts, runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest } from "../testServer.js";
import { driveShareFile } from "./actions.js";
import { createDriveClient, DriveApiError, DriveRestClient, driveSearchQuery } from "./client.js";

interface Recorded extends RecordedRequest {
  path: string;
  query: URLSearchParams;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

function googleError(res: ServerResponse, status: number, message: string, reason: string) {
  json(res, status, { error: { code: status, message, errors: [{ reason, message }] } });
}

const FILE = {
  id: "1abc",
  name: "Q4 board deck",
  mimeType: "application/vnd.google-apps.presentation",
  parents: ["1folder"],
  ownedByMe: true,
  owners: [{ emailAddress: "priya@acme.com", displayName: "Priya", me: true }],
  trashed: false,
  webViewLink: "https://docs.google.com/presentation/d/1abc/edit",
  modifiedTime: "2026-11-30T18:20:00.000Z",
};

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => googleError(res, 404, "File not found: x.", "notFound");
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const recorded = { ...req, path: url.pathname, query: url.searchParams };
    requests.push(recorded);
    handler(recorded, res);
  }));
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string } = {}) {
  return new DriveRestClient({
    baseUrl: `${baseUrl}/`,
    getAccessToken: options.token ?? (() => "ya29.test_token"),
    timeoutMs: options.timeoutMs ?? 2_000,
  });
}

describe("requests", () => {
  it("sends the bearer token, fetched per request, and maps the file", async () => {
    handler = (_req, res) => json(res, 200, FILE);
    let n = 0;
    const drive = client({ token: () => `ya29.token_${++n}` });

    await expect(drive.getFile("1abc")).resolves.toEqual({
      id: "1abc",
      name: "Q4 board deck",
      mimeType: "application/vnd.google-apps.presentation",
      parents: ["1folder"],
      ownedByMe: true,
      owners: [{ emailAddress: "priya@acme.com", displayName: "Priya", me: true }],
      trashed: false,
      webViewLink: "https://docs.google.com/presentation/d/1abc/edit",
      modifiedTime: "2026-11-30T18:20:00.000Z",
    });
    await drive.getFile("root");

    expect(requests[0]).toMatchObject({ method: "GET", path: "/drive/v3/files/1abc" });
    expect(requests[0].query.get("supportsAllDrives")).toBe("true");
    expect(requests[0].query.get("fields")).toContain("ownedByMe");
    expect(requests[0].headers.authorization).toBe("Bearer ya29.token_1");
    expect(requests[1]).toMatchObject({ path: "/drive/v3/files/root" });
    expect(requests[1].headers.authorization).toBe("Bearer ya29.token_2");
  });

  it("fills in what Drive leaves out, and reads size as a number", async () => {
    handler = (_req, res) => json(res, 200, { id: "f", name: "n", mimeType: "text/plain", size: "12" });
    await expect(client().getFile("f")).resolves.toEqual({
      id: "f",
      name: "n",
      mimeType: "text/plain",
      parents: [],
      ownedByMe: false,
      owners: [],
      trashed: false,
      webViewLink: "",
      modifiedTime: "",
      size: 12,
    });
  });

  it("builds the search query with escaped literals across all drives", async () => {
    handler = (_req, res) => json(res, 200, { files: [FILE], nextPageToken: "next" });
    const found = await client().searchFiles({
      text: "Bob's \\ deck",
      mimeType: "application/vnd.google-apps.folder",
      parentId: "1folder",
      pageSize: 5,
      pageToken: "tok",
    });
    expect(found).toMatchObject({ files: [{ id: "1abc" }], nextPageToken: "next" });
    const query = requests[0].query;
    expect(requests[0].path).toBe("/drive/v3/files");
    expect(query.get("q")).toBe(
      "trashed = false and (name contains 'Bob\\'s \\\\ deck' or fullText contains 'Bob\\'s \\\\ deck') and " +
        "mimeType = 'application/vnd.google-apps.folder' and '1folder' in parents",
    );
    expect(
      Object.fromEntries(
        ["pageSize", "pageToken", "orderBy", "corpora", "includeItemsFromAllDrives"].map((k) => [k, query.get(k)]),
      ),
    ).toEqual({
      pageSize: "5",
      pageToken: "tok",
      orderBy: "modifiedTime desc",
      corpora: "allDrives",
      includeItemsFromAllDrives: "true",
    });
    expect(driveSearchQuery({ text: "  " })).toBe("trashed = false");
  });

  it("a trailing backslash or a quote in the search text cannot close the literal early", () => {
    expect(driveSearchQuery({ text: "x\\" })).toBe(
      "trashed = false and (name contains 'x\\\\' or fullText contains 'x\\\\')",
    );
    const literal = "'\\' or trashed = true or name contains \\''";
    expect(driveSearchQuery({ text: "' or trashed = true or name contains '" })).toBe(
      `trashed = false and (name contains ${literal} or fullText contains ${literal})`,
    );
  });

  it("sends unicode and &, #, +, % in the search text inside the one q parameter; an empty answer is no files", async () => {
    handler = (_req, res) => json(res, 200, {});
    await expect(client().searchFiles({ text: "Größe & #1 + 50% 東京", pageSize: 5 })).resolves.toEqual({ files: [] });
    expect(requests[0].query.get("q")).toBe(
      "trashed = false and (name contains 'Größe & #1 + 50% 東京' or fullText contains 'Größe & #1 + 50% 東京')",
    );
    expect(requests[0].query.get("pageSize")).toBe("5");
  });

  it("reads every page of permissions", async () => {
    handler = (req, res) =>
      req.query.get("pageToken") === "p2"
        ? json(res, 200, { permissions: [{ id: "anyoneWithLink", type: "anyone", role: "reader" }] })
        : json(res, 200, {
            permissions: [{ id: "u1", type: "user", role: "owner", emailAddress: "priya@acme.com" }],
            nextPageToken: "p2",
          });
    await expect(client().listPermissions("1abc")).resolves.toEqual([
      { id: "u1", type: "user", role: "owner", emailAddress: "priya@acme.com" },
      { id: "anyoneWithLink", type: "anyone", role: "reader" },
    ]);
    expect(requests.map((r) => r.path)).toEqual([
      "/drive/v3/files/1abc/permissions",
      "/drive/v3/files/1abc/permissions",
    ]);
    expect(requests[0].query.get("pageSize")).toBe("100");
  });

  it("refuses a file with more permission pages than it reads, rather than judging a partial list", async () => {
    handler = (_req, res) => json(res, 200, { permissions: [], nextPageToken: "more" });
    await expect(client().listPermissions("1abc")).rejects.toMatchObject({ status: 502 });
    expect(requests).toHaveLength(20);
  });

  it("exports text and downloads bytes", async () => {
    handler = (req, res) => {
      res.writeHead(200, { "Content-Type": req.path.endsWith("/export") ? "text/plain" : "application/octet-stream" });
      res.end(req.path.endsWith("/export") ? "Revenue: $4.2M" : Buffer.from([0x68, 0x00, 0x69]));
    };
    await expect(client().exportText("1abc", "text/plain")).resolves.toBe("Revenue: $4.2M");
    expect(requests[0]).toMatchObject({ path: "/drive/v3/files/1abc/export" });
    expect(requests[0].query.get("mimeType")).toBe("text/plain");
    await expect(client().downloadFile("f")).resolves.toEqual(new Uint8Array([0x68, 0x00, 0x69]));
    expect(requests[1].query.get("alt")).toBe("media");
  });

  it("uploads a new file as multipart/related to the upload endpoint", async () => {
    handler = (_req, res) =>
      json(res, 200, { ...FILE, id: "new", name: "Notes", mimeType: "application/vnd.google-apps.document" });
    const created = await client().createFile({
      name: "Notes",
      parentId: "1folder",
      mimeType: "application/vnd.google-apps.document",
      contentMimeType: "text/plain",
      content: "héllo",
    });
    expect(created).toMatchObject({ id: "new", name: "Notes" });
    const req = requests[0];
    expect(req).toMatchObject({ method: "POST", path: "/upload/drive/v3/files" });
    expect(req.query.get("uploadType")).toBe("multipart");
    const boundary = /^multipart\/related; boundary=(.+)$/.exec(req.headers["content-type"] ?? "")?.[1];
    expect(boundary).toMatch(/^gatepoint-/);
    const parts = req.body.split(`--${boundary}`);
    expect(JSON.parse(parts[1].split("\r\n\r\n")[1])).toEqual({
      name: "Notes",
      mimeType: "application/vnd.google-apps.document",
      parents: ["1folder"],
    });
    expect(parts[2]).toBe("\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nhéllo\r\n");
    expect(parts[3]).toBe("--\r\n");
  });

  it("creates a user permission with the notification settings, and a link permission without them", async () => {
    handler = (req, res) => json(res, 200, { id: "p1", ...JSON.parse(req.body) });
    const drive = client();
    await drive.createPermission({
      fileId: "1abc",
      permission: { type: "user", role: "writer", emailAddress: "dana@acme.com" },
      sendNotificationEmail: true,
      emailMessage: "For Thursday",
    });
    await drive.createPermission({
      fileId: "1abc",
      permission: { type: "anyone", role: "reader", emailAddress: "ignored@x.com" },
      sendNotificationEmail: true,
      emailMessage: "ignored",
    });
    expect(requests[0]).toMatchObject({ method: "POST", path: "/drive/v3/files/1abc/permissions" });
    expect(JSON.parse(requests[0].body)).toEqual({ type: "user", role: "writer", emailAddress: "dana@acme.com" });
    expect(requests[0].query.get("sendNotificationEmail")).toBe("true");
    expect(requests[0].query.get("emailMessage")).toBe("For Thursday");
    expect(JSON.parse(requests[1].body)).toEqual({ type: "anyone", role: "reader" });
    expect(requests[1].query.has("sendNotificationEmail")).toBe(false);
    expect(requests[1].query.has("emailMessage")).toBe(false);
  });

  it("trashes with a PATCH, not a DELETE", async () => {
    handler = (_req, res) => json(res, 200, { ...FILE, trashed: true });
    await expect(client().trashFile("1abc")).resolves.toMatchObject({ trashed: true });
    expect(requests[0]).toMatchObject({ method: "PATCH", path: "/drive/v3/files/1abc" });
    expect(JSON.parse(requests[0].body)).toEqual({ trashed: true });
    expect(requests[0].headers["content-type"]).toBe("application/json");
  });

  it("encodes the file id in the path", async () => {
    handler = (_req, res) => json(res, 200, FILE);
    await client().getFile("../about");
    expect(requests[0].url.startsWith("/drive/v3/files/..%2Fabout?")).toBe(true);
  });

  it("lookup goes through the same client: share_file facts from the stand-in's permissions", async () => {
    handler = (req, res) =>
      req.path.endsWith("/permissions")
        ? json(res, 200, { permissions: [{ id: "anyoneWithLink", type: "anyone", role: "reader" }] })
        : json(res, 200, FILE);
    const facts = await deriveFacts(
      driveShareFile,
      driveShareFile.args.parse({ fileId: "1abc", type: "user", emailAddress: "dana@acme.com" }),
      { client: createDriveClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: ["acme.com"] },
    );
    expect(facts).toMatchObject({ shares_externally: false, makes_public: true, file_owned_by_user: true });
  });
  it("a domain permission Drive returns without its domain counts as public", async () => {
    handler = (req, res) =>
      req.path.endsWith("/permissions")
        ? json(res, 200, { permissions: [{ id: "d1", type: "domain", role: "reader" }] })
        : json(res, 200, FILE);
    const facts = await deriveFacts(
      driveShareFile,
      driveShareFile.args.parse({ fileId: "1abc", type: "user", emailAddress: "dana@acme.com" }),
      { client: createDriveClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: ["acme.com"] },
    );
    expect(facts).toMatchObject({ shares_externally: false, makes_public: true });
  });

  it("a permission type the client does not know fails share_file's lookup: no facts, no share", async () => {
    handler = (req, res) =>
      req.path.endsWith("/permissions")
        ? json(res, 200, { permissions: [{ id: "p1", type: "audience", role: "reader" }] })
        : json(res, 200, FILE);
    await expect(
      runAction(
        driveShareFile,
        { client: createDriveClient({ baseUrl, getAccessToken: () => "t" }), tenantVerifiedDomains: ["acme.com"] },
        { fileId: "1abc", type: "user", emailAddress: "dana@acme.com" },
      ),
    ).rejects.toMatchObject({ status: 502, kind: "network" });
    expect(requests.some((r) => r.method === "POST")).toBe(false);
  });
});

describe("errors", () => {
  it("keeps Drive's status and message, never the token", async () => {
    handler = (_req, res) => googleError(res, 404, "File not found: 1abc.", "notFound");
    const error = await client()
      .getFile("1abc")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DriveApiError);
    expect(error).toMatchObject({ status: 404, kind: "http", message: "File not found: 1abc." });
    expect(String((error as Error).message)).not.toContain("ya29");

    handler = (_req, res) =>
      googleError(
        res,
        403,
        "The user does not have sufficient permissions for this file.",
        "insufficientFilePermissions",
      );
    await expect(client().trashFile("1abc")).rejects.toMatchObject({ status: 403, kind: "http" });
  });

  it("maps Drive's rate-limit answers (403 with a rate reason, or 429) to 429", async () => {
    for (const [status, reason] of [
      [403, "userRateLimitExceeded"],
      [403, "rateLimitExceeded"],
      [403, "sharingRateLimitExceeded"],
      [429, "rateLimitExceeded"],
    ] as const) {
      handler = (_req, res) => googleError(res, status, "Slow down", reason);
      await expect(client().getFile("1abc")).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
    }
  });

  it("quotaExceeded is a rate limit too; other 403s, 401, 409 and 5xx keep their status as http errors", async () => {
    handler = (_req, res) => googleError(res, 403, "Quota exceeded", "quotaExceeded");
    await expect(client().getFile("1abc")).rejects.toMatchObject({ status: 429, kind: "rate_limited" });
    for (const [status, reason] of [
      [403, "domainPolicy"],
      [403, "forbidden"],
      [401, "authError"],
      [409, "conflict"],
      [503, "backendError"],
    ] as const) {
      handler = (_req, res) => googleError(res, status, `Drive said ${reason}`, reason);
      await expect(client().getFile("1abc"), reason).rejects.toMatchObject({
        status,
        kind: "http",
        message: `Drive said ${reason}`,
      });
    }
  });

  it("falls back to the status text for a body that is not JSON, and truncates long messages", async () => {
    handler = (_req, res) => {
      res.writeHead(500, "Internal Server Error", { "Content-Type": "text/html" });
      res.end("<html>oops</html>");
    };
    await expect(client().getFile("1abc")).rejects.toMatchObject({ status: 500, message: "Internal Server Error" });
    handler = (_req, res) => googleError(res, 400, "x".repeat(1_000), "badRequest");
    const error = (await client()
      .getFile("1abc")
      .catch((e: unknown) => e)) as Error;
    expect(error.message).toHaveLength(300);
  });

  it("treats a success body that is not JSON or not the expected shape as a 502", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>captive portal</html>");
    };
    await expect(client().getFile("1abc")).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => json(res, 200, { id: 42 });
    await expect(client().getFile("1abc")).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it("times out a slow answer as a 504", async () => {
    handler = () => {
      // Never answers.
    };
    await expect(client({ timeoutMs: 100 }).getFile("1abc")).rejects.toMatchObject({ status: 504, kind: "timeout" });
  });

  it("reports an unreachable server as a 502", async () => {
    const unreachable = new DriveRestClient({
      baseUrl: "http://127.0.0.1:1",
      getAccessToken: () => "t",
      timeoutMs: 2_000,
    });
    await expect(unreachable.getFile("1abc")).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});
