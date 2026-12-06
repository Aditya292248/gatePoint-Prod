// GitHub's registration without a database: its error mapping and the one retry after a 401. The real
// client against a local GitHub stand-in is covered in connections/github.db.test.ts.
import { FakeGitHubClient, GitHubApiError, type GitHubClient } from "@gatepoint/connectors";
import { describe, expect, it, vi } from "vitest";

import { GitHubConnectionError } from "../../connections/github";
import { githubUpstreamFailure, retryOnceOnUnauthorized } from "./github";

describe("GitHub's upstream error mapping", () => {
  it("a broken connection needs a reconnect; a token GitHub cannot issue right now is unavailable", () => {
    for (const code of ["connection_not_found", "connection_inactive", "credential_missing", "bad_refresh_token"]) {
      expect(githubUpstreamFailure(new GitHubConnectionError(code as never, "x")), code).toMatchObject({
        code: "connection_required",
      });
    }
    for (const code of ["not_configured", "fake_mode", "token_refresh_failed"]) {
      expect(githubUpstreamFailure(new GitHubConnectionError(code as never, "x")), code).toMatchObject({
        code: "upstream_unavailable",
      });
    }
  });

  it("maps GitHub API errors by kind, and a 401 that survived the retry to connection_required", () => {
    expect(githubUpstreamFailure(new GitHubApiError(504, "slow", "timeout"))).toEqual({
      code: "upstream_timeout",
      message: "slow",
    });
    expect(githubUpstreamFailure(new GitHubApiError(404, "Not Found"))).toEqual({
      code: "upstream_error",
      message: "Not Found",
    });
    expect(githubUpstreamFailure(new GitHubApiError(429, "rate limit", "rate_limited"))).toMatchObject({
      code: "upstream_error",
    });
    expect(githubUpstreamFailure(new GitHubApiError(502, "unreachable", "network"))).toMatchObject({
      code: "upstream_error",
    });
    expect(githubUpstreamFailure(new GitHubApiError(401, "Bad credentials"))).toMatchObject({
      code: "connection_required",
    });
  });

  it("leaves anything else to the pipeline (internal_error)", () => {
    expect(githubUpstreamFailure(new Error("boom"))).toBeUndefined();
  });
});

describe("retryOnceOnUnauthorized", () => {
  const repo = { owner: "acme", repo: "web" };

  function failing(errors: unknown[]): GitHubClient {
    const client = new FakeGitHubClient({
      repos: [{ owner: "acme", name: "web", visibility: "private", defaultBranch: "main", branches: { main: {} } }],
    });
    const getRepo = client.getRepo.bind(client);
    vi.spyOn(client, "getRepo").mockImplementation(async (ref) => {
      const error = errors.shift();
      if (error) throw error;
      return getRepo(ref);
    });
    return client;
  }

  it("retries once after a 401, after asking for a fresh token", async () => {
    const inner = failing([new GitHubApiError(401, "Bad credentials")]);
    const onUnauthorized = vi.fn();

    await expect(retryOnceOnUnauthorized(inner, onUnauthorized).getRepo(repo)).resolves.toMatchObject({
      fullName: "acme/web",
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(inner.getRepo).toHaveBeenCalledTimes(2);
  });

  it("gives up after the second 401", async () => {
    const inner = failing([new GitHubApiError(401, "a"), new GitHubApiError(401, "b")]);

    await expect(retryOnceOnUnauthorized(inner, () => undefined).getRepo(repo)).rejects.toMatchObject({
      status: 401,
      message: "b",
    });
    expect(inner.getRepo).toHaveBeenCalledTimes(2);
  });

  it("never repeats a call that failed any other way (a write may have happened)", async () => {
    for (const error of [
      new GitHubApiError(504, "slow", "timeout"),
      new GitHubApiError(403, "Forbidden"),
      new Error("x"),
    ]) {
      const inner = failing([error]);
      const onUnauthorized = vi.fn();
      await expect(retryOnceOnUnauthorized(inner, onUnauthorized).getRepo(repo)).rejects.toBe(error);
      expect(inner.getRepo).toHaveBeenCalledTimes(1);
      expect(onUnauthorized).not.toHaveBeenCalled();
    }
  });
});
