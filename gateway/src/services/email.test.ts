import { afterEach, describe, expect, it, vi } from "vitest";

import { getConfig, type Config } from "../config";
import { logger } from "../lib/logger";
import { emailConfigured, sendEmail } from "./email";

vi.mock("../config", () => ({ getConfig: vi.fn() }));

const useEmailConfig = (email: Config["email"]) => vi.mocked(getConfig).mockReturnValue({ email } as Config);

const EMAIL = {
  to: "ada@example.test",
  subject: "Confirm your email address",
  text: "Open http://web.test/verify-email#token=gpet_the-secret",
};

describe("sendEmail", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("logs the address and subject, never the body with its link, when RESEND_API_KEY is not set", async () => {
    useEmailConfig(null);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);

    await sendEmail(EMAIL);

    expect(emailConfigured()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      { to: EMAIL.to, subject: EMAIL.subject },
      "Email not sent: RESEND_API_KEY is not set",
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain("gpet_");
  });

  it("posts the email to Resend with the API key, the From address and a text part", async () => {
    useEmailConfig({ apiKey: "re_test_key", from: "Gatepoint <noreply@mail.example.test>" });
    const fetch = vi.fn().mockResolvedValue(new Response('{"id":"e1"}', { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(logger, "info").mockImplementation(() => undefined);

    await sendEmail(EMAIL);

    expect(emailConfigured()).toBe(true);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer re_test_key" });
    expect(JSON.parse(String(init.body))).toEqual({
      from: "Gatepoint <noreply@mail.example.test>",
      to: [EMAIL.to],
      subject: EMAIL.subject,
      text: EMAIL.text,
    });
  });

  it("throws with Resend's status when it refuses the email", async () => {
    useEmailConfig({ apiKey: "re_test_key", from: "noreply@mail.example.test" });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response('{"message":"The domain is not verified"}', { status: 403 })),
    );

    await expect(sendEmail(EMAIL)).rejects.toThrow("Resend refused the email (HTTP 403)");
  });
});
