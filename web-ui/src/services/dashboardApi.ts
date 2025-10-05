import { getAdminTokenCookie } from '../utils/adminToken';

const API_BASE_URL = 'http://localhost:3000';

// Get the admin token from cookies
const getAdminToken = () => {
  return getAdminTokenCookie();
};

const apiRequest = async (endpoint: string, options: RequestInit = {}) => {
  const token = getAdminToken();

  if (!token) {
    throw new Error('No admin token found. Please enter your admin token.');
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
      throw new Error('Invalid admin token. Please check your token and try again.');
    }
    throw new Error(`API request failed: ${response.status} ${response.statusText}`);
  }

  return response.json();
};

const apiStreamRequest = async (endpoint: string, options: RequestInit = {}) => {
  const token = getAdminToken();

  if (!token) {
    throw new Error('No admin token found. Please enter your admin token.');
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
      throw new Error('Invalid admin token. Please check your token and try again.');
    }
    const errorBody = await response.text();
    throw new Error(
      `API request failed: ${response.status} ${response.statusText}${errorBody ? ` - ${errorBody}` : ''}`,
    );
  }

  return response;
};

export const dashboardApi = {
  // Fetch all agents
  getAgents: async () => {
    return apiRequest('/v1/dashboard/agents');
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
  getDashboardSummary: async () => {
    return apiRequest('/v1/dashboard/summary');
  },

  narrateSummary: async (activitySummary: string, approvalSummary: string) => {
    return apiRequest('/v1/dashboard/summary/narrate', {
      method: 'POST',
      body: JSON.stringify({
        activity_summary: activitySummary,
        approval_summary: approvalSummary,
      }),
    });
  },

  narrateIntent: async (callId: string) => {
    return apiRequest(`/v1/dashboard/tool-calls/${callId}/narrate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  speak: async (message: string) => {
    return apiRequest('/v1/dashboard/narration/speak', {
      method: 'POST',
      body: JSON.stringify({ message }),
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
};
