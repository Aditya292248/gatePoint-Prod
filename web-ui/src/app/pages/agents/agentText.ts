// Plain words for an agent on /agents: what kind of client it is and whether it has access.
import type { StatusTone } from '../../ui/kit';
import type { AgentRow, AgentType, Grant } from './api';

export const grantLabel = (grant: Grant) => (grant.tokenPrefix ? `Token gp_agt_${grant.tokenPrefix}…` : 'App sign-in');

/** OAuth apps (ChatGPT, Claude) sign in; token agents send a header token. */
export const clientTypeLabel = (type: AgentType) => (type === 'oauth' ? 'AI app (OAuth)' : 'Token');

/** Active with a live grant, No access with none, Unknown when the grants could not be loaded. */
export function accessStatus(agent: AgentRow): { tone: StatusTone; label: string } {
  if (agent.grants === null) return { tone: 'neutral', label: 'Unknown' };
  return agent.grants.length > 0 ? { tone: 'done', label: 'Active' } : { tone: 'neutral', label: 'No access' };
}
