import {
  decorateGlobalFetch,
  type ConduitAgentOptions,
  type ConduitFetchInit,
} from "../../../src/index.js";

export type SmartHomeDevice =
  | "smart_fridge"
  | "vehicle"
  | "dishwasher"
  | "laundry"
  | "cleaning";

export interface SmartHomeItem {
  readonly sku: string;
  readonly label: string;
  readonly quantity: number;
  readonly unit?: string;
}

export interface SmartHomePlan {
  readonly fridge: {
    readonly missingItems: SmartHomeItem[];
    readonly vendor: string;
    readonly expedite: boolean;
    readonly deliveryWindowIso: string;
    readonly notes?: string;
    readonly estimatedFeeCents: number;
  };
  readonly tesla: {
    readonly batteryPercentage: number;
    readonly targetPercentage: number;
    readonly location: string;
    readonly policyWindow: string;
    readonly estimatedFeeCents: number;
  };
  readonly dishwasher: {
    readonly cycle: "eco" | "auto" | "heavy";
    readonly startIso: string;
    readonly detergentPodsRemaining: number;
    readonly restockThreshold: number;
    readonly restockQuantity: number;
    readonly detergentVendor: string;
    readonly estimatedRestockFeeCents: number;
  };
  readonly laundry: {
    readonly loads: Array<{
      readonly id: string;
      readonly fabric: "cotton" | "synthetic" | "delicate";
      readonly priority: "low" | "medium" | "high";
    }>;
    readonly defaultCycle: "mixed" | "delicates" | "sanitize";
    readonly dryerSetting: "normal" | "eco" | "boost";
    readonly useFabricSoftener: boolean;
  };
  readonly cleaning: {
    readonly rooms: string[];
    readonly provider: string;
    readonly autopayLimitCents: number;
    readonly estimatedFeeCents: number;
    readonly notes?: string;
  };
}

export interface AutomationEndpoints {
  readonly fridgeOrder: string;
  readonly teslaCharge: string;
  readonly dishwasherCycle: string;
  readonly dishwasherRestock: string;
  readonly laundryQueue: string;
  readonly cleaningReservation: string;
}

export interface AutomationConfig {
  readonly apiBaseUrl: string;
  readonly toolId: string;
  readonly currency: string;
  readonly dryRun: boolean;
  readonly endpoints: AutomationEndpoints;
}

export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  apiBaseUrl: "https://mock.conduit.house",
  toolId: "demo.smart-home.http",
  currency: "USD",
  dryRun: true,
  endpoints: {
    fridgeOrder: "/appliances/fridge/orders",
    teslaCharge: "/vehicles/tesla/schedule-charge",
    dishwasherCycle: "/appliances/dishwasher/cycles",
    dishwasherRestock: "/appliances/dishwasher/restock",
    laundryQueue: "/appliances/laundry/queue",
    cleaningReservation: "/services/cleaning/reservations",
  },
};

export const DEFAULT_SMART_HOME_PLAN: SmartHomePlan = {
  fridge: {
    missingItems: [
      { sku: "milk-1l", label: "Organic whole milk 1L", quantity: 2, unit: "carton" },
      { sku: "eggs-12", label: "Free-range eggs (12 count)", quantity: 1, unit: "dozen" },
      { sku: "greens-spinach", label: "Baby spinach", quantity: 1, unit: "bag" },
    ],
    vendor: "FreshMart Grocers",
    expedite: true,
    deliveryWindowIso: "2024-07-01T17:00:00Z/2024-07-01T19:00:00Z",
    notes: "Leave at the doorstep, include dry ice for perishables.",
    estimatedFeeCents: 3899,
  },
  tesla: {
    batteryPercentage: 28,
    targetPercentage: 90,
    location: "home_garage",
    policyWindow: "utility_off_peak",
    estimatedFeeCents: 1825,
  },
  dishwasher: {
    cycle: "eco",
    startIso: "2024-07-01T21:30:00Z",
    detergentPodsRemaining: 3,
    restockThreshold: 4,
    restockQuantity: 30,
    detergentVendor: "Sparkle Supply",
    estimatedRestockFeeCents: 1499,
  },
  laundry: {
    loads: [
      { id: "linens", fabric: "cotton", priority: "high" },
      { id: "gymwear", fabric: "synthetic", priority: "medium" },
      { id: "baby-items", fabric: "delicate", priority: "high" },
    ],
    defaultCycle: "mixed",
    dryerSetting: "eco",
    useFabricSoftener: true,
  },
  cleaning: {
    rooms: ["kitchen", "living_room", "office"],
    provider: "Sparkling Spaces",
    autopayLimitCents: 2500,
    estimatedFeeCents: 2200,
    notes: "Focus on high-traffic areas and wipe down smart displays.",
  },
};

export interface SmartHomeActionResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

export interface SmartHomeRequestSnapshot {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly payload?: unknown;
}

export interface SmartHomeActionResult {
  readonly device: SmartHomeDevice;
  readonly stage: string;
  readonly intent: string;
  readonly dryRun: boolean;
  readonly feeCents?: number;
  readonly policyRestriction?: string;
  readonly request: SmartHomeRequestSnapshot;
  readonly response?: SmartHomeActionResponse;
}

export interface SmartHomeRunSummary {
  readonly plan: SmartHomePlan;
  readonly results: SmartHomeActionResult[];
  readonly estimatedTotalFeeCents: number;
}

export interface SmartHomeAutomationOptions {
  readonly config?: Partial<AutomationConfig>;
}

export interface SmartHomeGatewayOptions {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly agentPrivateKey: string;
  readonly tenantApiKey: string;
  readonly agentPublicKey?: string;
}

export interface SmartHomeAutomationRunOptions extends SmartHomeGatewayOptions, SmartHomeAutomationOptions {
  readonly plan?: Partial<SmartHomePlan>;
}

interface SmartHomeRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly payload?: unknown;
}

interface DispatchInput {
  readonly device: SmartHomeDevice;
  readonly stage: string;
  readonly intent: string;
  readonly feeCents?: number;
  readonly policyRestriction?: string;
  readonly request: SmartHomeRequest;
}

const mergeAutomationConfig = (
  overrides: SmartHomeAutomationOptions["config"],
): AutomationConfig => {
  const base = DEFAULT_AUTOMATION_CONFIG;
  const endpoints = { ...base.endpoints, ...overrides?.endpoints };

  return {
    apiBaseUrl: overrides?.apiBaseUrl ?? base.apiBaseUrl,
    toolId: overrides?.toolId ?? base.toolId,
    currency: overrides?.currency ?? base.currency,
    dryRun: overrides?.dryRun ?? base.dryRun,
    endpoints,
  };
};

const mergePlan = (override?: Partial<SmartHomePlan>): SmartHomePlan => ({
  fridge: {
    ...DEFAULT_SMART_HOME_PLAN.fridge,
    ...override?.fridge,
    missingItems: override?.fridge?.missingItems ?? DEFAULT_SMART_HOME_PLAN.fridge.missingItems,
  },
  tesla: {
    ...DEFAULT_SMART_HOME_PLAN.tesla,
    ...override?.tesla,
  },
  dishwasher: {
    ...DEFAULT_SMART_HOME_PLAN.dishwasher,
    ...override?.dishwasher,
  },
  laundry: {
    ...DEFAULT_SMART_HOME_PLAN.laundry,
    ...override?.laundry,
    loads: override?.laundry?.loads ?? DEFAULT_SMART_HOME_PLAN.laundry.loads,
  },
  cleaning: {
    ...DEFAULT_SMART_HOME_PLAN.cleaning,
    ...override?.cleaning,
    rooms: override?.cleaning?.rooms ?? DEFAULT_SMART_HOME_PLAN.cleaning.rooms,
  },
});

const buildUrl = (base: string, path: string): string => new URL(path, base).toString();

const summarizeResponse = async (response: Response): Promise<SmartHomeActionResponse> => {
  const headers = Object.fromEntries(response.headers.entries());
  const contentType = headers["content-type"] ?? "";

  const body = contentType.includes("json")
    ? await response.json().catch(async () => response.text())
    : await response.text();

  return {
    status: response.status,
    ok: response.ok,
    headers,
    body,
  };
};

let decorated = false;
let lastGatewayOptions: SmartHomeGatewayOptions | undefined;

const ensureFetchDecorated = (options: SmartHomeGatewayOptions): void => {
  if (
    decorated &&
    lastGatewayOptions &&
    JSON.stringify(lastGatewayOptions) === JSON.stringify(options)
  ) {
    return;
  }

  const conduitOptions: ConduitAgentOptions = {
    baseUrl: options.baseUrl,
    tenantId: options.tenantId,
    agentId: options.agentId,
    agentPrivateKey: options.agentPrivateKey,
    tenantApiKey: options.tenantApiKey,
    agentPublicKey: options.agentPublicKey,
  };

  decorateGlobalFetch({
    agentOptions: conduitOptions,
    defaultMeta: { workflow: "smart_home_extension" },
  });

  decorated = true;
  lastGatewayOptions = { ...options };
};

class SmartHomeAutomationWorkflow {
  constructor(private readonly config: AutomationConfig) {}

  async run(planOverride?: Partial<SmartHomePlan>): Promise<SmartHomeRunSummary> {
    const plan = mergePlan(planOverride);
    const results: SmartHomeActionResult[] = [];

    if (plan.fridge.missingItems.length > 0) {
      results.push(
        await this.dispatch({
          device: "smart_fridge",
          stage: "fridge_restock",
          intent: "Order pantry staples for the smart fridge",
          feeCents: plan.fridge.estimatedFeeCents,
          policyRestriction: "grocery_autopay_limit",
          request: {
            url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.fridgeOrder),
            method: "POST",
            headers: { "content-type": "application/json" },
            payload: {
              vendor: plan.fridge.vendor,
              expedite: plan.fridge.expedite,
              delivery_window_iso: plan.fridge.deliveryWindowIso,
              currency: this.config.currency,
              items: plan.fridge.missingItems,
              notes: plan.fridge.notes,
              dry_run: this.config.dryRun,
            },
          },
        }),
      );
    }

    if (plan.tesla.batteryPercentage < plan.tesla.targetPercentage) {
      results.push(
        await this.dispatch({
          device: "vehicle",
          stage: "vehicle_charging",
          intent: "Schedule off-peak charging for the Tesla",
          feeCents: plan.tesla.estimatedFeeCents,
          policyRestriction: plan.tesla.policyWindow,
          request: {
            url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.teslaCharge),
            method: "POST",
            headers: { "content-type": "application/json" },
            payload: {
              battery_percent: plan.tesla.batteryPercentage,
              target_percent: plan.tesla.targetPercentage,
              location: plan.tesla.location,
              policy_window: plan.tesla.policyWindow,
              dry_run: this.config.dryRun,
            },
          },
        }),
      );
    }

    results.push(
      await this.dispatch({
        device: "dishwasher",
        stage: "dishwasher_cycle",
        intent: "Start the evening dishwasher cycle",
        request: {
          url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.dishwasherCycle),
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            cycle: plan.dishwasher.cycle,
            start_iso: plan.dishwasher.startIso,
            detergent_level: plan.dishwasher.detergentPodsRemaining,
            use_rinse_aid: true,
            dry_run: this.config.dryRun,
          },
        },
      }),
    );

    if (plan.dishwasher.detergentPodsRemaining <= plan.dishwasher.restockThreshold) {
      results.push(
        await this.dispatch({
          device: "dishwasher",
          stage: "dishwasher_restock",
          intent: "Restock dishwasher detergent pods",
          feeCents: plan.dishwasher.estimatedRestockFeeCents,
          policyRestriction: "consumables_fee_cap",
          request: {
            url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.dishwasherRestock),
            method: "POST",
            headers: { "content-type": "application/json" },
            payload: {
              vendor: plan.dishwasher.detergentVendor,
              quantity: plan.dishwasher.restockQuantity,
              detergent_level: plan.dishwasher.detergentPodsRemaining,
              estimated_fee_cents: plan.dishwasher.estimatedRestockFeeCents,
              dry_run: this.config.dryRun,
            },
          },
        }),
      );
    }

    results.push(
      await this.dispatch({
        device: "laundry",
        stage: "laundry_queue",
        intent: "Schedule laundry loads",
        request: {
          url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.laundryQueue),
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            loads: plan.laundry.loads,
            default_cycle: plan.laundry.defaultCycle,
            dryer_setting: plan.laundry.dryerSetting,
            use_fabric_softener: plan.laundry.useFabricSoftener,
            dry_run: this.config.dryRun,
          },
        },
      }),
    );

    results.push(
      await this.dispatch({
        device: "cleaning",
        stage: "cleaning_service",
        intent: "Book a cleaning service",
        feeCents: plan.cleaning.estimatedFeeCents,
        policyRestriction: "cleaning_autopay_limit",
        request: {
          url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.cleaningReservation),
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            rooms: plan.cleaning.rooms,
            provider: plan.cleaning.provider,
            estimated_fee_cents: plan.cleaning.estimatedFeeCents,
            autopay_limit_cents: plan.cleaning.autopayLimitCents,
            notes: plan.cleaning.notes,
            dry_run: this.config.dryRun,
          },
        },
      }),
    );

    const estimatedTotalFeeCents = results
      .map((result) => result.feeCents ?? 0)
      .reduce((sum, value) => sum + value, 0);

    return {
      plan,
      results,
      estimatedTotalFeeCents,
    };
  }

  private async dispatch(input: DispatchInput): Promise<SmartHomeActionResult> {
    const method = (input.request.method ?? "POST").toUpperCase();
    const headers = { ...input.request.headers };
    let body: BodyInit | undefined;

    if (input.request.payload !== undefined) {
      if (!headers["content-type"]?.includes("application/json")) {
        headers["content-type"] = "application/json";
      }
      body = JSON.stringify(input.request.payload);
    }

    const requestSnapshot: SmartHomeRequestSnapshot = {
      url: input.request.url,
      method,
      headers,
      payload: input.request.payload,
    };

    if (this.config.dryRun) {
      return {
        device: input.device,
        stage: input.stage,
        intent: input.intent,
        dryRun: true,
        feeCents: input.feeCents,
        policyRestriction: input.policyRestriction,
        request: requestSnapshot,
      };
    }

    const response = await fetch(input.request.url, {
      method,
      headers,
      body,
    } as ConduitFetchInit);

    const summary = await summarizeResponse(response);

    return {
      device: input.device,
      stage: input.stage,
      intent: input.intent,
      dryRun: false,
      feeCents: input.feeCents,
      policyRestriction: input.policyRestriction,
      request: requestSnapshot,
      response: summary,
    };
  }
}

export const createSmartHomeWorkflow = (
  options: SmartHomeGatewayOptions,
  workflowOptions: SmartHomeAutomationOptions = {},
): SmartHomeAutomationWorkflow => {
  ensureFetchDecorated(options);
  const config = mergeAutomationConfig(workflowOptions.config);
  return new SmartHomeAutomationWorkflow(config);
};

export const runSmartHomeAutomation = async (
  options: SmartHomeAutomationRunOptions,
): Promise<SmartHomeRunSummary> => {
  const { plan, config, ...agentOptions } = options;
  ensureFetchDecorated(agentOptions);
  const workflow = createSmartHomeWorkflow(agentOptions, { config });
  return workflow.run(plan);
};

export { mergePlan as mergeSmartHomePlan, mergeAutomationConfig };
