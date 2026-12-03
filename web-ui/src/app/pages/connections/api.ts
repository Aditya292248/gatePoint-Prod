// GET /v1/dashboard/connections and DELETE /v1/dashboard/connections/:connectionId. The list never
// holds tokens: those are only in the gateway's vault.
import { GatewayError, gatewayRequest } from '../../data/api';

export type ConnectionStatus = 'ACTIVE' | 'ERROR' | 'REVOKED';

interface WireConnection {
  id: string;
  /** The provider ("google"); older gateways sent the connector id here. */
  connector_id: string;
  provider?: string;
  /** The connectors whose actions this connection grants; older gateways leave it out. */
  connector_ids?: string[];
  user_id: string;
  user_email: string;
  external_email: string;
  granted_scopes: string[];
  status: ConnectionStatus;
  last_error: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface Connection {
  id: string;
  /** Whose account this is, e.g. "google": one Google account can serve Gmail and Calendar. */
  provider: string;
  /** The tools this connection serves, e.g. ["gmail", "calendar"]. */
  connectorIds: string[];
  ownerEmail: string;
  accountEmail: string;
  scopes: string[];
  status: ConnectionStatus;
  /** The provider's error code when status is ERROR, e.g. invalid_grant. */
  lastError: string | null;
  lastUsedAt: string | null;
}

/** The workspace's live connections, newest first. Disconnected (REVOKED) ones are left out. */
export async function fetchConnections(): Promise<Connection[]> {
  const body = await gatewayRequest<{ connections: WireConnection[] }>('/v1/dashboard/connections');
  return body.connections
    .filter((connection) => connection.status !== 'REVOKED')
    .map((connection) => ({
      id: connection.id,
      provider: connection.provider ?? connection.connector_id,
      connectorIds: connection.connector_ids ?? [connection.connector_id],
      ownerEmail: connection.user_email,
      accountEmail: connection.external_email,
      scopes: connection.granted_scopes,
      status: connection.status,
      lastError: connection.last_error,
      lastUsedAt: connection.last_used_at,
    }));
}

/**
 * Disconnects: the gateway revokes the refresh token at Google and deletes it from its vault.
 * `upstreamRevoked` is false when Google could not be reached or did not confirm; the account is
 * still disconnected here, but the person may want to remove Gatepoint in their Google settings too.
 */
export async function disconnectConnection(connectionId: string): Promise<{ upstreamRevoked: boolean }> {
  try {
    const body = await gatewayRequest<{ upstream_revoked?: boolean }>(
      `/v1/dashboard/connections/${encodeURIComponent(connectionId)}`,
      { method: 'DELETE' },
    );
    return { upstreamRevoked: body.upstream_revoked !== false };
  } catch (error) {
    if (error instanceof GatewayError && error.code === 'insufficient_role') {
      throw new GatewayError(
        error.status,
        error.code,
        'Only the person who connected this account, or a workspace admin, can disconnect it.',
      );
    }
    throw error;
  }
}
