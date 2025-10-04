import { OpenAI } from "openai";

import { ConduitClient } from "../client";
import { derivePublicKeyB64Url } from "../crypto";

export interface ExampleGatewayAgentOptions {
  readonly baseUrl: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly agentPrivateKey: string;
  readonly tenantApiKey: string; // Required for agent registration
  readonly openAiApiKey: string;
  readonly toolId: string;
  readonly toolMeta?: Record<string, unknown>;
  readonly model?: string;
  readonly instructionTemplate?: string;
}

export interface ExampleRunResult {
  readonly intent: string;
  readonly args: unknown;
  readonly toolResponse: unknown;
  readonly modelResponse: string;
}

export class ExampleGatewayAgent {
  private readonly client: ConduitClient;

  private readonly openai: OpenAI;

  private registered = false;

  constructor(private readonly options: ExampleGatewayAgentOptions) {
    this.client = new ConduitClient({
      baseUrl: options.baseUrl,
      tenantId: options.tenantId,
      agentId: options.agentId,
      agentPrivateKey: options.agentPrivateKey,
      tenantApiKey: options.tenantApiKey,
    });

    this.openai = new OpenAI({ apiKey: options.openAiApiKey });
  }

  private async ensureRegistered(): Promise<void> {
    if (this.registered) {
      return;
    }

    await this.client.registerAgent();

    try {
      const publicKey = await derivePublicKeyB64Url(this.options.agentPrivateKey);
      await this.client.issueCertificate(publicKey);
    } catch (error) {
      // Certificate issuance is optional; surface configuration issues but do not fail the run.
      if (process.env.DEBUG?.toLowerCase() === "true") {
        console.warn("[ExampleGatewayAgent] certificate issuance failed", error);
      }
    }

    this.registered = true;
  }

  private buildPrompt(userPrompt: string): string {
    if (this.options.instructionTemplate) {
      return this.options.instructionTemplate.replace("{{prompt}}", userPrompt);
    }

    return `You are an autonomous agent that must interact with the Conduit gateway. ` +
      `The user prompt is: ${userPrompt}. ` +
      `Respond with a strict JSON object: {"intent": string, "args": object}. ` +
      `Do not include any markdown or commentary.`;
  }

  private parseModelResponse(content: string): { intent: string; args: unknown } {
    try {
      const parsed = JSON.parse(content) as { intent?: string; args?: unknown };

      if (!parsed.intent) {
        throw new Error("Model response missing intent");
      }

      return { intent: parsed.intent, args: parsed.args };
    } catch (error) {
      throw new Error(`Failed to parse model response as JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async runOnce(userPrompt: string): Promise<ExampleRunResult> {
    await this.ensureRegistered();

    const systemPrompt = this.buildPrompt(userPrompt);
    const model = this.options.model ?? "gpt-4o-mini";

    const completion = await this.openai.chat.completions.create({
      model,
      messages: [
        { role: "system", content: "You translate user requests into Conduit intents." },
        { role: "user", content: systemPrompt },
      ],
      temperature: 0,
    });

    const message = completion.choices[0]?.message?.content;

    if (!message) {
      throw new Error("OpenAI response did not include content");
    }

    const { intent, args } = this.parseModelResponse(message);

    const toolResponse = await this.client.submitIntent(intent, this.options.toolId, args, this.options.toolMeta);

    return {
      intent,
      args,
      toolResponse,
      modelResponse: message,
    };
  }
}
