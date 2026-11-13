// slackRawBody + requireSlackSignature in front of a stand-in /v1/slack route (the real ones come
// with the interactivity PR). Negative cases: a tampered body, a wrong secret and a stale
// timestamp are refused with 401; no signing secret means 503.
import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { requireSlackSignature, slackRawBody } from "./requests";
import { computeSlackSignature } from "./signature";

const SECRET = "test-signing-secret";
const NOW_MS = 1_800_000_000_000;
const TIMESTAMP = String(NOW_MS / 1000);
const FORM = "payload=%7B%22type%22%3A%22block_actions%22%2C%22note%22%3A%22caf%C3%A9%22%7D";

function appWith(signingSecret: string | null) {
  const app = express();
  app.use("/v1/slack", slackRawBody);
  // The global parsers in app.ts come after slackRawBody and must leave these requests alone.
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.post(
    "/v1/slack/interactivity",
    requireSlackSignature({ signingSecret: () => signingSecret, now: () => NOW_MS }),
    (req, res) => {
      res.json({ rawBody: req.rawBody, bodyIsBuffer: Buffer.isBuffer(req.body) });
    },
  );
  // Four parameters: that is how Express recognizes an error handler.
  app.use(
    (
      err: { status?: number; code?: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(err.status ?? 500).json({ error: { code: err.code ?? "internal" } });
    },
  );
  return app;
}

function post(
  app: express.Express,
  body: string,
  signature: string,
  contentType = "application/x-www-form-urlencoded",
) {
  return request(app)
    .post("/v1/slack/interactivity")
    .set("Content-Type", contentType)
    .set("X-Slack-Request-Timestamp", TIMESTAMP)
    .set("X-Slack-Signature", signature)
    .send(body);
}

describe("Slack request verification", () => {
  it("passes a signed form post through with its exact raw body", async () => {
    const response = await post(appWith(SECRET), FORM, computeSlackSignature(FORM, TIMESTAMP, SECRET));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ rawBody: FORM, bodyIsBuffer: true });
  });

  it("keeps a JSON body raw too (Events API)", async () => {
    const json = '{"type":"url_verification","challenge":"abc"}';
    const response = await post(
      appWith(SECRET),
      json,
      computeSlackSignature(json, TIMESTAMP, SECRET),
      "application/json",
    );
    expect(response.status).toBe(200);
    expect(response.body.rawBody).toBe(json);
  });

  it("refuses a tampered body", async () => {
    const signature = computeSlackSignature(FORM, TIMESTAMP, SECRET);
    const response = await post(appWith(SECRET), FORM.replace("block_actions", "view_submission"), signature);
    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("invalid_slack_signature");
  });

  it("refuses a signature made with another secret", async () => {
    const response = await post(appWith(SECRET), FORM, computeSlackSignature(FORM, TIMESTAMP, "other-secret"));
    expect(response.status).toBe(401);
  });

  it("refuses a stale timestamp", async () => {
    const stale = String(Number(TIMESTAMP) - 301);
    const response = await request(appWith(SECRET))
      .post("/v1/slack/interactivity")
      .set("Content-Type", "application/x-www-form-urlencoded")
      .set("X-Slack-Request-Timestamp", stale)
      .set("X-Slack-Signature", computeSlackSignature(FORM, stale, SECRET))
      .send(FORM);
    expect(response.status).toBe(401);
  });

  it("answers 503 without a signing secret", async () => {
    const response = await post(appWith(null), FORM, computeSlackSignature(FORM, TIMESTAMP, SECRET));
    expect(response.status).toBe(503);
    expect(response.body.error.code).toBe("slack_not_configured");
  });
});
