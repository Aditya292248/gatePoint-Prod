import { createHmac } from "crypto";
import { env } from "../env";

export type WebhookEventType = "approval.approved" | "approval.denied";

export interface WebhookPayload {
  event: WebhookEventType;
  timestamp: string;
  data: {
    toolCallId: string;
    tenantId: string;
    agentId: string;
    toolId: string;
    status: string;
    args?: any;
    meta?: any;
    result?: any;
  };
}

/**
 * Sends a webhook notification to the configured webhook URL
 */
export async function sendWebhook(payload: WebhookPayload): Promise<void> {
  if (!env.WEBHOOK_URL) {
    console.log("[Webhook] No WEBHOOK_URL configured, skipping notification");
    return;
  }

  try {
    const body = JSON.stringify(payload);
    
    // Generate HMAC signature if webhook secret is configured
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Gatepoint-Gateway/1.0",
    };

    if (env.WEBHOOK_SECRET) {
      const signature = createHmac("sha256", env.WEBHOOK_SECRET)
        .update(body)
        .digest("hex");
      headers["X-Webhook-Signature"] = signature;
    }

    console.log(`[Webhook] Sending ${payload.event} notification for tool call ${payload.data.toolCallId}`);

    const response = await fetch(env.WEBHOOK_URL, {
      method: "POST",
      headers,
      body,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unable to read error");
      console.error(
        `[Webhook] Failed to send notification: ${response.status} ${response.statusText}`,
        errorText
      );
      return;
    }

    console.log(`[Webhook] Successfully sent ${payload.event} notification`);
  } catch (error) {
    console.error("[Webhook] Error sending webhook:", error);
  }
}

