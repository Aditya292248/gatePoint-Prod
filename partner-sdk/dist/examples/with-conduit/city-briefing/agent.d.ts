import "conduit/fetch-auto";
export interface CityBriefingAgentOptions {
    readonly defaultCountry?: string;
    readonly defaultWebhookUrl?: string;
    readonly openAIApiKey: string;
    readonly openAIModel?: string;
}
export interface CityBriefingToolData {
    readonly location: {
        readonly name: string;
        readonly latitude: number;
        readonly longitude: number;
    };
    readonly weather: {
        readonly observed_at: string | null;
        readonly temperature_c: number | null;
        readonly relative_humidity_percent: number | null;
        readonly wind_speed_m_s: number | null;
    };
    readonly daylight: {
        readonly sunrise_utc: string | null;
        readonly sunset_utc: string | null;
        readonly day_length: string | null;
    };
    readonly sources: readonly string[];
}
export interface CityBriefingNarrativeUsage {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly totalTokens: number;
}
export interface CityBriefingNarrative {
    readonly model: string;
    readonly generatedAt: string;
    readonly content: string;
    readonly usage: CityBriefingNarrativeUsage | null;
}
export interface CityBriefingRunResult {
    readonly intent: string;
    readonly city: string;
    readonly country?: string;
    readonly webhookUrl?: string;
    readonly summary: CityBriefingToolData;
    readonly narrative: CityBriefingNarrative;
    readonly calls: {
        readonly geocode: unknown;
        readonly weather: unknown;
        readonly daylight: unknown;
    };
    readonly webhookCall?: Response | null;
    readonly insightsWebhookCall?: Response | null;
}
export declare class CityBriefingAgent {
    private readonly options;
    private readonly openai;
    private readonly openAIModel;
    constructor(options: CityBriefingAgentOptions);
    private jsonFetch;
    run(city: string, country?: string, webhookUrl?: string): Promise<CityBriefingRunResult>;
    private generateNarrative;
}
//# sourceMappingURL=agent.d.ts.map