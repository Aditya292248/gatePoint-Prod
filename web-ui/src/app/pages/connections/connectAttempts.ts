// What the Connect recovery (./connectRecovery.tsx) needs that is not a component: this person's
// connect attempts that never came back (GET /v1/dashboard/connect-attempts), when an instance admin's
// Connect stops at the pre-flight, and the gate every Connect link of the page goes through.
import type React from 'react';
import { createContext, useContext } from 'react';
import { GatewayError, gatewayRequest } from '../../data/api';
import type { Tool } from '../../data/types';
import type { ProviderSettings } from './providerSettings';

export interface UnfinishedAttempt {
  /** The provider id ("google"). */
  provider: string;
  /** The tool the attempt was for, or the provider's id for all of its tools. */
  connectorId: string;
  startedAt: string;
}

/** How long the Connections page waits for the attempts before it shows without them. */
export const UNFINISHED_ATTEMPTS_TIMEOUT_MS = 4000;

/**
 * This person's connect attempts that never came back from the provider; empty on an older gateway,
 * and after UNFINISHED_ATTEMPTS_TIMEOUT_MS, so a slow answer never holds up the page (the banner is
 * advice, nothing depends on it).
 */
export function fetchUnfinishedAttempts(): Promise<UnfinishedAttempt[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<UnfinishedAttempt[]>((resolve) => {
    timer = setTimeout(() => resolve([]), UNFINISHED_ATTEMPTS_TIMEOUT_MS);
  });
  return Promise.race([requestUnfinishedAttempts(), timeout]).finally(() => clearTimeout(timer));
}

async function requestUnfinishedAttempts(): Promise<UnfinishedAttempt[]> {
  try {
    const body = await gatewayRequest<{
      unfinished: Array<{ provider: string; connector_id: string; started_at: string }>;
    }>('/v1/dashboard/connect-attempts');
    return body.unfinished.map((attempt) => ({
      provider: attempt.provider,
      connectorId: attempt.connector_id,
      startedAt: attempt.started_at,
    }));
  } catch (error) {
    if (error instanceof GatewayError && [401, 403, 404].includes(error.status)) return [];
    throw error;
  }
}

/**
 * Whether an instance admin's Connect should stop at the pre-flight first: the provider is set up
 * here, and connecting through it has not worked since its setup was saved, or its last attempt
 * (theirs or anyone's) never came back. A gateway that does not report connect status gets no
 * pre-flight unless this person has an attempt that never came back.
 */
export function needsPreflight(
  setting: ProviderSettings | undefined,
  unfinished: UnfinishedAttempt | undefined,
): boolean {
  if (!setting?.configured) return false;
  if (unfinished) return true;
  return !!setting.connect && (!setting.connect.connected || !!setting.connect.lastAttemptUnfinishedAt);
}

/** Connect, through the pre-flight when it is needed: an onClick for the link that starts connecting. */
export type ConnectGate = (tool: Tool, href: string) => ((event: React.MouseEvent) => void) | undefined;

const ConnectGateContext = createContext<ConnectGate>(() => undefined);

export const ConnectGateProvider = ConnectGateContext.Provider;

/** The onClick for a Connect link of `tool`: undefined when the link should just be followed. */
export const useConnectGate = (): ConnectGate => useContext(ConnectGateContext);
