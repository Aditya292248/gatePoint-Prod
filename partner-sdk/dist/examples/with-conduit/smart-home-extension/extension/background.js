import { DEFAULT_AUTOMATION_CONFIG, createSmartHomeWorkflow, mergeSmartHomePlan, } from "../agent.js";
const STORAGE_KEYS = {
    agent: "smartHomeAgentConfig",
    automation: "smartHomeAutomationConfig",
    plan: "smartHomePlanOverrides",
};
const storageGet = () => new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEYS.agent, STORAGE_KEYS.automation, STORAGE_KEYS.plan], (items) => resolve(items));
});
const storageSet = (items) => new Promise((resolve) => {
    chrome.storage.local.set(items, () => resolve());
});
const ensureAgentConfig = (config) => {
    if (!config) {
        throw new Error("Missing smartHomeAgentConfig in chrome.storage.local. Populate it with Conduit credentials before running the automation.");
    }
    const required = [
        "baseUrl",
        "tenantId",
        "tenantApiKey",
        "agentId",
        "agentPrivateKey",
    ];
    for (const key of required) {
        if (!config[key]) {
            throw new Error(`Missing required agent config value: ${key}`);
        }
    }
    return config;
};
const ensureAutomationConfig = (config) => {
    if (config) {
        return config;
    }
    return {
        apiBaseUrl: DEFAULT_AUTOMATION_CONFIG.apiBaseUrl,
        currency: DEFAULT_AUTOMATION_CONFIG.currency,
        dryRun: true,
    };
};
const runAutomation = async (trigger) => {
    const settings = await storageGet();
    const agentConfig = ensureAgentConfig(settings[STORAGE_KEYS.agent]);
    const automationConfig = ensureAutomationConfig(settings[STORAGE_KEYS.automation]);
    const planOverride = settings[STORAGE_KEYS.plan] ?? undefined;
    const workflow = createSmartHomeWorkflow(agentConfig, {
        config: automationConfig,
    });
    const summary = await workflow.run(planOverride ?? undefined);
    const mergedPlan = mergeSmartHomePlan(planOverride ?? undefined);
    console.groupCollapsed(`[smart-home] Automation completed (trigger="${trigger}", dryRun=${summary.results.some((result) => result.dryRun)})`);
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
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const parsed = message;
    if (!parsed || parsed.type !== "smart-home/run") {
        return false;
    }
    runAutomation(parsed.trigger ?? "unspecified")
        .then((summary) => sendResponse({ ok: true, summary }))
        .catch((error) => {
        console.error("[smart-home] Automation failed", error);
        sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
        });
    });
    return true;
});
