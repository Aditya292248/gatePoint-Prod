// Sending email: sign-up verification, password reset and workspace invitations. Through Resend's
// HTTP API when RESEND_API_KEY and EMAIL_FROM are set (config.ts); otherwise each email is logged
// instead, by address and subject only, because the body carries a single-use link.
import { getConfig } from "../config";
import { logger } from "../lib/logger";

const RESEND_URL = "https://api.resend.com/emails";
const SEND_TIMEOUT_MS = 10_000;

export interface Email {
  to: string;
  subject: string;
  text: string;
}

/** Whether emails are sent (true) or only logged (false). */
export function emailConfigured(): boolean {
  return getConfig().email !== null;
}

/** Sends `email`, or logs it when sending is not configured. Throws when Resend refuses it or cannot be reached. */
export async function sendEmail(email: Email): Promise<void> {
  const config = getConfig().email;
  if (!config) {
    logger.info({ to: email.to, subject: email.subject }, "Email not sent: RESEND_API_KEY is not set");
    return;
  }
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.from, to: [email.to], subject: email.subject, text: email.text }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`Resend refused the email (HTTP ${response.status}): ${detail}`);
  }
  logger.info({ to: email.to, subject: email.subject }, "Email sent");
}
