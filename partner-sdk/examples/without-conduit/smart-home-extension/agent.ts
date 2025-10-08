export type SmartHomeDevice = 'smart_fridge' | 'vehicle' | 'dishwasher' | 'laundry' | 'cleaning';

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
    readonly cycle: 'eco' | 'auto' | 'heavy';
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
      readonly fabric: 'cotton' | 'synthetic' | 'delicate';
      readonly priority: 'low' | 'medium' | 'high';
    }>;
    readonly defaultCycle: 'mixed' | 'delicates' | 'sanitize';
    readonly dryerSetting: 'normal' | 'eco' | 'boost';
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
  readonly currency: string;
  readonly dryRun: boolean;
  readonly endpoints: AutomationEndpoints;
}

export const DEFAULT_AUTOMATION_CONFIG: AutomationConfig = {
  apiBaseUrl: 'https://mock.conduit.house',
  currency: 'USD',
  dryRun: true,
  endpoints: {
    fridgeOrder: '/appliances/fridge/orders',
    teslaCharge: '/vehicles/tesla/schedule-charge',
    dishwasherCycle: '/appliances/dishwasher/cycles',
    dishwasherRestock: '/appliances/dishwasher/restock',
    laundryQueue: '/appliances/laundry/queue',
    cleaningReservation: '/services/cleaning/reservations',
  },
};

export const DEFAULT_SMART_HOME_PLAN: SmartHomePlan = {
  fridge: {
    missingItems: [
      { sku: 'milk-1l', label: 'Organic whole milk 1L', quantity: 2, unit: 'carton' },
      { sku: 'eggs-12', label: 'Free-range eggs (12 count)', quantity: 1, unit: 'dozen' },
      { sku: 'greens-spinach', label: 'Baby spinach', quantity: 1, unit: 'bag' },
    ],
    vendor: 'FreshMart Grocers',
    expedite: true,
    deliveryWindowIso: '2024-07-01T17:00:00Z/2024-07-01T19:00:00Z',
    notes: 'Leave at the doorstep, include dry ice for perishables.',
    estimatedFeeCents: 3899,
  },
  tesla: {
    batteryPercentage: 28,
    targetPercentage: 90,
    location: 'home_garage',
    policyWindow: 'utility_off_peak',
    estimatedFeeCents: 1825,
  },
  dishwasher: {
    cycle: 'eco',
    startIso: '2024-07-01T21:30:00Z',
    detergentPodsRemaining: 3,
    restockThreshold: 4,
    restockQuantity: 30,
    detergentVendor: 'Sparkle Supply',
    estimatedRestockFeeCents: 1499,
  },
  laundry: {
    loads: [
      { id: 'linens', fabric: 'cotton', priority: 'high' },
      { id: 'gymwear', fabric: 'synthetic', priority: 'medium' },
      { id: 'baby-items', fabric: 'delicate', priority: 'high' },
    ],
    defaultCycle: 'mixed',
    dryerSetting: 'eco',
    useFabricSoftener: true,
  },
  cleaning: {
    rooms: ['living_room', 'kitchen', 'hallway'],
    provider: 'Aether Cleaning Bots',
    autopayLimitCents: 2500,
    estimatedFeeCents: 2200,
    notes: 'Avoid entering the nursery after 20:00.',
  },
};

export interface SmartHomeActionResult {
  readonly device: SmartHomeDevice;
  readonly endpoint: string;
  readonly request: RequestInit & { readonly url: string };
  readonly response: SmartHomeActionResponse;
}

export interface SmartHomeRunSummary {
  readonly plan: SmartHomePlan;
  readonly results: SmartHomeActionResult[];
  readonly estimatedTotalFeeCents: number;
}

export interface SmartHomeActionResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

function buildUrl(config: AutomationConfig, path: string): string {
  return `${config.apiBaseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

async function sendJson(url: string, body: unknown, extra: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(extra.headers ?? {}) },
    body: JSON.stringify(body),
    ...extra,
  });
}

async function summarizeResponse(response: Response): Promise<SmartHomeActionResponse> {
  const headers = Object.fromEntries(response.headers.entries());
  const contentType = headers['content-type'] ?? '';

  const body = contentType.includes('json')
    ? await response.json().catch(async () => response.text())
    : await response.text();

  return {
    status: response.status,
    ok: response.ok,
    headers,
    body,
  };
}

export async function runSmartHomeAutomation(
  plan: SmartHomePlan = DEFAULT_SMART_HOME_PLAN,
  config: AutomationConfig = DEFAULT_AUTOMATION_CONFIG,
): Promise<SmartHomeRunSummary> {
  const results: SmartHomeActionResult[] = [];

  const fridgeUrl = buildUrl(config, config.endpoints.fridgeOrder);
  const fridgePayload = {
    items: plan.fridge.missingItems,
    vendor: plan.fridge.vendor,
    expedite: plan.fridge.expedite,
    delivery_window_iso: plan.fridge.deliveryWindowIso,
    notes: plan.fridge.notes,
    currency: config.currency,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'smart_fridge',
    endpoint: fridgeUrl,
    request: {
      url: fridgeUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(fridgePayload),
    },
    response: await summarizeResponse(await sendJson(fridgeUrl, fridgePayload)),
  });

  const teslaUrl = buildUrl(config, config.endpoints.teslaCharge);
  const teslaPayload = {
    location: plan.tesla.location,
    target_percentage: plan.tesla.targetPercentage,
    policy_window: plan.tesla.policyWindow,
    currency: config.currency,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'vehicle',
    endpoint: teslaUrl,
    request: {
      url: teslaUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(teslaPayload),
    },
    response: await summarizeResponse(await sendJson(teslaUrl, teslaPayload)),
  });

  const dishwasherCycleUrl = buildUrl(config, config.endpoints.dishwasherCycle);
  const dishwasherCyclePayload = {
    cycle: plan.dishwasher.cycle,
    start_iso: plan.dishwasher.startIso,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'dishwasher',
    endpoint: dishwasherCycleUrl,
    request: {
      url: dishwasherCycleUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(dishwasherCyclePayload),
    },
    response: await summarizeResponse(await sendJson(dishwasherCycleUrl, dishwasherCyclePayload)),
  });

  const dishwasherRestockUrl = buildUrl(config, config.endpoints.dishwasherRestock);
  const dishwasherRestockPayload = {
    detergent_vendor: plan.dishwasher.detergentVendor,
    restock_quantity: plan.dishwasher.restockQuantity,
    restock_threshold: plan.dishwasher.restockThreshold,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'dishwasher',
    endpoint: dishwasherRestockUrl,
    request: {
      url: dishwasherRestockUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(dishwasherRestockPayload),
    },
    response: await summarizeResponse(await sendJson(dishwasherRestockUrl, dishwasherRestockPayload)),
  });

  const laundryUrl = buildUrl(config, config.endpoints.laundryQueue);
  const laundryPayload = {
    loads: plan.laundry.loads,
    default_cycle: plan.laundry.defaultCycle,
    dryer_setting: plan.laundry.dryerSetting,
    use_fabric_softener: plan.laundry.useFabricSoftener,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'laundry',
    endpoint: laundryUrl,
    request: {
      url: laundryUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(laundryPayload),
    },
    response: await summarizeResponse(await sendJson(laundryUrl, laundryPayload)),
  });

  const cleaningUrl = buildUrl(config, config.endpoints.cleaningReservation);
  const cleaningPayload = {
    rooms: plan.cleaning.rooms,
    provider: plan.cleaning.provider,
    autopay_limit_cents: plan.cleaning.autopayLimitCents,
    estimated_fee_cents: plan.cleaning.estimatedFeeCents,
    notes: plan.cleaning.notes,
    dry_run: config.dryRun,
  };
  results.push({
    device: 'cleaning',
    endpoint: cleaningUrl,
    request: {
      url: cleaningUrl,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(cleaningPayload),
    },
    response: await summarizeResponse(await sendJson(cleaningUrl, cleaningPayload)),
  });

  const estimatedTotalFeeCents =
    plan.fridge.estimatedFeeCents +
    plan.tesla.estimatedFeeCents +
    plan.dishwasher.estimatedRestockFeeCents +
    plan.cleaning.estimatedFeeCents;

  return {
    plan,
    results,
    estimatedTotalFeeCents,
  };
}
