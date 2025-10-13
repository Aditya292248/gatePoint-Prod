const API_BASE = 'http://localhost:3001/api';

// Helper to get user ID
const getUserId = () => {
  let userId = localStorage.getItem('shopzone_user_id');
  if (!userId) {
    userId = `user_${Math.random().toString(36).substring(7)}`;
    localStorage.setItem('shopzone_user_id', userId);
  }
  return userId;
};

export const api = {
  // AI Chat - Connected to Conduit agent!
  async queryAI(query: string, conversationHistory: any[] = []): Promise<any> {
    const res = await fetch(`${API_BASE}/ai/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, userId: getUserId(), conversationHistory })
    });
    const data = await res.json();
    return data; // Returns { response: string, products: Product[] }
  },

  // Cart operations - Connected to Conduit agent!
  async getCart() {
    const res = await fetch(`${API_BASE}/cart/${getUserId()}`);
    return res.json();
  },

  async addToCart(productId: number, quantity: number = 1) {
    const res = await fetch(`${API_BASE}/cart/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: getUserId(), productId, quantity })
    });
    return res.json();
  },

  async updateCartItem(productId: number, quantity: number) {
    const res = await fetch(`${API_BASE}/cart/update`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: getUserId(), productId, quantity })
    });
    return res.json();
  },

  async removeFromCart(productId: number) {
    const res = await fetch(`${API_BASE}/cart/remove`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: getUserId(), productId })
    });
    return res.json();
  },

  // Checkout - Goes through Conduit Gateway with policy enforcement!
  async checkout(shippingAddress: string, paymentMethod: string) {
    const res = await fetch(`${API_BASE}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: getUserId(), shippingAddress, paymentMethod })
    });
    
    const data = await res.json();
    
    if (res.status === 423) {
      throw new Error('PENDING_APPROVAL: ' + data.message);
    }
    if (res.status === 403) {
      throw new Error('DENIED: ' + data.message);
    }
    if (!res.ok) {
      throw new Error(data.error || 'Checkout failed');
    }
    
    return data;
  },

  async getUserOrders() {
    const res = await fetch(`${API_BASE}/orders/${getUserId()}`);
    if (!res.ok) throw new Error('Failed to fetch orders');
    return res.json();
  },

  async requestRefund(orderId: string, reason: string) {
    const res = await fetch(`${API_BASE}/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, reason, userId: getUserId() })
    });
    
    const data = await res.json();
    
    if (res.status === 423) {
      return { ...data, status: 'pending_approval' };
    }
    if (res.status === 403) {
      return { ...data, status: 'denied' };
    }
    if (!res.ok) {
      throw new Error(data.error || 'Refund request failed');
    }
    
    return data;
  },

  async getActiveDiscount() {
    const res = await fetch(`${API_BASE}/cart/discount?userId=${getUserId()}`);
    if (!res.ok) return { discount: null };
    const data = await res.json();
    console.log('Raw API response:', data);
    console.log('Response type:', typeof data);
    console.log('Is array?', Array.isArray(data));
    return data;
  }
};

