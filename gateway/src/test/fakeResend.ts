// Stands in for Resend's send endpoint (services/email.ts) by replacing global fetch; every other
// request goes to the real fetch. Records what each email would have said.
import { vi } from "vitest";

export const RESEND_URL = "https://api.resend.com/emails";

export interface SentEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  authorization: string | null;
}

export function stubResend() {
  const sent: SentEmail[] = [];
  let status = 200;
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== RESEND_URL) return realFetch(input, init);
    const body = JSON.parse(String(init?.body)) as { from: string; to: string[]; subject: string; text: string };
    if (status !== 200) return new Response(JSON.stringify({ message: "refused" }), { status });
    sent.push({
      from: body.from,
      to: body.to[0],
      subject: body.subject,
      text: body.text,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify({ id: `email-${sent.length}` }), { status: 200 });
  });
  return {
    sent,
    /** The emails sent to `address`, in order. */
    to: (address: string) => sent.filter((email) => email.to === address),
    /** Answers every send with `next` from now on (200 sends again). */
    answer(next: number) {
      status = next;
    },
  };
}

/** The token in an emailed link such as <web app>/verify-email#token=gpet_... */
export function tokenIn(text: string): string {
  const match = /#token=(gpet_[A-Za-z0-9_-]+)/.exec(text);
  if (!match) throw new Error(`No link in: ${text}`);
  return match[1];
}
