// providerConnectStatus and unfinishedConnectAttempts against a stand-in for the three tables they
// read: a provider is "connected" once any connection of it exists (or, for Slack's approvals app,
// an install), and an attempt is unfinished while its OAuthState row is still there, newer than the
// last success and inside the window. Negative cases: an attempt older than a later connection, an
// attempt outside the window, and another provider's attempt are not reported.
import { describe, expect, it } from "vitest";

process.env.DATABASE_URL = "postgresql://unused:unused@localhost:5432/unused";
process.env.ROOT_ADMIN_TOKEN = "test-root-token";
process.env.OPENAI_API_KEY = "test-openai-key";

const { providerConnectStatus, unfinishedConnectAttempts, UNFINISHED_ATTEMPT_WINDOW_MS } =
  await import("./connectStatus");

const NOW = Date.parse("2026-12-08T12:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000);

interface Row {
  tenantId: string;
  userId: string;
  connectorId: string;
  createdAt: Date;
  updatedAt: Date;
}

type Where = { connectorId?: { in: string[] }; createdAt?: { gt: Date }; tenantId?: string; userId?: string };

function matches(row: Row, where: Where): boolean {
  return (
    (!where.connectorId || where.connectorId.in.includes(row.connectorId)) &&
    (!where.createdAt || row.createdAt > where.createdAt.gt) &&
    (!where.tenantId || row.tenantId === where.tenantId) &&
    (!where.userId || row.userId === where.userId)
  );
}

function newest(rows: Row[], key: "createdAt" | "updatedAt") {
  return [...rows].sort((a, b) => b[key].getTime() - a[key].getTime());
}

function db(states: Row[], connections: Row[], installs: Array<{ updatedAt: Date }> = []) {
  return {
    oAuthState: {
      findFirst: async ({ where }: { where: Where }) =>
        newest(states, "createdAt").find((r) => matches(r, where)) ?? null,
      findMany: async ({ where }: { where: Where }) => newest(states, "createdAt").filter((r) => matches(r, where)),
    },
    connection: {
      findFirst: async ({ where }: { where: Where }) =>
        newest(connections, "updatedAt").find((r) => matches(r, where)) ?? null,
      findMany: async ({ where }: { where: Where }) => connections.filter((r) => matches(r, where)),
    },
    slackInstallation: { findFirst: async () => installs[0] ?? null },
  } as never;
}

const row = (connectorId: string, minutesAgo: number, userId = "u1"): Row => ({
  tenantId: "t1",
  userId,
  connectorId,
  createdAt: at(minutesAgo),
  updatedAt: at(minutesAgo),
});

describe("providerConnectStatus", () => {
  it("is not connected and has no unfinished attempt for a provider never used", async () => {
    expect(await providerConnectStatus(db([], []), "google", NOW)).toEqual({
      connected: false,
      lastAttemptUnfinishedAt: null,
    });
  });

  it("reports an attempt started for one of the provider's connectors that never came back", async () => {
    const status = await providerConnectStatus(db([row("gmail", 5)], []), "google", NOW);
    expect(status).toEqual({ connected: false, lastAttemptUnfinishedAt: at(5) });
  });

  it("is connected, and ignores an attempt older than the last connection (negative case)", async () => {
    const status = await providerConnectStatus(db([row("google", 30)], [row("google", 10)]), "google", NOW);
    expect(status).toEqual({ connected: true, lastAttemptUnfinishedAt: null });
  });

  it("reports an attempt newer than the last connection", async () => {
    const status = await providerConnectStatus(db([row("github", 2)], [row("github", 60)]), "github", NOW);
    expect(status).toEqual({ connected: true, lastAttemptUnfinishedAt: at(2) });
  });

  it("ignores attempts outside the window and other providers' attempts (negative case)", async () => {
    const old = UNFINISHED_ATTEMPT_WINDOW_MS / 60_000 + 1;
    expect((await providerConnectStatus(db([row("google", old)], []), "google", NOW)).lastAttemptUnfinishedAt).toBe(
      null,
    );
    expect((await providerConnectStatus(db([row("github", 1)], []), "google", NOW)).lastAttemptUnfinishedAt).toBe(null);
  });

  it("counts an approvals install as Slack's app working", async () => {
    expect((await providerConnectStatus(db([], [], [{ updatedAt: at(1) }]), "slack", NOW)).connected).toBe(true);
  });
});

describe("unfinishedConnectAttempts", () => {
  it("lists the newest unfinished attempt per provider, for this person only", async () => {
    const states = [row("gmail", 3), row("google", 8), row("github", 4), row("gmail", 1, "u2")];
    expect(await unfinishedConnectAttempts(db(states, []), { tenantId: "t1", userId: "u1" }, NOW)).toEqual([
      { provider: "google", connectorId: "gmail", startedAt: at(3) },
      { provider: "github", connectorId: "github", startedAt: at(4) },
    ]);
  });

  it("leaves out an attempt older than the person's own later connection (negative case)", async () => {
    const attempts = await unfinishedConnectAttempts(
      db([row("gmail", 20)], [row("google", 5)]),
      { tenantId: "t1", userId: "u1" },
      NOW,
    );
    expect(attempts).toEqual([]);
  });
});
