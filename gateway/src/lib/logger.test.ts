import { describe, expect, it } from "vitest";

import { createLogger } from "./logger";

function capture() {
  const lines: string[] = [];
  const logger = createLogger({ level: "trace", destination: { write: (line: string) => lines.push(line) } });
  return { logger, output: () => lines.join("") };
}

describe("logger redaction", () => {
  it("censors credential fields at the top level and one level down", () => {
    const { logger, output } = capture();

    logger.info(
      {
        refreshToken: "secret-refresh-1",
        secret: "secret-value-2",
        authorization: "Bearer secret-bearer-3",
        tokens: { access_token: "secret-access-4", refresh_token: "secret-refresh-5", id_token: "secret-id-6" },
        connection: { accessToken: "secret-access-7" },
        ownerId: "conn-1",
      },
      "token refreshed",
    );

    const line = JSON.parse(output()) as Record<string, unknown>;
    expect(output()).not.toMatch(/secret-/);
    expect(line).toMatchObject({
      refreshToken: "[REDACTED]",
      secret: "[REDACTED]",
      authorization: "[REDACTED]",
      tokens: { access_token: "[REDACTED]", refresh_token: "[REDACTED]", id_token: "[REDACTED]" },
      connection: { accessToken: "[REDACTED]" },
      ownerId: "conn-1",
    });
  });

  it("censors credential request headers", () => {
    const { logger, output } = capture();

    logger.info({ req: { headers: { authorization: "Bearer secret-header", "x-request-id": "abc" } } }, "request");

    expect(output()).not.toContain("secret-header");
    expect(output()).toContain('"x-request-id":"abc"');
  });
});
