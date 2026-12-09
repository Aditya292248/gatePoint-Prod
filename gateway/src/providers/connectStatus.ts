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

/**
 * Attempts older than this are not reported: the person has long moved on. On a busy instance the
 * expired-state sweep (lib/stateSweep.ts) removes rows sooner, so this is an upper bound.
 */
export const UNFINISHED_ATTEMPT_WINDOW_MS = 24 * 60 * 60 * 1000;

type StatusDb = Pick<PrismaClient, "connection" | "oAuthState" | "slackInstallation" | "providerSetting">;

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
 * When the provider's dashboard setup was last saved, by provider (none for one the environment sets).
 * Connects and attempts from before then went through other credentials, so they say nothing about the
 * current setup.
 */
async function setupSavedAt(db: Pick<PrismaClient, "providerSetting">): Promise<Map<string, number>> {
  const rows = await db.providerSetting.findMany({ select: { provider: true, updatedAt: true } });
  return new Map(rows.map((row) => [row.provider, row.updatedAt.getTime()]));
}

/**
 * When the provider's callback last worked under its current setup, instance-wide: the newest connect
 * (or reconnect) since the setup was saved, whatever became of the connection since (disconnected or
 * revoked, the callback still worked). Connection.connectedAt, not updatedAt, which every tool call
 * moves. A provider whose app is installed rather than connected (Slack's approvals app) counts its
 * installs.
 */
async function lastSuccess(db: StatusDb, provider: string, savedAt: number): Promise<Date | null> {
  const connection = await db.connection.findFirst({
    where: {
      connectorId: { in: connectionKeysOf(provider) },
      connectedAt: { gt: new Date(savedAt) },
    },
    orderBy: { connectedAt: "desc" },
    select: { connectedAt: true },
  });
  if (connection) return connection.connectedAt;
  if (provider === "slack") {
    const install = await db.slackInstallation.findFirst({
      where: { updatedAt: { gt: new Date(savedAt) } },
      orderBy: { updatedAt: "desc" },
      select: { updatedAt: true },
    });
    return install?.updatedAt ?? null;
  }
  return null;
}

export interface ProviderConnectStatus {
  /** Someone has connected (or installed) through this provider's app since its setup was saved, so its callback works. */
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
  const savedAt = (await setupSavedAt(db)).get(provider) ?? 0;
  const success = await lastSuccess(db, provider, savedAt);
  const since = new Date(Math.max(success?.getTime() ?? 0, savedAt, now - UNFINISHED_ATTEMPT_WINDOW_MS));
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
 * the window, after the provider's setup was last saved (an attempt through credentials since edited
 * says nothing about the fix), and after their own newest connect of that provider (so an attempt
 * abandoned before a later successful one is not reported).
 */
export async function unfinishedConnectAttempts(
  db: Pick<PrismaClient, "connection" | "oAuthState" | "providerSetting">,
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
  const [connections, savedAt] = await Promise.all([
    db.connection.findMany({
      where: { tenantId: who.tenantId, userId: who.userId },
      select: { connectorId: true, connectedAt: true },
    }),
    setupSavedAt(db),
  ]);
  // Per provider, the newest moment an attempt has to beat: the person's last connect or the last save.
  const after = new Map<string, number>(savedAt);
  for (const connection of connections) {
    const provider = providerOfConnectionKey(connection.connectorId);
    after.set(provider, Math.max(after.get(provider) ?? 0, connection.connectedAt.getTime()));
  }
  const attempts = new Map<string, UnfinishedAttempt>();
  for (const state of states) {
    const provider = providerOfStateKey(state.connectorId);
    if (attempts.has(provider)) continue;
    if (state.createdAt.getTime() <= (after.get(provider) ?? 0)) continue;
    attempts.set(provider, { provider, connectorId: state.connectorId, startedAt: state.createdAt });
  }
  return [...attempts.values()];
}
