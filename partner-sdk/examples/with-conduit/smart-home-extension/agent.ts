import { ConduitAgent, type ConduitAgentOptions } from "../../../src/agent.js";
import type { HttpToolCallData } from "../../../src/client.js";

export type SmartHomeDevice = "smart_fridge" | "vehicle" | "dishwasher" | "laundry" | "cleaning";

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
    rooms: ["living_room", "kitchen", "hallway"],
    provider: "Aether Cleaning Bots",
    autopayLimitCents: 2500,
    estimatedFeeCents: 2200,
    notes: "Avoid entering the nursery after 20:00.",
  },
};

export interface SmartHomeAutomationOptions {
  readonly config?: Partial<AutomationConfig> & { readonly endpoints?: Partial<AutomationEndpoints> };
}

export interface SmartHomeRunSummary {
  readonly plan: SmartHomePlan;
  readonly results: SmartHomeActionResult[];
  readonly estimatedTotalFeeCents: number;
}

export interface SmartHomeActionResult {
  readonly device: SmartHomeDevice;
  readonly stage: string;
  readonly intent: string;
  readonly dryRun: boolean;
  readonly feeCents?: number;
  readonly policyRestriction?: string;
  readonly request: SmartHomeRequestSnapshot;
  readonly http?: HttpToolCallData;
}

export interface SmartHomeRequestSnapshot {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly payload?: unknown;
}

interface DispatchInput {
  readonly device: SmartHomeDevice;
  readonly stage: string;
  readonly intent: string;
  readonly feeCents?: number;
  readonly policyRestriction?: string;
  readonly request: SmartHomeRequest;
  readonly additionalMeta?: Record<string, unknown>;
  readonly toolIdOverride?: string;
}

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

interface SmartHomeRequest {
  readonly url: string;
  readonly method?: HttpMethod;
  readonly headers?: Record<string, string>;
  readonly payload?: unknown;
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

export class SmartHomeAutomationWorkflow {
  private readonly agent: ConduitAgent;

  private readonly config: AutomationConfig;

  constructor(agent: ConduitAgent, config: AutomationConfig) {
    this.agent = agent;
    this.config = config;
  }

  async run(planOverride?: Partial<SmartHomePlan>): Promise<SmartHomeRunSummary> {
    const plan = mergePlan(planOverride);
    const results: SmartHomeActionResult[] = [];

    await this.agent.ready();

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
              currency: this.config.currency,
            },
          },
        }),
      );
    }

    if (plan.laundry.loads.length > 0) {
      results.push(
        await this.dispatch({
          device: "laundry",
          stage: "laundry_queue",
          intent: "Queue laundry loads with the preferred settings",
          request: {
            url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.laundryQueue),
            method: "POST",
            headers: { "content-type": "application/json" },
            payload: {
              loads: plan.laundry.loads,
              wash_cycle: plan.laundry.defaultCycle,
              dryer: plan.laundry.dryerSetting,
              use_softener: plan.laundry.useFabricSoftener,
            },
          },
        }),
      );
    }

    results.push(
      await this.dispatch({
        device: "cleaning",
        stage: "cleaning_service",
        intent: "Schedule the autonomous cleaning service",
        feeCents: plan.cleaning.estimatedFeeCents,
        policyRestriction: "requires_operator_review_over_2500",
        request: {
          url: buildUrl(this.config.apiBaseUrl, this.config.endpoints.cleaningReservation),
          method: "POST",
          headers: { "content-type": "application/json" },
          payload: {
            provider: plan.cleaning.provider,
            rooms: plan.cleaning.rooms,
            autopay_limit_cents: plan.cleaning.autopayLimitCents,
            estimated_fee_cents: plan.cleaning.estimatedFeeCents,
            currency: this.config.currency,
            notes: plan.cleaning.notes,
          },
        },
      }),
    );

    const estimatedTotalFeeCents = results.reduce((sum, result) => sum + (result.feeCents ?? 0), 0);

    return { plan, results, estimatedTotalFeeCents };
  }

  private async dispatch(input: DispatchInput): Promise<SmartHomeActionResult> {
    const method = input.request.method ?? "POST";
    const headers: Record<string, string> = { ...(input.request.headers ?? {}) };
    const meta: Record<string, unknown> = {
      device: input.device,
      stage: input.stage,
    };

    if (typeof input.feeCents === "number") {
      meta.estimated_fee_cents = input.feeCents;
    }

    if (input.policyRestriction) {
      meta.policy_restriction = input.policyRestriction;
    }

    if (input.additionalMeta) {
      Object.assign(meta, input.additionalMeta);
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

    const result = await this.agent.http<HttpToolCallData>(input.request.url, {
      method,
      headers,
      payload: input.request.payload,
      meta,
      intent: input.intent,
      toolId: input.toolIdOverride ?? this.config.toolId,
    });

    return {
      device: input.device,
      stage: input.stage,
      intent: input.intent,
      dryRun: false,
      feeCents: input.feeCents,
      policyRestriction: input.policyRestriction,
      request: requestSnapshot,
      http: result.data,
    };
  }
}

export interface SmartHomeAutomationRunOptions extends ConduitAgentOptions, SmartHomeAutomationOptions {
  readonly plan?: Partial<SmartHomePlan>;
}

export const createSmartHomeWorkflow = (
  options: ConduitAgentOptions,
  workflowOptions: SmartHomeAutomationOptions = {},
): SmartHomeAutomationWorkflow => {
  const agent = new ConduitAgent(options);
  const config = mergeAutomationConfig(workflowOptions.config);

  return new SmartHomeAutomationWorkflow(agent, config);
};

export const runSmartHomeAutomation = async (
  options: SmartHomeAutomationRunOptions,
): Promise<SmartHomeRunSummary> => {
  const { plan, config, ...agentOptions } = options;
  const workflowOptions: SmartHomeAutomationOptions = {
    config,
  };

  const workflow = createSmartHomeWorkflow(agentOptions, workflowOptions);

  return workflow.run(plan);
};

export { mergePlan as mergeSmartHomePlan, mergeAutomationConfig };
export type { ConduitAgentOptions } from "../../../src/agent.js";
