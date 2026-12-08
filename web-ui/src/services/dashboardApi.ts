import { API_BASE_URL } from '../config';
import { csrfHeaders, hasPortalSession } from '../utils/adminToken';
import { REMOVED_FROM_WORKSPACE } from '../app/data/api';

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
      const body = await response.json().catch(() => null);
      throw new Error(
        body?.error?.code === 'not_a_member'
          ? REMOVED_FROM_WORKSPACE
          : 'Your session has expired. Please log in again.',
      );
    }
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  const data = await response.json();
  return data as T;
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
  /** One entry per connector the gateway runs: whether this user has an ACTIVE account for it. */
  connectors?: Array<{ connector_id: string; name: string; connected: boolean }>;
  /**
   * An MCP client (ChatGPT, Claude, Claude Code) has used a grant of this user's. `name` is the most
   * recently used one's ("Claude"); older gateways leave it out.
   */
  client: { connected: boolean; name?: string };
};

export const dashboardApi = {
  getOnboarding: async (): Promise<OnboardingState> => {
    return apiRequest<OnboardingState>('/v1/dashboard/onboarding');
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
