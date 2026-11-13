import { API_BASE_URL } from '../config';
import { csrfHeaders, hasPortalSession } from '../utils/adminToken';

const apiRequest = async <T = any>(endpoint: string, options: RequestInit = {}): Promise<T> => {
  if (!hasPortalSession()) {
    throw new Error('You are not signed in. Please log in to continue.');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...csrfHeaders(options.method),
      ...options.headers,
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Your session has expired. Please log in again.');
    }
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  return data as T;
};

export interface DashboardSummaryResponse {
  activitySummary: string;
  approvalSummary: string;
  unreadCount: number;
  pendingCount: number;
  unreadAgents: number;
  pendingAgents: number;
  tenantId?: string | null;
  tenantName?: string | null;
}

export type DashboardAgent = {
  id: string;
  name: string;
  status: string;
  pendingCount: number;
  color: string;
  tenantId: string;
  createdAt: string;
  registeredAt: string | null;
};

export type TenantMetadataResponse = {
  tenant: {
    id: string;
    name: string;
  };
};

export type PersonalAccessTokenMetadata = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export type IssuePersonalAccessTokenResponse = {
  personal_access_token: string;
  prefix: string;
  name: string;
  scopes: string[];
  expires_at: string;
};

/** GET /v1/dashboard/onboarding: the signed-in user's first-run state. */
export type OnboardingState = {
  /** The gateway's /mcp URL, as in its OAuth protected-resource metadata. */
  mcp_url: string;
  gmail: { connected: boolean; email: string | null; can_connect: boolean };
  /** An MCP client (ChatGPT, Claude, Claude Code) holds a live grant for this user. */
  client: { connected: boolean };
};

export const dashboardApi = {
  getOnboarding: async (): Promise<OnboardingState> => {
    return apiRequest<OnboardingState>('/v1/dashboard/onboarding');
  },

  // Fetch all agents
  getAgents: async (): Promise<{ agents: DashboardAgent[] }> => {
    return apiRequest('/v1/dashboard/agents');
  },

  // Create a new agent in the current tenant
  createAgent: async (payload: { name?: string } = {}): Promise<{ agent: DashboardAgent }> => {
    return apiRequest('/v1/dashboard/agents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteAgent: async (agentId: string): Promise<{ deleted: boolean; deleted_at?: string }> => {
    return apiRequest(`/v1/dashboard/agents/${agentId}`, {
      method: 'DELETE',
    });
  },

  // Fetch tool calls for a specific agent
  getAgentToolCalls: async (agentId: string) => {
    return apiRequest(`/v1/dashboard/agents/${agentId}/tool-calls`);
  },

  // Fetch dashboard summary
  getDashboardSummary: async (): Promise<DashboardSummaryResponse> => {
    return apiRequest<DashboardSummaryResponse>('/v1/dashboard/summary');
  },

  getTenantMetadata: async (): Promise<TenantMetadataResponse> => {
    return apiRequest('/v1/dashboard/tenant');
  },

  listPersonalAccessTokens: async (): Promise<{ tokens: PersonalAccessTokenMetadata[] }> => {
    return apiRequest('/v1/dashboard/personal-access-tokens');
  },

  createPersonalAccessToken: async (
    payload: { label?: string; expires_in_minutes?: number } = {},
  ): Promise<IssuePersonalAccessTokenResponse> => {
    return apiRequest('/v1/dashboard/personal-access-tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  revokePersonalAccessToken: async (tokenId: string): Promise<{ revoked: boolean; revoked_at?: string | null }> => {
    return apiRequest(`/v1/dashboard/personal-access-tokens/${tokenId}/revoke`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
};
