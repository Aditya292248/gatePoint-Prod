import type { Server } from "http";

import type { Logger } from "./logger";

export interface ShutdownOptions {
  server: Pick<Server, "close" | "closeIdleConnections">;
  /** Releases resources after the server has stopped, e.g. prisma.$disconnect(). */
  disconnect: () => Promise<void>;
  logger: Logger;
  /**
   * Upper bound for in-flight requests plus disconnect, counted from server.close();
   * past it the process exits 1. The container's stop grace period must exceed
   * drainDelayMs + timeoutMs, or SIGKILL arrives first and this never fires.
   */
  timeoutMs: number;
  /**
   * How long to keep serving after the signal, with /readyz answering 503, before
   * server.close(). Gives a load balancer time to see the 503 and stop routing here;
   * without it the first thing a probe sees is a refused connection. Default 0.
   */
  drainDelayMs?: number;
  /** process.exit in production; a spy in tests. */
  exit: (code: number) => void;
  /** Runs first, before the server stops accepting connections (flips /readyz to 503). */
  onShutdownStart?: () => void;
}

/**
 * Returns the handler for SIGTERM and SIGINT. The first signal:
 *
 * 1. marks the process as shutting down (so /readyz answers 503),
 * 2. keeps serving for drainDelayMs, if set, so load balancers can notice the 503,
 * 3. stops accepting connections and closes idle keep-alive sockets (server.close only
 *    waits for sockets that are in use, but idle ones would otherwise hold it open),
 * 4. once in-flight requests have finished, disconnects Prisma and exits 0.
 *
 * If step 4 takes longer than timeoutMs, it logs and exits 1. A second signal during
 * shutdown (e.g. pressing Ctrl-C twice) exits 1 immediately.
 */
export function createShutdownHandler(options: ShutdownOptions): (signal: string) => void {
  const { server, disconnect, logger, timeoutMs, exit } = options;
  const drainDelayMs = options.drainDelayMs ?? 0;
  let started = false;

  const closeServer = (message: string, signal: string) => {
    logger.info({ signal, timeoutMs }, message);

    const timer = setTimeout(() => {
      logger.error({ timeoutMs }, `Graceful shutdown did not finish within ${timeoutMs} ms; exiting`);
      exit(1);
    }, timeoutMs);

    server.close((closeError) => {
      if (closeError) {
        logger.warn({ err: closeError }, "HTTP server was not running when shutdown started");
      }

      disconnect().then(
        () => {
          clearTimeout(timer);
          logger.info("Shutdown complete");
          exit(0);
        },
        (error: unknown) => {
          clearTimeout(timer);
          logger.error({ err: error }, "Failed to disconnect from the database during shutdown");
          exit(1);
        },
      );
    });
    server.closeIdleConnections();
  };

  return (signal: string) => {
    if (started) {
      logger.warn({ signal }, `Received ${signal} again during shutdown; exiting immediately`);
      exit(1);
      return;
    }
    started = true;
    options.onShutdownStart?.();

    if (drainDelayMs === 0) {
      closeServer(`Received ${signal}; draining in-flight requests`, signal);
      return;
    }

    logger.info({ signal, drainDelayMs }, `Received ${signal}; /readyz answers 503, closing in ${drainDelayMs} ms`);
    setTimeout(() => closeServer("Closing the server; draining in-flight requests", signal), drainDelayMs);
  };
}
