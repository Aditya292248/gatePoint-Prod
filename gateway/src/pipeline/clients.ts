/**
 * Picks the upstream client a connector action runs against, per CONNECTOR_MODE:
 * - real: Gmail's REST API with an access token from the user's vaulted Google credential;
 * - fake: an in-memory demo mailbox per connection (FakeGmailClient seeded with demoMailbox()).
 */
import { demoMailbox, FakeGmailClient, type GmailClient } from "@gatepoint/connectors";

import { getConfig } from "../config";
import { forgetGoogleAccessToken, getGoogleAccessToken } from "../connections/google";
import type { Logger } from "../lib/logger";
import { createGmailRestClient } from "./gmailRestClient";

export interface ConnectionRef {
  tenantId: string;
  connectionId: string;
}

/** Builds the Gmail client for one call on behalf of one connection. */
export type GmailClientFactory = (ref: ConnectionRef, log: Logger) => GmailClient;

/** The real client: Gmail REST, tokens from getGoogleAccessToken (cached in memory, never logged). */
export function realGmailClientFactory(baseUrl: string = getConfig().connectors.gmailApiUrl): GmailClientFactory {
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

/** The factory for the configured CONNECTOR_MODE. */
export function defaultGmailClientFactory(): GmailClientFactory {
  return getConfig().connectors.mode === "fake" ? fakeGmailClientFactory : realGmailClientFactory();
}
