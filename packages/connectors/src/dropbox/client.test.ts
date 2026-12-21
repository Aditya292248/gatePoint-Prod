// The Dropbox REST client against a local stand-in for both Dropbox hosts: auth header, endpoints, JSON
// bodies, the Dropbox-API-Arg header, the download size cap, response mapping, error mapping and the
// timeout. Nothing here reaches Dropbox.
import type { Server, ServerResponse } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deriveFacts, runAction } from "../types.js";
import { json, startUpstream, stopUpstream, type RecordedRequest } from "../testServer.js";
import { dropboxGetFile, dropboxShareLink } from "./actions.js";
import { dropboxConnector } from "./manifest.js";
import { createDropboxClient, DropboxApiError, dropboxApiArg, type DropboxClient } from "./client.js";

interface Recorded extends Omit<RecordedRequest, "body"> {
  path: string;
  body: Buffer;
}

type Handler = (req: Recorded, res: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let requests: Recorded[];
let handler: Handler;

function dropboxError(res: ServerResponse, status: number, summary: string, headers: Record<string, string> = {}) {
  json(res, status, { error_summary: summary, error: { ".tag": summary.split("/")[0] } }, headers);
}

const FILE = {
  ".tag": "file",
  id: "id:abc123",
  name: "Q4 plan.md",
  path_lower: "/work/q4 plan.md",
  path_display: "/Work/Q4 plan.md",
  size: 120,
  server_modified: "2026-11-20T15:04:05Z",
  rev: "015f1",
};
const FOLDER = { ".tag": "folder", id: "id:folder1", name: "Work", path_lower: "/work", path_display: "/Work" };

beforeEach(async () => {
  requests = [];
  handler = (_req, res) => dropboxError(res, 409, "path/not_found/..");
  ({ server, origin: baseUrl } = await startUpstream((req, res) => {
    const recorded = { ...req, path: new URL(req.url, "http://localhost").pathname, body: req.bytes };
    requests.push(recorded);
    handler(recorded, res);
  }));
});

afterEach(() => stopUpstream(server));

function client(options: { timeoutMs?: number; token?: () => string } = {}): DropboxClient {
  return createDropboxClient({
    apiBaseUrl: `${baseUrl}/api/`,
    contentBaseUrl: `${baseUrl}/content`,
    getAccessToken: options.token ?? (() => "token-1"),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
}

const bodyOf = (req: Recorded) => JSON.parse(req.body.toString("utf8")) as Record<string, unknown>;
const argOf = (req: Recorded) => JSON.parse(String(req.headers["dropbox-api-arg"])) as Record<string, unknown>;

describe("RPC endpoints", () => {
  it("searches with the token, a JSON body and only active files, and drops deleted entries", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        matches: [
          { match_type: { ".tag": "filename" }, metadata: { ".tag": "metadata", metadata: FILE } },
          { metadata: { ".tag": "metadata", metadata: { ".tag": "deleted", name: "old.md", path_lower: "/old.md" } } },
        ],
        has_more: true,
        cursor: "c1",
      });
    const found = await client().search({ query: "plan", path: "/Work", maxResults: 5 });

    const [req] = requests;
    expect(req.method).toBe("POST");
    expect(req.path).toBe("/api/2/files/search_v2");
    expect(req.headers.authorization).toBe("Bearer token-1");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(bodyOf(req)).toEqual({ query: "plan", options: { path: "/Work", max_results: 5, file_status: "active" } });
    expect(found).toEqual({
      entries: [
        {
          tag: "file",
          id: "id:abc123",
          name: "Q4 plan.md",
          pathLower: "/work/q4 plan.md",
          pathDisplay: "/Work/Q4 plan.md",
          size: 120,
          serverModified: "2026-11-20T15:04:05Z",
          rev: "015f1",
        },
      ],
      hasMore: true,
    });
  });

  it("lists the root as the empty path", async () => {
    handler = (_req, res) => json(res, 200, { entries: [FOLDER], cursor: "c", has_more: false });
    const listed = await client().listFolder({ path: "", recursive: false, limit: 10 });
    expect(requests[0].path).toBe("/api/2/files/list_folder");
    expect(bodyOf(requests[0])).toEqual({ path: "", recursive: false, limit: 10, include_deleted: false });
    expect(listed.entries.map((entry) => [entry.tag, entry.pathLower])).toEqual([["folder", "/work"]]);
  });

  it("reads metadata, moves, deletes", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("get_metadata")) return json(res, 200, FILE);
      return json(res, 200, { metadata: FILE });
    };
    const api = client();
    expect((await api.getMetadata("/Work/Q4 plan.md")).pathLower).toBe("/work/q4 plan.md");
    await api.move({ fromPath: "/Work/Q4 plan.md", toPath: "/Work/Archive/Q4 plan.md" });
    await api.delete("/Work/Q4 plan.md");

    expect(requests.map((req) => req.path)).toEqual([
      "/api/2/files/get_metadata",
      "/api/2/files/move_v2",
      "/api/2/files/delete_v2",
    ]);
    expect(bodyOf(requests[0])).toEqual({ path: "/Work/Q4 plan.md", include_deleted: false });
    expect(bodyOf(requests[1])).toEqual({
      from_path: "/Work/Q4 plan.md",
      to_path: "/Work/Archive/Q4 plan.md",
      autorename: false,
      allow_ownership_transfer: false,
    });
    expect(bodyOf(requests[2])).toEqual({ path: "/Work/Q4 plan.md" });
  });

  it("creates a view-only link with the audience asked for, and reads its resolved visibility", async () => {
    handler = (_req, res) =>
      json(res, 200, {
        ".tag": "file",
        url: "https://www.dropbox.com/scl/fi/x/Q4.md?dl=0",
        path_lower: "/work/q4 plan.md",
        link_permissions: { resolved_visibility: { ".tag": "team_only" } },
      });
    const link = await client().createSharedLink({ path: "/Work/Q4 plan.md", audience: "team" });
    expect(requests[0].path).toBe("/api/2/sharing/create_shared_link_with_settings");
    expect(bodyOf(requests[0])).toEqual({ path: "/Work/Q4 plan.md", settings: { audience: "team", access: "viewer" } });
    expect(link).toEqual({
      url: "https://www.dropbox.com/scl/fi/x/Q4.md?dl=0",
      pathLower: "/work/q4 plan.md",
      visibility: "team_only",
    });
  });

  it("lists only the links on the path itself, and reads a link without a visibility as public", async () => {
    handler = (_req, res) => json(res, 200, { links: [{ url: "https://x", path_lower: "/public/kit.md" }] });
    const links = await client().listSharedLinks("/public/kit.md");
    expect(requests[0].path).toBe("/api/2/sharing/list_shared_links");
    expect(bodyOf(requests[0])).toEqual({ path: "/public/kit.md", direct_only: true });
    expect(links).toEqual([{ url: "https://x", pathLower: "/public/kit.md", visibility: "public" }]);
  });
});

describe("content endpoints", () => {
  it("downloads with the argument in an HTTP-header-safe Dropbox-API-Arg", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Dropbox-API-Result": JSON.stringify(FILE) });
      res.end("hello");
    };
    const bytes = await client().download("/Work/Déjà vu.md", 100);
    expect(new TextDecoder().decode(bytes)).toBe("hello");
    const [req] = requests;
    expect(req.path).toBe("/content/2/files/download");
    expect(req.headers["dropbox-api-arg"]).toBe('{"path":"/Work/D\\u00e9j\\u00e0 vu.md"}');
    expect(argOf(req)).toEqual({ path: "/Work/Déjà vu.md" });
    expect(req.body.length).toBe(0);
  });

  it("escapes DEL and non-ASCII characters, and only those", () => {
    expect(dropboxApiArg({ path: "/a\u007fb/é/😀" })).toBe('{"path":"/a\\u007fb/\\u00e9/\\ud83d\\ude00"}');
    expect(JSON.parse(dropboxApiArg({ path: "/a\u007fb/é/😀" }))).toEqual({ path: "/a\u007fb/é/😀" });
  });

  it("refuses a download over the cap, whether Content-Length says so or the body runs past it", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": "500" });
      res.end("x".repeat(500));
    };
    await expect(client().download("/big.txt", 100)).rejects.toMatchObject({ status: 413 });

    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.write("x".repeat(80));
      res.end("x".repeat(80));
    };
    await expect(client().download("/big.txt", 100)).rejects.toMatchObject({ status: 413 });
  });

  it("uploads the raw bytes with the mode and no autorename", async () => {
    handler = (_req, res) => json(res, 200, { ...FILE, ".tag": undefined });
    const entry = await client().upload({
      path: "/Work/notes.md",
      content: new TextEncoder().encode("# Notes"),
      mode: "overwrite",
    });
    const [req] = requests;
    expect(req.path).toBe("/content/2/files/upload");
    expect(req.headers["content-type"]).toBe("application/octet-stream");
    expect(argOf(req)).toEqual({ path: "/Work/notes.md", mode: "overwrite", autorename: false, mute: false });
    expect(req.body.toString("utf8")).toBe("# Notes");
    expect(entry.tag).toBe("file");
  });

  it("reads a content endpoint's error body", async () => {
    handler = (_req, res) => dropboxError(res, 409, "path/conflict/file/..");
    const error = await client()
      .upload({ path: "/a.md", content: new Uint8Array([1]), mode: "add" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DropboxApiError);
    expect((error as DropboxApiError).is("path/conflict")).toBe(true);
  });
});

describe("errors", () => {
  it("maps a refused token to 401, which the kit reads as unauthorized", async () => {
    handler = (_req, res) => dropboxError(res, 401, "expired_access_token/");
    const error = await client()
      .getMetadata("/a")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 401, kind: "http" });
    expect(dropboxConnector.client!.errorKind(error)).toBe("unauthorized");
  });

  it("keeps the error summary of an endpoint error, so not_found can be told apart", async () => {
    const error = await client()
      .getMetadata("/missing")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 409, summary: "path/not_found/.." });
    expect((error as DropboxApiError).is("path/not_found")).toBe(true);
    expect((error as DropboxApiError).is("path/not_fo")).toBe(false);
    expect(dropboxConnector.client!.errorKind(error)).toBe("http");
  });

  it("maps 429 to rate_limited with the Retry-After", async () => {
    handler = (_req, res) => dropboxError(res, 429, "too_many_requests/", { "Retry-After": "3" });
    const error = await client()
      .getMetadata("/a")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, kind: "rate_limited" });
    expect((error as Error).message).toContain("retry after 3 s");
    expect(dropboxConnector.client!.errorKind(error)).toBe("rate_limited");
  });

  it("keeps a plain-text 400 short and never shows the token", async () => {
    handler = (_req, res) => {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end(`Error in call to API function "files/get_metadata": ${"x".repeat(1000)}`);
    };
    const error = (await client({ token: () => "SECRET-TOKEN" })
      .getMetadata("/a")
      .catch((e: unknown) => e)) as DropboxApiError;
    expect(error.status).toBe(400);
    expect(error.message.length).toBeLessThan(320);
    expect(error.message).not.toContain("SECRET-TOKEN");
  });

  it("treats a body that is not the API as a network error", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<html>captive portal</html>");
    };
    await expect(client().getMetadata("/a")).rejects.toMatchObject({ status: 502, kind: "network" });
    handler = (_req, res) => json(res, 200, { unexpected: true });
    await expect(client().getMetadata("/a")).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it.each([
    [401, "invalid_access_token/", "unauthorized"],
    [403, "no_permission/", "http"],
    [500, "internal_error/", "http"],
    [503, "", "http"],
  ])("keeps a %i (%j) as that status, so only a 401 is retried after a refresh", async (status, summary, kind) => {
    handler = (_req, res) => dropboxError(res, status, summary);
    const error = await client()
      .getMetadata("/a")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status, summary });
    expect(dropboxConnector.client!.errorKind(error)).toBe(kind);
  });

  it("reads a 409 too_many_write_operations as a rate limit", async () => {
    handler = (_req, res) => dropboxError(res, 409, "too_many_write_operations/..");
    const error = await client()
      .delete("/a.md")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 429, kind: "rate_limited", summary: "too_many_write_operations/.." });
  });

  it("keeps a long error_summary short", async () => {
    handler = (_req, res) => dropboxError(res, 409, `path/not_found/${"x".repeat(1_000)}`);
    const error = (await client()
      .getMetadata("/a")
      .catch((e: unknown) => e)) as DropboxApiError;
    expect(error.summary).toHaveLength(200);
    expect(error.message.length).toBeLessThanOrEqual(300);
    expect(error.is("path/not_found")).toBe(true);
  });

  it("times out", async () => {
    handler = () => undefined;
    await expect(client({ timeoutMs: 50 }).getMetadata("/a")).rejects.toMatchObject({ status: 504, kind: "timeout" });
  });

  it("reports an unreachable Dropbox as a network error", async () => {
    const unreachable = createDropboxClient({ apiBaseUrl: "http://127.0.0.1:1", getAccessToken: () => "t" });
    await expect(unreachable.getMetadata("/a")).rejects.toMatchObject({ status: 502, kind: "network" });
  });
});

describe("facts through the REST client", () => {
  it("a team link on a file that already has a public link derives link_is_public from Dropbox", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("get_metadata")) return json(res, 200, { ...FILE, path_lower: "/public/kit.md" });
      return json(res, 200, {
        links: [{ url: "https://x", link_permissions: { resolved_visibility: { ".tag": "public" } } }],
      });
    };
    const facts = await deriveFacts(
      dropboxShareLink,
      dropboxShareLink.args.parse({ path: "/Public/Kit.md", audience: "team" }),
      {
        client: client(),
        tenantVerifiedDomains: ["acme.com"],
      },
    );
    expect(facts).toMatchObject({
      path: "/public/kit.md",
      top_folder: "/public",
      link_is_public: true,
      has_public_link: true,
    });
    // The links were read for Dropbox's own path, not the agent's spelling.
    expect(bodyOf(requests[1])).toEqual({ path: "/public/kit.md", direct_only: true });
  });

  it.each([
    ["a deleted entry", { ".tag": "deleted", name: "a.md", path_lower: "/work/a.md" }],
    ["an entry without its lowercase path", { ...FILE, path_lower: undefined }],
  ])("fails closed when get_metadata answers %s", async (_label, entry) => {
    handler = (_req, res) => json(res, 200, entry);
    await expect(
      deriveFacts(dropboxGetFile, { path: "/Work/a.md" }, { client: client(), tenantVerifiedDomains: [] }),
    ).rejects.toMatchObject({ status: 502, kind: "network" });
  });

  it.each(["password", "other"])(
    "never hands back an existing %s link for a team request, and creates nothing",
    async (visibility) => {
      handler = (req, res) => {
        if (req.path.endsWith("get_metadata")) return json(res, 200, FILE);
        if (req.path.endsWith("create_shared_link_with_settings")) {
          return dropboxError(res, 409, "shared_link_already_exists/..");
        }
        return json(res, 200, {
          links: [{ url: "https://x", link_permissions: { resolved_visibility: { ".tag": visibility } } }],
        });
      };
      await expect(
        runAction(
          dropboxShareLink,
          { client: client(), tenantVerifiedDomains: [] },
          { path: "/Work/Q4 plan.md", audience: "team" },
        ),
      ).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/more open than team/) });
    },
  );

  it("reads a file Dropbox cannot download (a Paper doc) as details without text", async () => {
    handler = (req, res) => {
      if (req.path.endsWith("get_metadata")) return json(res, 200, FILE);
      return dropboxError(res, 409, "unsupported_file/..");
    };
    const { result } = await runAction(
      dropboxGetFile,
      { client: client(), tenantVerifiedDomains: [] },
      { path: "/Work/Q4 plan.md" },
    );
    expect(result).toMatchObject({ path: "/Work/Q4 plan.md", content: null, contentUnavailable: "unsupported_type" });
  });
});
