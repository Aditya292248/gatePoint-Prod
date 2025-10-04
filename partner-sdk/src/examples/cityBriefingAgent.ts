import { randomUUID } from "crypto";

import { ConduitClient, type ToolCallResult } from "../client";
import { derivePublicKeyB64Url } from "../crypto";

export interface CityBriefingAgentOptions {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly agentPrivateKey: string;
  readonly tenantApiKey: string;
  readonly toolId: string;
  readonly defaultCountry?: string;
  readonly defaultWebhookUrl?: string;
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
  readonly air_quality: {
    readonly parameter: string | null;
    readonly value: number | null;
    readonly unit: string | null;
    readonly last_updated: string | null;
  } | null;
  readonly daylight: {
    readonly sunrise_utc: string | null;
    readonly sunset_utc: string | null;
    readonly day_length: string | null;
  };
  readonly sources: readonly string[];
}

export interface CityBriefingRunResult {
  readonly intent: string;
  readonly city: string;
  readonly country?: string;
  readonly webhookUrl?: string;
  readonly result: ToolCallResult<CityBriefingToolData>;
}

export class CityBriefingAgent {
  private readonly client: ConduitClient;

  private registered = false;

  constructor(private readonly options: CityBriefingAgentOptions) {
    this.client = new ConduitClient({
      baseUrl: options.baseUrl,
      tenantId: options.tenantId,
      agentId: options.agentId,
      agentPrivateKey: options.agentPrivateKey,
      tenantApiKey: options.tenantApiKey,
    });
  }

  private async ensureRegistered(): Promise<void> {
    if (this.registered) {
      return;
    }

    await this.client.registerAgent();

    const publicKey = await derivePublicKeyB64Url(this.options.agentPrivateKey);
    await this.client.issueCertificate(publicKey);

    this.registered = true;
  }

  async run(city: string, country?: string, webhookUrl?: string): Promise<CityBriefingRunResult> {
    await this.ensureRegistered();

    const resolvedCountry = country ?? this.options.defaultCountry;
    const resolvedWebhook = webhookUrl ?? this.options.defaultWebhookUrl;
    const intent = "city_briefing";

    const response = await this.client.submitIntent<CityBriefingToolData>(
      intent,
      this.options.toolId,
      {
        city,
        ...(resolvedCountry ? { country: resolvedCountry } : {}),
        ...(resolvedWebhook ? { webhook_url: resolvedWebhook } : {}),
      },
      {
        correlation_id: randomUUID(),
        requested_at: new Date().toISOString(),
      },
    );

    return {
      intent,
      city,
      country: resolvedCountry,
      webhookUrl: resolvedWebhook,
      result: response.result,
    };
  }
}
