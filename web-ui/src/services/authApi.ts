import { csrfHeaders } from '../utils/adminToken';

const API_BASE_URL = 'http://localhost:3000';

const handleResponse = async (response: Response) => {
  if (response.ok) {
    return response.json();
  }

  let errorMessage = 'Request failed';

  try {
    const data = await response.json();
    if (typeof data?.message === 'string') {
      errorMessage = data.message;
    }
  } catch (error) {
    const text = await response.text();
    if (text) {
      errorMessage = text;
    }
  }

  throw new Error(errorMessage);
};

export const authApi = {
  async signup(payload: {
    tenantName: string;
    email: string;
    password: string;
    name?: string;
  }) {
    const response = await fetch(`${API_BASE_URL}/v1/portal/signup`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_name: payload.tenantName,
        email: payload.email,
        password: payload.password,
        name: payload.name,
      }),
    });

    return handleResponse(response);
  },
  async login(payload: { tenantId?: string; email: string; password: string }) {
    const response = await fetch(`${API_BASE_URL}/v1/portal/login`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenant_id: payload.tenantId,
        email: payload.email,
        password: payload.password,
      }),
    });

    return handleResponse(response);
  },
  async logout() {
    const response = await fetch(`${API_BASE_URL}/v1/portal/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...csrfHeaders('POST'),
      },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || 'Failed to log out');
    }
  },
};
