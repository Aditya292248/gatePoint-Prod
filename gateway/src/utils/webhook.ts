import { createHmac } from "crypto";
import type { ToolCall } from "@prisma/client";
import { getConfig } from "../config";
import { logger } from "../lib/logger";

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
    args?: unknown;
    meta?: unknown;
    result?: unknown;
  };
}

/** POSTs `payload` to WEBHOOK_URL, signed with WEBHOOK_SECRET when set. One attempt; failures are logged. */
export async function sendWebhook(payload: WebhookPayload): Promise<void> {
  const { env } = getConfig();
  if (!env.WEBHOOK_URL) {
    logger.debug("No WEBHOOK_URL configured; webhook skipped");
    return;
  }

  try {
    const body = JSON.stringify(payload);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Gatepoint-Gateway/1.0",
    };

    if (env.WEBHOOK_SECRET) {
      const signature = createHmac("sha256", env.WEBHOOK_SECRET).update(body).digest("hex");
      headers["X-Webhook-Signature"] = signature;
    }

    logger.info({ event: payload.event, toolCallId: payload.data.toolCallId }, "Sending webhook");

    const response = await fetch(env.WEBHOOK_URL, {
      method: "POST",
      headers,
      body,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "Unable to read error");
      logger.error({ event: payload.event, status: response.status, body: errorText }, "Webhook refused");
      return;
    }

    logger.info({ event: payload.event }, "Webhook sent");
  } catch (error) {
    logger.error({ event: payload.event, err: error }, "Webhook failed");
  }
}

/**
 * The webhook for a reviewer's decision in the dashboard (one approval, or each of a run's), sent in
 * the background: a failure is logged and never undoes the decision.
 */
export function sendDecisionWebhook(
  decision: "approved" | "denied",
  toolCall: Pick<ToolCall, "id" | "tenantId" | "agentId" | "toolId" | "status" | "args" | "meta" | "response">,
): void {
  sendWebhook({
    event: decision === "approved" ? "approval.approved" : "approval.denied",
    timestamp: new Date().toISOString(),
    data: {
      toolCallId: toolCall.id,
      tenantId: toolCall.tenantId,
      agentId: toolCall.agentId,
      toolId: toolCall.toolId,
      status: toolCall.status,
      args: toolCall.args,
      meta: toolCall.meta,
      result: toolCall.response,
    },
  }).catch((error) => {
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      "Failed to send the approval webhook",
    );
  });
}
