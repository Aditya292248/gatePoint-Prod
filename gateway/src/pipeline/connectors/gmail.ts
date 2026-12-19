/**
 * Gmail's registration, and the clients its actions run against per CONNECTOR_MODE:
 * - real: Gmail's REST API with an access token from the user's vaulted Google credential;
 * - fake: an in-memory demo mailbox per connection (FakeGmailClient seeded with demoMailbox()).
 */
import { demoMailbox, FakeGmailClient, GmailApiError, gmailConnector, type GmailClient } from "@gatepoint/connectors";

import { getConfig } from "../../config";
import { forgetGoogleAccessToken, getGoogleAccessToken, GoogleConnectionError } from "../../connections/google";
import { defineConnector, type ClientFactory, type ConnectionRef, type UpstreamFailure } from "../connectorRegistry";
import { createGmailRestClient, GmailTimeoutError } from "../gmailRestClient";

export type GmailClientFactory = ClientFactory<GmailClient>;

/** The real client: Gmail REST, tokens from getGoogleAccessToken (cached in memory, never logged). */
function realGmailClientFactory(baseUrl: string = getConfig().connectors.gmailApiUrl): GmailClientFactory {
  return (ref, log) =>
    createGmailRestClient({
      baseUrl,
      async getAccessToken({ forceRefresh }) {
        if (forceRefresh) {
          forgetGoogleAccessToken(ref.connectionId);
        }
        const { accessToken } = await getGoogleAccessToken(ref, { log });
        return accessToken;
      },
    });
}

// One demo mailbox per connection, for the life of the process.
const fakeMailboxes = new Map<string, FakeGmailClient>();

/** The fake mailbox behind a connection in CONNECTOR_MODE=fake (created on first use). */
export function fakeGmailClientFor(ref: ConnectionRef): FakeGmailClient {
  const key = `${ref.tenantId}|${ref.connectionId}`;
  let client = fakeMailboxes.get(key);
  if (!client) {
    client = new FakeGmailClient();
    client.seed(demoMailbox());
    fakeMailboxes.set(key, client);
  }
  return client;
}

/** The ids of the messages a connection's fake mailbox has sent, without creating the mailbox. */
export function fakeSentMessageIds(ref: ConnectionRef): string[] {
  return (fakeMailboxes.get(`${ref.tenantId}|${ref.connectionId}`)?.sent ?? []).map((message) => message.id);
}

/** Forgets every fake mailbox (tests). */
export function resetFakeMailboxes(): void {
  fakeMailboxes.clear();
}

export const fakeGmailClientFactory: GmailClientFactory = (ref) => fakeGmailClientFor(ref);

// A Google token error that means the connection itself is broken: only reconnecting fixes it.
const BROKEN_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "invalid_grant",
  "credential_missing",
  "connection_inactive",
  "connection_not_found",
]);

export function gmailUpstreamFailure(error: unknown): UpstreamFailure | undefined {
  if (error instanceof GoogleConnectionError) {
    const message = `${error.message} (${error.code})`;
    return BROKEN_CONNECTION_CODES.has(error.code)
      ? { code: "connection_required", message }
      : { code: "upstream_unavailable", message };
  }
  if (error instanceof GmailTimeoutError) {
    return { code: "upstream_timeout", message: error.message };
  }
  if (error instanceof GmailApiError) {
    // Still 401 after the REST client refreshed the token: Google no longer accepts this connection.
    if (error.status === 401) {
      return { code: "connection_required", message: "Gmail rejected the connection's token; reconnect Google." };
    }
    return { code: "upstream_error", message: error.message };
  }
  return undefined;
}

export const gmailRegistration = defineConnector<GmailClient>({
  manifest: gmailConnector,
  provider: "google",
  // Read at call time, so GMAIL_API_URL is whatever the config says when the call runs.
  realClient: (ref, log) => realGmailClientFactory()(ref, log),
  fakeClient: fakeGmailClientFactory,
  upstreamFailure: gmailUpstreamFailure,
});
