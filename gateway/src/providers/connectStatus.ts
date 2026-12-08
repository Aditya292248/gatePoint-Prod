// Whether a provider's OAuth setup has been shown to work, and whether a connect attempt is stuck.
//
// Gatepoint cannot read a provider's app settings, so a callback URL that is not registered there
// (Google's redirect_uri_mismatch, GitHub's "redirect_uri is not associated with this application")
// shows only on the provider's own page, and the browser never comes back. What the gateway can see is
// the trace that leaves: Connect's /start stores a one-time OAuthState row and the callback deletes it,
// whatever the outcome (connected, refused, error). So a row that is still there once the person is
// back on Gatepoint is an attempt that never reached the callback. These are read for any provider in
// the connect registry, with nothing provider-specific beyond how its successes are stored.
import type { PrismaClient } from "@prisma/client";

import { connectionKeysOf, providerOfConnectionKey } from "../connections/keys";
import { connectorRegistry } from "../pipeline/connectors";

/** Attempts older than this are not reported: the person has long moved on. */
export const UNFINISHED_ATTEMPT_WINDOW_MS = 24 * 60 * 60 * 1000;

type StatusDb = Pick<PrismaClient, "connection" | "oAuthState" | "slackInstallation">;

/** The provider an OAuthState row was started for: it stores a connector id, or the provider's own. */
export function providerOfStateKey(key: string): string {
  return connectorRegistry.providerOf(key) ?? providerOfConnectionKey(key);
}

/** Every OAuthState.connectorId a provider's attempts may carry: its id and its connectors' ids. */
function stateKeysOf(provider: string): string[] {
  return [
    ...connectionKeysOf(provider),
    ...connectorRegistry.connectorsOf(provider).map((connector) => connector.manifest.id),
  ];
}

/**
 * When the provider's callback last worked, instance-wide: the newest connection of the provider. A
 * provider whose app is installed rather than connected (Slack's approvals app) counts its installs.
 */
async function lastSuccess(db: StatusDb, provider: string): Promise<Date | null> {
  const connection = await db.connection.findFirst({
    where: { connectorId: { in: connectionKeysOf(provider) } },
    orderBy: { updatedAt: "desc" },
    select: { updatedAt: true },
  });
  if (connection) return connection.updatedAt;
  if (provider === "slack") {
    const install = await db.slackInstallation.findFirst({
      orderBy: { updatedAt: "desc" },
      select: { updatedAt: true },
    });
    return install?.updatedAt ?? null;
  }
  return null;
}

export interface ProviderConnectStatus {
  /** Someone has connected (or installed) through this provider's app, so its callback works. */
  connected: boolean;
  /** When the newest attempt that never reached the callback started, if it is newer than the last success. */
  lastAttemptUnfinishedAt: Date | null;
}

/** The provider's connect status across the instance, for Gateway setup. */
export async function providerConnectStatus(
  db: StatusDb,
  provider: string,
  now: number = Date.now(),
): Promise<ProviderConnectStatus> {
  const success = await lastSuccess(db, provider);
  const since = new Date(Math.max(success?.getTime() ?? 0, now - UNFINISHED_ATTEMPT_WINDOW_MS));
  const attempt = await db.oAuthState.findFirst({
    where: { connectorId: { in: stateKeysOf(provider) }, createdAt: { gt: since } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  return { connected: success !== null, lastAttemptUnfinishedAt: attempt?.createdAt ?? null };
}

export interface UnfinishedAttempt {
  provider: string;
  /** The connector the attempt was for, or the provider's id for "every connector it serves". */
  connectorId: string;
  startedAt: Date;
}

/**
 * One person's connect attempts that never reached the callback, newest per provider: started within
 * the window and after their own newest connection of that provider (so an attempt abandoned before a
 * later successful one is not reported).
 */
export async function unfinishedConnectAttempts(
  db: Pick<PrismaClient, "connection" | "oAuthState">,
  who: { tenantId: string; userId: string },
  now: number = Date.now(),
): Promise<UnfinishedAttempt[]> {
  const states = await db.oAuthState.findMany({
    where: {
      tenantId: who.tenantId,
      userId: who.userId,
      createdAt: { gt: new Date(now - UNFINISHED_ATTEMPT_WINDOW_MS) },
    },
    orderBy: { createdAt: "desc" },
    select: { connectorId: true, createdAt: true },
  });
  if (!states.length) return [];
  const connections = await db.connection.findMany({
    where: { tenantId: who.tenantId, userId: who.userId },
    select: { connectorId: true, updatedAt: true },
  });
  const lastConnected = new Map<string, number>();
  for (const connection of connections) {
    const provider = providerOfConnectionKey(connection.connectorId);
    lastConnected.set(provider, Math.max(lastConnected.get(provider) ?? 0, connection.updatedAt.getTime()));
  }
  const attempts = new Map<string, UnfinishedAttempt>();
  for (const state of states) {
    const provider = providerOfStateKey(state.connectorId);
    if (attempts.has(provider)) continue;
    if (state.createdAt.getTime() <= (lastConnected.get(provider) ?? 0)) continue;
    attempts.set(provider, { provider, connectorId: state.connectorId, startedAt: state.createdAt });
  }
  return [...attempts.values()];
}
