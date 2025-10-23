void import("conduit/fetch-auto").catch((error) => {
  if (process.env.NODE_ENV !== "production") {
    console.warn("conduit/fetch-auto not available, falling back to native fetch:", error?.message ?? error);
  }
});

export interface EcommerceAgentClientOptions {
  /**
   * Base URL of the ecommerce service. Defaults to the local dev server.
   */
  readonly baseUrl?: string;
  /**
   * Optional fetch implementation for testing.
   */
  readonly fetchImpl?: typeof fetch;
}

interface RequestOptions extends RequestInit {
  readonly skipJson?: boolean;
}

export class EcommerceAgent {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: EcommerceAgentClientOptions = {}) {
    this.baseUrl = options.baseUrl || process.env.ECOMMERCE_API_URL || "http://localhost:3001";
    this.fetchImpl = options.fetchImpl || globalThis.fetch;

    if (!this.fetchImpl) {
      throw new Error("A fetch implementation is required. Make sure you're running in Node 18+ or providing a fetch polyfill.");
    }
  }

  private resolve(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  }

  private async request<T = any>(path: string, init: RequestOptions = {}): Promise<T> {
    const { skipJson, headers, ...rest } = init;
    const response = await this.fetchImpl(this.resolve(path), {
      ...rest,
      headers: {
        accept: "application/json",
        ...(rest.body && !(rest.body instanceof FormData) ? { "content-type": "application/json" } : {}),
        ...headers,
      },
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "<unable to read body>");
      throw new Error(`HTTP ${response.status} for ${path}: ${text}`);
    }

    if (skipJson || response.status === 204) {
      return undefined as T;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("json")) {
      const text = await response.text().catch(() => "<unable to read body>");
      throw new Error(`Expected JSON response for ${path} but received ${contentType || "unknown"}: ${text}`);
    }

    return response.json() as Promise<T>;
  }

  async listProducts(search?: string) {
    const query = search ? `?search=${encodeURIComponent(search)}` : "";
    return this.request(`/api/products${query}`);
  }

  async getProduct(productId: number) {
    return this.request(`/api/products/${encodeURIComponent(String(productId))}`);
  }

  async getCart(userId: string) {
    return this.request(`/api/cart/${encodeURIComponent(userId)}`);
  }

  async addToCart(userId: string, productId: number, quantity = 1) {
    return this.request("/api/cart/add", {
      method: "POST",
      body: JSON.stringify({ userId, productId, quantity }),
    });
  }

  async updateCartItem(userId: string, productId: number, quantity: number) {
    return this.request("/api/cart/update", {
      method: "PUT",
      body: JSON.stringify({ userId, productId, quantity }),
    });
  }

  async removeFromCart(userId: string, productId: number) {
    return this.request("/api/cart/remove", {
      method: "DELETE",
      body: JSON.stringify({ userId, productId }),
    });
  }

  async clearCart(userId: string) {
    return this.request("/api/cart/clear", {
      method: "DELETE",
      body: JSON.stringify({ userId }),
      skipJson: true,
    });
  }

  async applyDiscount(userId: string, percent: number) {
    return this.request("/api/discount/apply", {
      method: "POST",
      body: JSON.stringify({ userId, percent }),
    });
  }

  async getActiveDiscount(userId: string) {
    return this.request(`/api/cart/discount?userId=${encodeURIComponent(userId)}`);
  }

  async checkout(userId: string, shippingAddress: string, paymentMethod: string) {
    return this.request("/api/checkout", {
      method: "POST",
      body: JSON.stringify({ userId, shippingAddress, paymentMethod }),
    });
  }

  async getOrders(userId: string) {
    return this.request(`/api/orders/${encodeURIComponent(userId)}`);
  }

  async requestRefund(orderId: string, reason: string, userId: string) {
    return this.request("/api/refund", {
      method: "POST",
      body: JSON.stringify({ orderId, reason, userId }),
    });
  }

  async listAllOrders() {
    return this.request("/api/admin/orders");
  }

  async updateOrderStatus(orderId: string, status: string) {
    return this.request(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
  }

  async aiQuery(query: string, userId: string, conversationHistory: any[] = []) {
    return this.request("/api/ai/query", {
      method: "POST",
      body: JSON.stringify({ query, userId, conversationHistory }),
    });
  }
}
