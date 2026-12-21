// GitHubRestClient's error mapping on the boundaries the gateway depends on (see http.ts and kit.ts):
// a 401 must stay a 401 (it triggers one token refresh and retry), a 403 must never become a 401 (that
// would retry a write for nothing), and a rate limit is kind "rate_limited" however GitHub signals it.
// client.test.ts covers the basic cases; these are the ones next to them.
import type { Server } from "node:http";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { json, startUpstream, stopUpstream, type UpstreamHandler } from "../testServer.js";
import { apiErrorKind } from "../types.js";
import { GitHubApiError, GitHubRestClient } from "./client.js";

let server: Server;
let baseUrl: string;
let handler: UpstreamHandler;

beforeEach(async () => {
  handler = (_req, res) => json(res, 404, { message: "Not Found" });
  ({ server, origin: baseUrl } = await startUpstream((req, res) => handler(req, res)));
});

afterEach(() => stopUpstream(server));

const errorKind = apiErrorKind(GitHubApiError);

function github() {
  return new GitHubRestClient({ baseUrl, getAccessToken: () => "ghu_secret_token", timeoutMs: 2_000 });
}

async function failure(promise: Promise<unknown>): Promise<GitHubApiError> {
  const error = await promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(GitHubApiError);
  return error as GitHubApiError;
}

const getRepo = () => github().getRepo({ owner: "acme", repo: "web" });

describe("401 and 403", () => {
  it("a 401 stays a 401, which the gateway reads as unauthorized", async () => {
    handler = (_req, res) => json(res, 401, { message: "Bad credentials" });
    const error = await failure(getRepo());
    expect(error).toMatchObject({ status: 401, kind: "http", message: "Bad credentials" });
    expect(errorKind(error)).toBe("unauthorized");
  });

  it("a 403 with quota left is a permission error, not unauthorized and not a rate limit", async () => {
    handler = (_req, res) =>
      json(res, 403, { message: "Resource not accessible by integration" }, { "x-ratelimit-remaining": "4999" });
    const error = await failure(
      github().putFile({ owner: "acme", repo: "web", path: "a.md", branch: "main", message: "m", contentBase64: "" }),
    );
    expect(error).toMatchObject({ status: 403, kind: "http" });
    expect(errorKind(error)).toBe("http");
  });

  it("a 403 secondary rate limit with Retry-After is a rate limit", async () => {
    handler = (_req, res) =>
      json(res, 403, { message: "You have exceeded a secondary rate limit" }, { "retry-after": "60" });
    const error = await failure(getRepo());
    expect(error).toMatchObject({ status: 429, kind: "rate_limited" });
    expect(error.message).toBe("GitHub rate limit: You have exceeded a secondary rate limit");
    expect(errorKind(error)).toBe("rate_limited");
  });

  it.todo(
    "a 403 secondary rate limit with neither Retry-After nor x-ratelimit-remaining: 0 is a rate limit - " +
      "GitHub documents this case (wait a minute), but errorFromResponse only reads the headers, so it stays a 403",
  );

  it.todo(
    "a 429 exposes its Retry-After seconds - GitHubApiError has no field for it, so the gateway cannot say when to retry",
  );
});

describe("other statuses keep GitHub's status and message", () => {
  it.each([
    [404, "Not Found"],
    [409, "a.md does not match 0123abc"],
    [422, "A pull request already exists for acme:feature/x."],
    [500, "Server Error"],
    [503, "Service Unavailable"],
  ])("%i", async (status, message) => {
    handler = (_req, res) => json(res, status, { message, documentation_url: "https://docs.github.com" });
    const error = await failure(getRepo());
    expect(error).toMatchObject({ status, kind: "http", message });
    expect(errorKind(error)).toBe("http");
  });

  it("a branch delete GitHub refuses (422) is an error, not a silent success", async () => {
    handler = (_req, res) => json(res, 422, { message: "Reference does not exist" });
    expect(await failure(github().deleteBranch({ owner: "acme", repo: "web", branch: "gone" }))).toMatchObject({
      status: 422,
      message: "Reference does not exist",
    });
  });

  it("an error body without a string message falls back to the status text", async () => {
    handler = (_req, res) => {
      res.writeHead(500, "Internal Server Error", { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: { nested: "x" } }));
    };
    expect(await failure(getRepo())).toMatchObject({ status: 500, message: "Internal Server Error" });

    handler = (_req, res) => res.writeHead(404, "Not Found").end();
    expect(await failure(getRepo())).toMatchObject({ status: 404, message: "Not Found" });
  });
});

describe("success bodies GitHub would not send", () => {
  it("a repository without a default branch is a 502, so no branch fact is computed from it", async () => {
    handler = (_req, res) => json(res, 200, { name: "web", full_name: "acme/web", owner: { login: "acme" } });
    expect(await failure(getRepo())).toMatchObject({ status: 502, kind: "network" });
  });

  it("an empty 200 where JSON was expected is a 502", async () => {
    handler = (_req, res) => res.writeHead(200).end();
    expect(await failure(getRepo())).toMatchObject({ status: 502, kind: "network" });
  });
});
