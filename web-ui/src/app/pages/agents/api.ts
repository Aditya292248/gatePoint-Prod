// The Agents page's calls: GET /v1/dashboard/agents, POST /v1/dashboard/agents (workspace admins),
// DELETE /v1/dashboard/agents/:agentId (workspace admins), and an agent's grants under
// /v1/dashboard/agents/:agentId/grants (list, create, revoke).
import { GatewayError, gatewayRequest } from '../../data/api';
import { fetchWorkspaceAccess } from '../../data/workspace';

export type AgentType = 'oauth' | 'token';

/** One person's access for an agent: a header token (token_prefix set) or an app sign-in (OAuth). */
export interface Grant {
  id: string;
  tokenPrefix: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AgentRow {
  id: string;
  name: string;
  type: AgentType;
  createdAt: string;
  /** The latest use of any of its grants you can see; null if never. */
  lastUsedAt: string | null;
  /** null when the grants could not be loaded. */
  grants: Grant[] | null;
}

interface WireGrant {
  id: string;
  token_prefix: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

const grantFromWire = (grant: WireGrant): Grant => ({
  id: grant.id,
  tokenPrefix: grant.token_prefix,
  createdAt: grant.created_at,
  lastUsedAt: grant.last_used_at,
});

const grantsPath = (agentId: string) => `/v1/dashboard/agents/${encodeURIComponent(agentId)}/grants`;

/** The agent's live (not revoked) grants. A workspace admin sees everyone's, anyone else their own. */
export async function fetchGrants(agentId: string): Promise<Grant[]> {
  const body = await gatewayRequest<{ grants: WireGrant[] }>(grantsPath(agentId));
  return body.grants.filter((grant) => !grant.revoked_at).map(grantFromWire);
}

const latest = (times: Array<string | null>): string | null =>
  times.reduce<string | null>((best, time) => (time && (!best || time > best) ? time : best), null);

/** Every agent with its grants, newest agent first, plus whether the person is a workspace admin. */
export async function fetchAgents(): Promise<{ agents: AgentRow[]; isAdmin: boolean }> {
  const [list, access] = await Promise.all([
    gatewayRequest<{ agents: Array<{ id: string; name: string; createdAt: string }> }>('/v1/dashboard/agents'),
    fetchWorkspaceAccess(),
  ]);
  const agents = await Promise.all(
    list.agents.map(async (agent): Promise<AgentRow> => {
      // One agent's grants failing should not hide the others.
      const grants = await fetchGrants(agent.id).catch(() => null);
      return {
        id: agent.id,
        name: agent.name,
        type: access.agentKinds[agent.id] === 'MCP_CLIENT' ? 'oauth' : 'token',
        createdAt: agent.createdAt,
        lastUsedAt: latest(grants?.map((grant) => grant.lastUsedAt) ?? []),
        grants,
      };
    }),
  );
  return { agents, isAdmin: access.isAdmin };
}

/** Creates a token agent (POST /v1/dashboard/agents, workspace admins only). */
export async function createAgent(name: string): Promise<{ id: string; name: string }> {
  const trimmed = name.trim();
  const body = await gatewayRequest<{ agent: { id: string; name: string } }>('/v1/dashboard/agents', {
    method: 'POST',
    body: JSON.stringify(trimmed ? { name: trimmed } : {}),
  });
  return { id: body.agent.id, name: body.agent.name };
}

/**
 * Deletes an agent (DELETE /v1/dashboard/agents/:agentId, workspace admins only). The gateway removes
 * its grants and retires its own rules with it.
 */
export async function deleteAgent(agentId: string): Promise<void> {
  await gatewayRequest(`/v1/dashboard/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
}

/** What a new token gives the person, shown once. Only its hash is kept by the gateway. */
export interface NewToken {
  token: string;
  claudeCodeCommand: string;
}

export async function createGrant(agentId: string): Promise<NewToken> {
  const body = await gatewayRequest<{ token: string; claude_code_command: string }>(grantsPath(agentId), {
    method: 'POST',
    body: JSON.stringify({}),
  });
  return { token: body.token, claudeCodeCommand: body.claude_code_command };
}

export async function revokeGrant(agentId: string, grantId: string): Promise<void> {
  try {
    await gatewayRequest(`${grantsPath(agentId)}/${encodeURIComponent(grantId)}`, { method: 'DELETE' });
  } catch (error) {
    // gatewayRequest words a 403 for the rules grid; here it means someone else's grant.
    if (error instanceof GatewayError && error.code === 'insufficient_role') {
      throw new GatewayError(
        error.status,
        error.code,
        'Only the person who made this access, or a workspace admin, can revoke it.',
      );
    }
    throw error;
  }
}
