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
export declare const DEFAULT_AUTOMATION_CONFIG: AutomationConfig;
export declare const DEFAULT_SMART_HOME_PLAN: SmartHomePlan;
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
declare const mergeAutomationConfig: (overrides: SmartHomeAutomationOptions["config"]) => AutomationConfig;
declare const mergePlan: (override?: Partial<SmartHomePlan>) => SmartHomePlan;
declare class SmartHomeAutomationWorkflow {
    private readonly config;
    constructor(config: AutomationConfig);
    run(planOverride?: Partial<SmartHomePlan>): Promise<SmartHomeRunSummary>;
    private dispatch;
}
export declare const createSmartHomeWorkflow: (options: SmartHomeGatewayOptions, workflowOptions?: SmartHomeAutomationOptions) => SmartHomeAutomationWorkflow;
export declare const runSmartHomeAutomation: (options: SmartHomeAutomationRunOptions) => Promise<SmartHomeRunSummary>;
export { mergePlan as mergeSmartHomePlan, mergeAutomationConfig };
//# sourceMappingURL=agent.d.ts.map