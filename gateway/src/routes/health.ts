import { Router, type Request, type Response } from "express";

export const DEFAULT_READINESS_TIMEOUT_MS = 2_000;

export interface HealthOptions {
  /** Resolves when the database answers; rejects (or never settles) when it does not. */
  checkDb: () => Promise<unknown>;
  /** True once the server has started shutting down. */
  isShuttingDown: () => boolean;
  /** How long /readyz waits for checkDb before answering 503. */
  readinessTimeoutMs?: number;
}

/** Rejects if `promise` has not settled after `ms`, and always clears its timer. */
export async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Health endpoints. None of them need credentials, and they are mounted outside every
 * rate limiter and CSRF check (both are scoped to specific /v1 paths or routes).
 *
 * - GET /health: the original endpoint, kept unchanged for docker-compose and existing users.
 * - GET /healthz: liveness. The process is up and serving HTTP; never touches the database.
 * - GET /readyz: readiness. The database answers within the timeout and the server is not
 *   shutting down. An orchestrator should only route traffic while this returns 200.
 */
export function createHealthRouter(options: HealthOptions): Router {
  const router = Router();
  const timeoutMs = options.readinessTimeoutMs ?? DEFAULT_READINESS_TIMEOUT_MS;

  router.get("/health", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });

  router.get("/healthz", (_req: Request, res: Response) => {
    res.json({ status: "ok" });
  });

  router.get("/readyz", (req: Request, res: Response) => {
    if (options.isShuttingDown()) {
      res.status(503).json({ status: "not_ready" });
      return;
    }

    // Not wrapped in asyncHandler: every outcome is answered here, and the failure
    // detail goes to the log rather than to an unauthenticated caller. The extra
    // .then turns a checkDb that throws synchronously into a rejection.
    withTimeout(Promise.resolve().then(options.checkDb), timeoutMs).then(
      () => {
        res.json({ status: "ready" });
      },
      (error: unknown) => {
        req.log.warn({ err: error }, "Readiness check failed: database unreachable");
        res.status(503).json({ status: "not_ready" });
      },
    );
  });

  return router;
}
