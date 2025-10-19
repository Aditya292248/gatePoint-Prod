import { getAdminTokenCookie } from '../utils/adminToken';

const API_BASE_URL = 'http://localhost:3000';

// Get the admin session token from cookies
const getAdminToken = () => {
  return getAdminTokenCookie();
};

const apiRequest = async <T = any>(endpoint: string, options: RequestInit = {}): Promise<T> => {
  const token = getAdminToken();

  if (!token) {
    throw new Error('You are not signed in. Please log in to continue.');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Root-Admin-Token': token,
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

const apiStreamRequest = async (endpoint: string, options: RequestInit = {}) => {
  const token = getAdminToken();

  if (!token) {
    throw new Error('You are not signed in. Please log in to continue.');
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
      'X-Root-Admin-Token': token,
      ...options.headers,
    },
  });

  if (!response.ok) {
    if (response.status === 401) {
      throw new Error('Your session has expired. Please log in again.');
    }
    const errorBody = await response.text();
    throw new Error(
      `API request failed: ${response.status} ${response.statusText}${errorBody ? ` - ${errorBody}` : ''}`,
    );
  }

  return response;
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

export interface PolicyScope {
  tenant_id: string;
  agent_id?: string;
  tool_id?: string;
}

export interface PolicyRuleMatchCondition {
  jsonpath: string;
  operator: string;
  value?: any;
  values?: any[];
}

export interface PolicyRuleRedaction {
  jsonpath: string;
  replacement?: any;
}

export interface PolicyRule {
  id: string;
  description?: string;
  phase: 'request' | 'response' | 'both';
  match: PolicyRuleMatchCondition[];
  effect: 'allow' | 'deny' | 'require_approval' | 'redact';
  reason?: string;
  redactions?: PolicyRuleRedaction[];
}

export interface PolicyDocument {
  policy_id: string;
  schema_version: string;
  name: string;
  description?: string;
  scope: PolicyScope;
  default_effect: 'allow' | 'deny' | 'require_approval';
  rules: PolicyRule[];
  metadata?: Record<string, unknown>;
}

export interface GeneratePolicyRequest {
  description: string;
  scope: PolicyScope;
}

export interface GeneratePolicyResponse {
  success: boolean;
  policy: PolicyDocument;
}

export interface PolicyRecord {
  record_id: string;
  policy_id: string;
  version: number;
  is_enabled: boolean;
  name: string;
  description?: string;
  schema_version: string;
  policy_hash: string;
  scope: PolicyScope;
  created_at: string;
  updated_at: string;
  policy: PolicyDocument;
}

export interface ListPoliciesResponse {
  policies: PolicyRecord[];
}

export interface TestScenario {
  id?: string;
  name: string;
  description: string;
  phase: 'request' | 'response';
  mock_data: {
    args?: any;
    meta?: any;
    http_response?: any;
  };
  expected_effect: 'allow' | 'deny' | 'require_approval' | 'redact';
  expected_reason?: string;
  created_at?: string;
}

export interface GenerateTestsRequest {
  agent_id: string;
  description: string;
  num_tests?: number; // 1-10, defaults to 5
}

export interface GenerateTestsResponse {
  success: boolean;
  tests: TestScenario[];
  policy_id: string;
  agent_id: string;
  requested_count: number;
  generated_count: number;
}

export interface TestEvaluationResult {
  test_id: string;
  test_name: string;
  test_description: string;
  expected_effect: string;
  expected_reason?: string;
  actual_effect: string;
  actual_reason?: string;
  matched_rule?: any;
  passed: boolean;
  phase: string;
  mock_data: any;
  evaluated_at: string;
  error?: boolean;
}

export interface EvaluationSummary {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  pass_rate: string;
}

export interface EvaluateTestsRequest {
  agent_id: string;
  test_ids?: string[]; // Optional: if not provided, runs all tests
}

export interface EvaluateTestsResponse {
  success: boolean;
  agent_id: string;
  policy_id: string;
  policy_name: string;
  summary: EvaluationSummary;
  results: TestEvaluationResult[];
  evaluated_at: string;
}

export interface EvaluateSingleTestRequest {
  agent_id: string;
  test_data: {
    phase: 'request' | 'response';
    payload: any;
    tool_id?: string;
  };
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
  hasRegisteredKey: boolean;
  alias?: string | null;
};

export type TenantMetadataResponse = {
  tenant: {
    id: string;
    name: string;
    has_api_key: boolean;
    api_key_active: boolean;
    api_key_name: string | null;
    api_key_created_at: string | null;
    api_key_expires_at: string | null;
    api_key_last_used_at: string | null;
    api_key_revoked_at: string | null;
  };
};

export type IssueTenantApiKeyResponse = {
  api_key: string;
  name: string;
  created_at: string;
  expires_at: string | null;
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

export const dashboardApi = {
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

  // Approve a tool call
  approveToolCall: async (callId: string) => {
    return apiRequest(`/v1/dashboard/tool-calls/${callId}/approve`, {
      method: 'POST',
    });
  },

  // Deny a tool call
  denyToolCall: async (callId: string) => {
    return apiRequest(`/v1/dashboard/tool-calls/${callId}/deny`, {
      method: 'POST',
    });
  },

  // Update read status for a specific intent
  setIntentReadStatus: async (callId: string, read: boolean) => {
    return apiRequest(`/v1/dashboard/tool-calls/${callId}/read-status`, {
      method: 'POST',
      body: JSON.stringify({ read }),
    });
  },

  // Update read status for all intents on an agent (optionally scoped to a tool)
  setAgentIntentReadStatus: async (agentId: string, read: boolean, toolId?: string) => {
    const payload: Record<string, unknown> = { read };
    if (toolId) {
      payload.tool_id = toolId;
    }

    return apiRequest(`/v1/dashboard/agents/${agentId}/read-status`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // Fetch dashboard summary
  getDashboardSummary: async (): Promise<DashboardSummaryResponse> => {
    return apiRequest<DashboardSummaryResponse>('/v1/dashboard/summary');
  },

  narrateIntent: async (callId: string) => {
    return apiRequest(`/v1/dashboard/tool-calls/${callId}/narrate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  chatStream: async (
    payload: { conversation_id?: string; message: string; metadata?: Record<string, unknown> },
    config: { signal?: AbortSignal } = {},
  ) => {
    return apiStreamRequest('/v1/dashboard/assistant/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: config.signal,
    });
  },

  getTenantMetadata: async (): Promise<TenantMetadataResponse> => {
    return apiRequest('/v1/dashboard/tenant');
  },

  generateTenantApiKey: async (
    payload: { name?: string; expires_in_days?: number } = {},
  ): Promise<IssueTenantApiKeyResponse> => {
    return apiRequest('/v1/dashboard/tenant/api-key', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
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
  revokeTenantApiKey: async (): Promise<{ revoked: boolean; revoked_at?: string | null }> => {
    return apiRequest('/v1/dashboard/tenant/api-key', {
      method: 'DELETE',
    });
  },
  revokePersonalAccessToken: async (
    tokenId: string,
  ): Promise<{ revoked: boolean; revoked_at?: string | null }> => {
    return apiRequest(`/v1/dashboard/personal-access-tokens/${tokenId}/revoke`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  // Policy management
  listPolicies: async (agentId?: string): Promise<ListPoliciesResponse> => {
    const params = new URLSearchParams();
    if (agentId) {
      params.append('agent_id', agentId);
    }
    const query = params.toString();
    return apiRequest(`/v1/dashboard/policies${query ? `?${query}` : ''}`);
  },

  generatePolicy: async (request: GeneratePolicyRequest): Promise<GeneratePolicyResponse> => {
    return apiRequest('/v1/dashboard/policies/generate', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  /**
   * Get policy for a specific agent
   */
  getPolicy: async (tenantId: string, agentId: string): Promise<PolicyDocument | null> => {
    const response = await apiRequest(`/v1/dashboard/policies/${agentId}`);
    return response.policy?.policy_data || null; // Return the PolicyDocument or null
  },

  /**
   * Create a new policy (first time save)
   */
  createPolicy: async (policy: PolicyDocument): Promise<any> => {
    return apiRequest('/v1/dashboard/policies', {
      method: 'POST',
      body: JSON.stringify({
        policy,
        is_enabled: true,
      }),
    });
  },

  /**
   * Update an existing policy (overwrite)
   */
  updatePolicy: async (policyId: string, policy: PolicyDocument): Promise<any> => {
    return apiRequest(`/v1/dashboard/policies/${policyId}`, {
      method: 'PUT',
      body: JSON.stringify({ policy }),
    });
  },

  // Test scenario management
  generateTests: async (request: GenerateTestsRequest): Promise<GenerateTestsResponse> => {
    return apiRequest('/v1/dashboard/tests/generate', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  saveTest: async (agentId: string, test: TestScenario): Promise<any> => {
    return apiRequest('/v1/dashboard/tests', {
      method: 'POST',
      body: JSON.stringify({
        agent_id: agentId,
        test_scenario: test,
      }),
    });
  },

  getTests: async (agentId: string): Promise<{ success: boolean; tests: TestScenario[]; count: number }> => {
    return apiRequest(`/v1/dashboard/tests?agent_id=${agentId}`);
  },

  deleteTest: async (testId: string): Promise<any> => {
    return apiRequest(`/v1/dashboard/tests/${testId}`, {
      method: 'DELETE',
    });
  },

  evaluateTests: async (request: EvaluateTestsRequest): Promise<EvaluateTestsResponse> => {
    return apiRequest('/v1/dashboard/tests/evaluate', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },

  evaluateSingleTest: async (request: EvaluateSingleTestRequest): Promise<any> => {
    return apiRequest('/v1/dashboard/tests/evaluate-single', {
      method: 'POST',
      body: JSON.stringify(request),
    });
  },
};
