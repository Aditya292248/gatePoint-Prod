import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLogger } from "./logger";
import { createShutdownHandler, type ShutdownOptions } from "./shutdown";

/** Stands in for http.Server; `finishRequests` plays the last in-flight request ending. */
function fakeServer() {
  let onClosed: ((error?: Error) => void) | undefined;
  const server = {
    close: vi.fn((callback?: (error?: Error) => void) => {
      onClosed = callback;
      return server;
    }),
    closeIdleConnections: vi.fn(),
  };
  return { server, finishRequests: () => onClosed?.() };
}

function setup(overrides: Partial<ShutdownOptions> = {}) {
  const { server, finishRequests } = fakeServer();
  const lines: string[] = [];
  const options = {
    server: server as unknown as ShutdownOptions["server"],
    disconnect: vi.fn(() => Promise.resolve()),
    logger: createLogger({ level: "info", destination: { write: (line: string) => lines.push(line) } }),
    timeoutMs: 1_000,
    exit: vi.fn(),
    onShutdownStart: vi.fn(),
    ...overrides,
  };
  const messages = () => lines.map((line) => (JSON.parse(line) as { msg: string }).msg);
  return { ...options, server, finishRequests, messages, shutdown: createShutdownHandler(options) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createShutdownHandler", () => {
  it("stops accepting connections, waits for in-flight requests, disconnects and exits 0", async () => {
    const ctx = setup();

    ctx.shutdown("SIGTERM");

    expect(ctx.onShutdownStart).toHaveBeenCalledTimes(1);
    expect(ctx.server.close).toHaveBeenCalledTimes(1);
    expect(ctx.server.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(ctx.disconnect).not.toHaveBeenCalled();
    expect(ctx.exit).not.toHaveBeenCalled();

    ctx.finishRequests();
    await vi.waitFor(() => expect(ctx.exit).toHaveBeenCalledWith(0));

    expect(ctx.disconnect).toHaveBeenCalledTimes(1);
    expect(ctx.messages()).toEqual(["Received SIGTERM; draining in-flight requests", "Shutdown complete"]);

    // The timeout was cleared, so it cannot fire a late exit(1).
    vi.advanceTimersByTime(5_000);
    expect(ctx.exit).toHaveBeenCalledTimes(1);
  });

  it("exits 1 with a log line when requests do not finish within the timeout", () => {
    const ctx = setup({ timeoutMs: 1_000 });

    ctx.shutdown("SIGTERM");
    vi.advanceTimersByTime(999);
    expect(ctx.exit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(ctx.exit).toHaveBeenCalledWith(1);
    expect(ctx.disconnect).not.toHaveBeenCalled();
    expect(ctx.messages()).toContain("Graceful shutdown did not finish within 1000 ms; exiting");
  });

  it("keeps serving for drainDelayMs after the signal before closing the server", async () => {
    const ctx = setup({ drainDelayMs: 5_000, timeoutMs: 1_000 });

    ctx.shutdown("SIGTERM");

    // Readiness flips at once, while the server still accepts connections.
    expect(ctx.onShutdownStart).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4_999);
    expect(ctx.server.close).not.toHaveBeenCalled();
    // The shutdown timeout counts from close(), so a long drain does not trip it.
    expect(ctx.exit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(ctx.server.close).toHaveBeenCalledTimes(1);
    expect(ctx.server.closeIdleConnections).toHaveBeenCalledTimes(1);

    ctx.finishRequests();
    await vi.waitFor(() => expect(ctx.exit).toHaveBeenCalledWith(0));
    expect(ctx.messages()).toEqual([
      "Received SIGTERM; /readyz answers 503, closing in 5000 ms",
      "Closing the server; draining in-flight requests",
      "Shutdown complete",
    ]);
  });

  it("exits 1 when disconnecting fails", async () => {
    const ctx = setup({ disconnect: vi.fn(() => Promise.reject(new Error("engine gone"))) });

    ctx.shutdown("SIGINT");
    ctx.finishRequests();

    await vi.waitFor(() => expect(ctx.exit).toHaveBeenCalledWith(1));
  });

  it("exits 1 immediately on a second signal", () => {
    const ctx = setup();

    ctx.shutdown("SIGINT");
    ctx.shutdown("SIGINT");

    expect(ctx.exit).toHaveBeenCalledWith(1);
    expect(ctx.server.close).toHaveBeenCalledTimes(1);
  });
});
