import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withTimeout } from "./health";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("withTimeout", () => {
  it("rejects when the promise does not settle in time (a hung database connection)", async () => {
    const pending = withTimeout(new Promise(() => {}), 2_000);
    const assertion = expect(pending).rejects.toThrow("timed out after 2000 ms");

    await vi.advanceTimersByTimeAsync(2_000);
    await assertion;
  });

  it("resolves with the value and clears its timer when the promise is fast", async () => {
    await expect(withTimeout(Promise.resolve("pong"), 2_000)).resolves.toBe("pong");
    expect(vi.getTimerCount()).toBe(0);
  });
});
