/**
 * Middleware for requests Slack sends to the gateway (/v1/slack/*: interactivity, events).
 * No such route exists yet; app.ts mounts slackRawBody on /v1/slack so that when one is added,
 * its signature is checked over the exact bytes Slack sent, not a re-serialized parse.
 */
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";

import { providerConfig } from "../providers/credentials";
import { HttpError } from "../lib/errors";
import { verifySlackSignature } from "./signature";

export const SLACK_ROUTE_PREFIX = "/v1/slack";

/** Slack's interactivity payloads are well under this; events can carry a little more. */
export const SLACK_RAW_BODY_LIMIT = "64kb";

const rawParser = express.raw({ type: () => true, limit: SLACK_RAW_BODY_LIMIT });

/**
 * Reads the body as raw bytes (any content type) into req.rawBody (UTF-8) and req.body (a
 * Buffer). Mounted before the global JSON parser, which then skips the request: Slack sends
 * application/x-www-form-urlencoded and JSON, and both must be verified unparsed.
 */
export function slackRawBody(req: Request, res: Response, next: NextFunction): void {
  rawParser(req, res, (error?: unknown) => {
    if (error) {
      next(error);
      return;
    }
    req.rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    next();
  });
}

/**
 * Refuses a request whose X-Slack-Signature does not verify: 401 invalid_slack_signature (the
 * reason is logged, not returned), or 503 slack_not_configured without a signing secret. Runs
 * after slackRawBody. `options` are for tests.
 */
export function requireSlackSignature(
  options: { signingSecret?: () => string | null; now?: () => number } = {},
): RequestHandler {
  const signingSecret = options.signingSecret ?? (() => providerConfig("slack")?.signingSecret ?? null);
  const now = options.now ?? Date.now;

  return function verifySlackRequest(req: Request, _res: Response, next: NextFunction): void {
    const secret = signingSecret();
    if (!secret) {
      next(
        new HttpError(
          503,
          "slack_not_configured",
          "Slack is not configured on this gateway: set SLACK_SIGNING_SECRET.",
        ),
      );
      return;
    }
    if (req.rawBody === undefined) {
      next(new Error("slackRawBody must run before requireSlackSignature."));
      return;
    }
    // The bytes themselves where available: a UTF-8 round trip could alter invalid sequences.
    const body: string | Buffer = Buffer.isBuffer(req.body) ? req.body : req.rawBody;
    const result = verifySlackSignature(body, req.headers, secret, now());
    if (!result.ok) {
      req.log?.warn({ reason: result.reason }, "Slack request signature refused");
      next(new HttpError(401, "invalid_slack_signature", "The request is not signed by Slack."));
      return;
    }
    next();
  };
}
