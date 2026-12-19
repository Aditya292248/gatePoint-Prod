// Gmail's error mapping for the cases connectorRegistry.test.ts does not cover. The REST client
// already refreshed and retried once after a 401 (gmailRestClient.ts), so a 401 that reaches here
// means Google no longer accepts the connection.
import { GmailApiError } from "@gatepoint/connectors";
import { describe, expect, it } from "vitest";

import { gmailUpstreamFailure } from "./gmail";

describe("Gmail's upstream error mapping", () => {
  it("asks for a reconnect when the token is still refused after the refresh", () => {
    expect(gmailUpstreamFailure(new GmailApiError(401, "Invalid Credentials"))).toEqual({
      code: "connection_required",
      message: "Gmail rejected the connection's token; reconnect Google.",
    });
  });

  it("reports a 403 (missing scope) and a 429 as failed, not as a broken connection", () => {
    expect(gmailUpstreamFailure(new GmailApiError(403, "Insufficient Permission"))?.code).toBe("upstream_error");
    expect(gmailUpstreamFailure(new GmailApiError(429, "Rate Limit Exceeded"))?.code).toBe("upstream_error");
  });
});
