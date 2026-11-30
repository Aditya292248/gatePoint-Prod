// What the signed-in person may do in the workspace, read from GET /v1/dashboard/rules: its
// can_edit is true for a workspace ADMIN, and its agents carry each one's kind. The gateway still
// checks every action itself; this only decides which buttons the page shows.
import { gatewayRequest, type RulesResponse } from './api';

export type AgentKind = 'SDK' | 'MCP_CLIENT';

export interface WorkspaceAccess {
  isAdmin: boolean;
  /** agent id -> kind. Empty when the rules could not be read. */
  agentKinds: Record<string, AgentKind>;
  /** The tools (connectors) this gateway supports, from its connector manifests. Empty when the rules could not be read. */
  connectors: Array<{ id: string; name: string }>;
}

export async function fetchWorkspaceAccess(): Promise<WorkspaceAccess> {
  try {
    const rules = await gatewayRequest<RulesResponse>('/v1/dashboard/rules');
    const agentKinds: Record<string, AgentKind> = {};
    for (const agent of rules.agents) if (agent.kind) agentKinds[agent.key] = agent.kind;
    return { isAdmin: rules.can_edit, agentKinds, connectors: rules.connectors ?? [] };
  } catch {
    // Show the page without admin buttons rather than not at all.
    return { isAdmin: false, agentKinds: {}, connectors: [] };
  }
}
