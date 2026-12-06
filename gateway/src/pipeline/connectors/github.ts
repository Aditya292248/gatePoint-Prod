/**
 * GitHub's registration, and the clients its actions run against per CONNECTOR_MODE:
 * - real: GitHub's REST API with the user's GitHub App access token (connections/github.ts);
 * - fake: in-memory demo repositories per connection (FakeGitHubClient seeded with demoRepos()).
 */
import {
  createGitHubClient,
  demoRepos,
  FakeGitHubClient,
  GitHubApiError,
  githubConnector,
  type GitHubClient,
} from "@gatepoint/connectors";

import { providerConfig } from "../../providers/credentials";
import { getGitHubAccessToken, GitHubConnectionError } from "../../connections/github";
import { defineConnector, type ClientFactory, type ConnectionRef, type UpstreamFailure } from "../connectorRegistry";

export type GitHubClientFactory = ClientFactory<GitHubClient>;

/**
 * `client` with every method retried once after a 401: GitHub refused the token before doing
 * anything, so even a commit is safe to repeat. `onUnauthorized` makes the next token a fresh one.
 */
export function retryOnceOnUnauthorized(client: GitHubClient, onUnauthorized: () => void): GitHubClient {
  const retrying =
    <A extends unknown[], R>(method: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await method(...args);
      } catch (error) {
        if (!(error instanceof GitHubApiError && error.status === 401)) throw error;
        onUnauthorized();
        return method(...args);
      }
    };
  return {
    listRepos: retrying((params) => client.listRepos(params)),
    getRepo: retrying((params) => client.getRepo(params)),
    getFile: retrying((params) => client.getFile(params)),
    searchIssues: retrying((params) => client.searchIssues(params)),
    createIssue: retrying((params) => client.createIssue(params)),
    createIssueComment: retrying((params) => client.createIssueComment(params)),
    createPullRequest: retrying((params) => client.createPullRequest(params)),
    putFile: retrying((params) => client.putFile(params)),
    deleteBranch: retrying((params) => client.deleteBranch(params)),
  };
}

/** The real client: GitHub REST, tokens from getGitHubAccessToken (cached in memory, never logged). */
export function realGitHubClientFactory(baseUrl?: string): GitHubClientFactory {
  return (ref, log) => {
    let lastToken: string | undefined;
    let rejected: string | undefined;
    const rest = createGitHubClient({
      baseUrl: baseUrl ?? providerConfig("github")?.apiUrl,
      async getAccessToken() {
        const { accessToken } = await getGitHubAccessToken(ref, {
          log,
          ...(rejected === undefined ? {} : { rejectedAccessToken: rejected }),
        });
        rejected = undefined;
        lastToken = accessToken;
        return accessToken;
      },
    });
    return retryOnceOnUnauthorized(rest, () => {
      rejected = lastToken;
    });
  };
}

// One set of demo repositories per connection, for the life of the process.
const fakeRepos = new Map<string, FakeGitHubClient>();

const fakeKey = (ref: ConnectionRef) => `${ref.tenantId}|${ref.connectionId}`;

/** The fake repositories behind a connection in CONNECTOR_MODE=fake (created on first use). */
export function fakeGitHubClientFor(ref: ConnectionRef): FakeGitHubClient {
  const key = fakeKey(ref);
  let client = fakeRepos.get(key);
  if (!client) {
    client = new FakeGitHubClient({ repos: demoRepos() });
    fakeRepos.set(key, client);
  }
  return client;
}

/** A connection's fake repositories if they exist, without creating them. */
export function existingFakeGitHubClient(ref: ConnectionRef): FakeGitHubClient | undefined {
  return fakeRepos.get(fakeKey(ref));
}

/** Forgets every connection's fake repositories (tests). */
export function resetFakeGitHubRepos(): void {
  fakeRepos.clear();
}

export const fakeGitHubClientFactory: GitHubClientFactory = (ref) => fakeGitHubClientFor(ref);

// A token error that means the connection itself is broken: only reconnecting fixes it.
const BROKEN_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "connection_not_found",
  "connection_inactive",
  "credential_missing",
  "bad_refresh_token",
]);

export function githubUpstreamFailure(error: unknown): UpstreamFailure | undefined {
  if (error instanceof GitHubConnectionError) {
    const message = `${error.message} (${error.code})`;
    return BROKEN_CONNECTION_CODES.has(error.code)
      ? { code: "connection_required", message }
      : { code: "upstream_unavailable", message };
  }
  if (error instanceof GitHubApiError) {
    if (error.kind === "timeout") return { code: "upstream_timeout", message: error.message };
    // Still 401 with a refreshed token: GitHub no longer accepts this connection.
    if (error.status === 401) {
      return { code: "connection_required", message: "GitHub rejected the connection's token; reconnect GitHub." };
    }
    return { code: "upstream_error", message: error.message };
  }
  return undefined;
}

export const githubRegistration = defineConnector<GitHubClient>({
  manifest: githubConnector,
  provider: "github",
  // Read at call time, so GITHUB_API_URL is whatever the config says when the call runs.
  realClient: (ref, log) => realGitHubClientFactory()(ref, log),
  fakeClient: fakeGitHubClientFactory,
  upstreamFailure: githubUpstreamFailure,
});
