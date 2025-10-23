export interface EcommerceAgentClientOptions {
  /**
   * Base URL of the ecommerce service. Defaults to the local dev server.
   */
  readonly baseUrl?: string;
  /**
   * Enable verbose debug logging.
   */
  readonly debug?: boolean;
}

const CONDUIT_DECORATOR_SYMBOL = Symbol.for("conduit.fetch.decorator");

const isTruthy = (value: unknown): boolean => {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value !== "string") {
    return false;
  }

  switch (value.trim().toLowerCase()) {
    case "1":
    case "true":
    case "yes":
    case "on":
    case "debug":
      return true;
    default:
      return false;
  }
};

type MaybeConduitResponse = Response & {
  conduit?: {
    call?: {
      status?: string;
      tool_id?: string;
      intent?: string | null;
      executed_at?: string;
    };
  };
};

interface RequestOptions extends RequestInit {
  readonly skipJson?: boolean;
}

export class EcommerceAgent {
  private readonly baseUrl: string;
  private readonly debugEnabled: boolean;

  constructor(options: EcommerceAgentClientOptions = {}) {
    this.baseUrl = options.baseUrl || process.env.ECOMMERCE_API_URL || "http://localhost:3001";
    this.debugEnabled = options.debug ?? isTruthy(process.env.ECOMMERCE_AGENT_DEBUG);

    this.debug("Initialized ecommerce agent", { baseUrl: this.baseUrl });
    this.logDecoratorState();

    if (typeof globalThis.fetch !== "function") {
      throw new Error("A fetch implementation is required. Make sure you're running in Node 18+ or providing a fetch polyfill.");
    }
  }

  private resolve(path: string): string {
    return `${this.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  }

  private debug(message: string, meta?: Record<string, unknown>) {
    if (!this.debugEnabled) {
      return;
    }

    if (meta) {
      console.debug?.(`[ecommerce-agent] ${message}`, meta);
    } else {
      console.debug?.(`[ecommerce-agent] ${message}`);
    }
  }

  private getDecoratorState():
    | { defaultIntent?: string; defaultMeta?: Record<string, unknown>; shouldBypass?: unknown }
    | undefined {
    const state = (globalThis as Record<string | symbol, unknown>)[CONDUIT_DECORATOR_SYMBOL];

    return typeof state === "object" && state !== null
      ? (state as { defaultIntent?: string; defaultMeta?: Record<string, unknown>; shouldBypass?: unknown })
      : undefined;
  }

  private logDecoratorState(): void {
    const state = this.getDecoratorState();

    if (state) {
      const metaKeys = state.defaultMeta && typeof state.defaultMeta === "object" ? Object.keys(state.defaultMeta) : [];
      this.debug("Detected Conduit fetch decorator", {
        defaultIntent: state.defaultIntent ?? null,
        defaultMetaKeys: metaKeys,
        hasBypassRule: Boolean(state.shouldBypass),
      });
    } else {
      this.debug(
        "Conduit fetch decorator not detected. Requests will reach the ecommerce API directly. Ensure `import 'conduit/fetch-auto';` runs before instantiating the agent if Conduit mediation is expected.",
      );
    }
  }

  private async request<T = any>(path: string, init: RequestOptions = {}): Promise<T> {
    const { skipJson, headers, ...rest } = init;
    const url = this.resolve(path);
    const method = (rest.method ?? "GET").toUpperCase();

    this.debug(`Dispatching ${method} ${url}`);

    let response: Response;

    try {
      response = await fetch(url, {
        ...rest,
        headers: {
          accept: "application/json",
          ...(rest.body && !(rest.body instanceof FormData) ? { "content-type": "application/json" } : {}),
          ...headers,
        },
      });
    } catch (error) {
      this.debug(`Fetch threw before reaching ecommerce API`, {
        method,
        url,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    const conduitCall = (response as MaybeConduitResponse).conduit?.call;

    if (conduitCall) {
      this.debug("Conduit gateway authorized request", {
        method,
        url,
        status: conduitCall.status ?? null,
        toolId: conduitCall.tool_id ?? null,
        intent: conduitCall.intent ?? null,
        executedAt: conduitCall.executed_at ?? null,
      });
    } else {
      const decoratorDetected = Boolean(this.getDecoratorState());
      this.debug("Response missing Conduit metadata", {
        method,
        url,
        decoratorDetected,
        httpStatus: response.status,
      });
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "<unable to read body>");
      this.debug("Request failed", {
        method,
        url,
        status: response.status,
        statusText: response.statusText,
        bodyPreview: text.length > 500 ? `${text.slice(0, 500)}…` : text,
      });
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
