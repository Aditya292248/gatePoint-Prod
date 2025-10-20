import {
  DEFAULT_AUTOMATION_CONFIG,
  createSmartHomeWorkflow,
  mergeSmartHomePlan,
  type SmartHomeGatewayOptions,
  type SmartHomeAutomationOptions,
  type SmartHomePlan,
  type SmartHomeRunSummary,
} from "../agent.js";

declare const chrome: {
  readonly storage: {
    readonly local: {
      get: (
        keys: string[],
        callback: (items: Record<string, unknown>) => void,
      ) => void;
      set: (
        items: Record<string, unknown>,
        callback: () => void,
      ) => void;
    };
  };
  readonly runtime: {
    readonly onInstalled: {
      addListener: (callback: () => void) => void;
    };
    readonly onMessage: {
      addListener: (
        callback: (
          message: unknown,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | void,
      ) => void;
    };
  };
};

const STORAGE_KEYS = {
  agent: "smartHomeAgentConfig",
  automation: "smartHomeAutomationConfig",
  plan: "smartHomePlanOverrides",
} as const;

type StoredValues = {
  [STORAGE_KEYS.agent]?: Partial<SmartHomeGatewayOptions>;
  [STORAGE_KEYS.automation]?: SmartHomeAutomationOptions["config"];
  [STORAGE_KEYS.plan]?: Partial<SmartHomePlan> | null;
};

const storageGet = (): Promise<StoredValues> =>
  new Promise((resolve) => {
    chrome.storage.local.get(
      [STORAGE_KEYS.agent, STORAGE_KEYS.automation, STORAGE_KEYS.plan],
      (items: Record<string, unknown>) => resolve(items as StoredValues),
    );
  });

const storageSet = (items: Partial<StoredValues>): Promise<void> =>
  new Promise((resolve) => {
    chrome.storage.local.set(items as Record<string, unknown>, () => resolve());
  });

const ensureAgentConfig = (
  config?: Partial<SmartHomeGatewayOptions>,
): SmartHomeGatewayOptions => {
  if (!config) {
    throw new Error(
      "Missing smartHomeAgentConfig in chrome.storage.local. Populate it with Conduit credentials before running the automation.",
    );
  }

  const required: Array<keyof SmartHomeGatewayOptions> = [
    "baseUrl",
    "tenantId",
    "tenantApiKey",
    "agentId",
    "agentPrivateKey",
  ];

  for (const key of required) {
    if (!config[key]) {
      throw new Error(`Missing required agent config value: ${key as string}`);
    }
  }

  return config as SmartHomeGatewayOptions;
};

const ensureAutomationConfig = (
  config?: SmartHomeAutomationOptions["config"],
): SmartHomeAutomationOptions["config"] => {
  if (config) {
    return config;
  }

  return {
    apiBaseUrl: DEFAULT_AUTOMATION_CONFIG.apiBaseUrl,
    currency: DEFAULT_AUTOMATION_CONFIG.currency,
    dryRun: true,
  } satisfies SmartHomeAutomationOptions["config"];
};

const runAutomation = async (
  trigger: string,
): Promise<SmartHomeRunSummary> => {
  const settings = await storageGet();
  const agentConfig = ensureAgentConfig(settings[STORAGE_KEYS.agent]);
  const automationConfig = ensureAutomationConfig(settings[STORAGE_KEYS.automation]);
  const planOverride = settings[STORAGE_KEYS.plan] ?? undefined;

  const workflow = createSmartHomeWorkflow(agentConfig, {
    config: automationConfig,
  });

  const summary = await workflow.run(planOverride ?? undefined);

  const mergedPlan = mergeSmartHomePlan(planOverride ?? undefined);

  console.groupCollapsed(
    `[smart-home] Automation completed (trigger="${trigger}", dryRun=${summary.results.some((result) => result.dryRun)})`,
  );
  console.log("Plan", mergedPlan);
  console.log("Summary", summary);
  console.groupEnd();

  return summary;
};

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await storageGet();

  if (!settings[STORAGE_KEYS.automation]) {
    await storageSet({
      [STORAGE_KEYS.automation]: {
        apiBaseUrl: DEFAULT_AUTOMATION_CONFIG.apiBaseUrl,
        currency: DEFAULT_AUTOMATION_CONFIG.currency,
        dryRun: true,
      },
    });
  }

  if (!settings[STORAGE_KEYS.plan]) {
    await storageSet({ [STORAGE_KEYS.plan]: null });
  }
});

type AutomationMessage = {
  readonly type: "smart-home/run";
  readonly trigger?: string;
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const parsed = message as AutomationMessage | undefined;

  if (!parsed || parsed.type !== "smart-home/run") {
    return false;
  }

  runAutomation(parsed.trigger ?? "unspecified")
    .then((summary) => sendResponse({ ok: true, summary }))
    .catch((error: unknown) => {
      console.error("[smart-home] Automation failed", error);
      sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    });

  return true;
});
