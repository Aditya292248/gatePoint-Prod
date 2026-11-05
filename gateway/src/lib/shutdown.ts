import type { Server } from "http";

import type { Logger } from "./logger";

export interface ShutdownOptions {
  server: Pick<Server, "close" | "closeIdleConnections">;
  /** Releases resources after the server has stopped, e.g. prisma.$disconnect(). */
  disconnect: () => Promise<void>;
  logger: Logger;
  /** Upper bound for draining requests plus disconnect; past it the process exits 1. */
  timeoutMs: number;
  /** process.exit in production; a spy in tests. */
  exit: (code: number) => void;
  /** Runs first, before the server stops accepting connections (flips /readyz to 503). */
  onShutdownStart?: () => void;
}

/**
 * Returns the handler for SIGTERM and SIGINT. The first signal:
 *
 * 1. marks the process as shutting down (so /readyz answers 503),
 * 2. stops accepting connections and closes idle keep-alive sockets (server.close only
 *    waits for sockets that are in use, but idle ones would otherwise hold it open),
 * 3. once in-flight requests have finished, disconnects Prisma and exits 0.
 *
 * If that takes longer than timeoutMs, it logs and exits 1. A second signal during
 * shutdown (e.g. pressing Ctrl-C twice) exits 1 immediately.
 */
export function createShutdownHandler(options: ShutdownOptions): (signal: string) => void {
  const { server, disconnect, logger, timeoutMs, exit } = options;
  let started = false;

  return (signal: string) => {
    if (started) {
      logger.warn({ signal }, `Received ${signal} again during shutdown; exiting immediately`);
      exit(1);
      return;
    }
    started = true;
    options.onShutdownStart?.();

    logger.info({ signal, timeoutMs }, `Received ${signal}; draining in-flight requests`);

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
}
