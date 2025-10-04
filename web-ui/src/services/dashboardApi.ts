const API_BASE_URL = 'http://localhost:3000';

// Get the admin token from localStorage
const getAdminToken = () => {
  return localStorage.getItem('adminToken') || '';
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
};
