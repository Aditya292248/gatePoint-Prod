import type { RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";

export const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * Builds a per-IP fixed-window limiter that answers with the gateway's error
 * shape. Uses the default in-memory store, so counts are per process.
 */
export function createRateLimiter(options: { limit: number; windowMs?: number }): RequestHandler {
  const windowMs = options.windowMs ?? RATE_LIMIT_WINDOW_MS;
  return rateLimit({
    windowMs,
    limit: options.limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    handler: (req, res, _next, opts) => {
      const resetTime = (req as { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const retryAfterSeconds = resetTime
        ? Math.max(0, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.ceil(windowMs / 1000);
      res.status(opts.statusCode).json({
        error: {
          code: "rate_limited",
          message: "Too many requests. Try again later.",
          details: { retryAfterSeconds },
        },
      });
    },
  });
}
