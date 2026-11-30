// OAuth token exchanges racing each other and a family revocation, on the gateway's normal pool,
// so the transactions really overlap (audit #19). Each test holds a row lock from a separate
// connection to stop one transaction at a known point, waits until Postgres reports the others
// blocked behind it, then lets go:
//
// - a refresh stopped after it marked its token used, before it committed the new tokens, while
//   the client revokes that token (logout): no token of the family may stay live;
// - two exchanges of one authorization code: one wins, the other is refused as a reuse and the
//   whole family is revoked;
// - a refresh queued behind a client revoke of the same token: refused as revoked, and not
//   reported as a stolen token being reused.
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { useTestDatabase } from "../test/db";
import { sha256Hex } from "./secrets";

const databaseUrl = useTestDatabase();

const { createLogger } = await import("../lib/logger");
const { createOAuthProviderFixture } = await import("../test/oauthProvider");
type Fixture = Awaited<ReturnType<typeof createOAuthProviderFixture>>;

describe.skipIf(!databaseUrl)("OAuth token exchanges under concurrency", () => {
  // The lock holder and the observer use their own client, so the gateway's pool only serves
  // the exchanges under test.
  const observer = new PrismaClient({ datasourceUrl: databaseUrl });
  const logLines: string[] = [];
  let f: Fixture;

  beforeAll(async () => {
    const log = createLogger({ level: "warn", destination: { write: (line: string) => logLines.push(line) } });
    f = await createOAuthProviderFixture(observer, "oauth-race", log);
  }, 60_000);

  afterAll(async () => {
    await f?.cleanup();
    await observer.$disconnect();
    const { prisma } = await import("../prisma");
    await prisma.$disconnect();
  });

  /** Takes `lockQuery`'s row lock in a transaction of its own and keeps it until release(). */
  async function holdLock(lockQuery: Prisma.Sql): Promise<{ pid: number; release: () => Promise<void> }> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let onLocked!: (pid: number) => void;
    const locked = new Promise<number>((resolve) => (onLocked = resolve));
    const done = observer.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        await tx.$queryRaw(lockQuery);
        onLocked(pid);
        await released;
      },
      { maxWait: 5_000, timeout: 30_000 },
    );
    const pid = await Promise.race([
      locked,
      done.then(() => {
        throw new Error("the lock holder ended before taking its lock");
      }),
    ]);
    return {
      pid,
      release: async () => {
        release();
        await done;
      },
    };
  }

  /** Waits until `count` sessions are blocked behind `holderPid`, directly or through each other. */
  async function waitUntilBlockedBehind(holderPid: number, count: number): Promise<void> {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const waiting = await observer.$queryRaw<{ pid: number; blockers: number[] }[]>`
        SELECT pid, pg_blocking_pids(pid) AS blockers
        FROM pg_stat_activity
        WHERE cardinality(pg_blocking_pids(pid)) > 0`;
      const behind = new Set([holderPid]);
      for (let grew = true; grew;) {
        grew = false;
        for (const { pid, blockers } of waiting) {
          if (!behind.has(pid) && blockers.some((blocker) => behind.has(blocker))) {
            behind.add(pid);
            grew = true;
          }
        }
      }
      if (behind.size - 1 >= count) return;
      if (Date.now() > deadline) {
        throw new Error(`expected ${count} sessions blocked behind ${holderPid}, saw ${behind.size - 1}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  // Inserting a token checks its grant foreign key with a key-share lock on the grant row, so a
  // FOR UPDATE on that row stops an exchange at its insert, after it consumed the code or
  // marked the refresh token used.
  const lockGrant = (grantId: string) => Prisma.sql`SELECT 1 FROM "AgentUserGrant" WHERE "id" = ${grantId} FOR UPDATE`;

  it("revokes the tokens of a refresh that commits while the client revokes the family", async () => {
    const grant = await f.createGrant();
    const { code, familyId } = await f.issueCode(grant);
    const first = await f.exchangeCode(code);

    const holder = await holdLock(lockGrant(grant.id));
    const refreshed = f.refresh(first.refresh_token!);
    await waitUntilBlockedBehind(holder.pid, 1);
    const revoked = f.revoke(first.refresh_token!);
    await waitUntilBlockedBehind(holder.pid, 2);
    await holder.release();

    const [refreshResult, revokeResult] = await Promise.allSettled([refreshed, revoked]);
    expect(revokeResult.status).toBe("fulfilled");
    // The rotation committed first, so it answered; the revocation must still reach its tokens.
    expect(refreshResult.status).toBe("fulfilled");
    expect(await f.liveTokensOf(familyId)).toBe(0);
  });

  it("lets one of two concurrent exchanges of a code win and revokes the family", async () => {
    const grant = await f.createGrant();
    const { code, familyId } = await f.issueCode(grant);

    const holder = await holdLock(lockGrant(grant.id));
    const firstExchange = f.exchangeCode(code);
    await waitUntilBlockedBehind(holder.pid, 1);
    // Reads the code as unused (the first exchange has not committed), so it reaches the
    // transaction and loses there: the CodeRaceError path.
    const secondExchange = f.exchangeCode(code);
    await waitUntilBlockedBehind(holder.pid, 2);
    await holder.release();

    const results = await Promise.allSettled([firstExchange, secondExchange]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(String((results[1] as PromiseRejectedResult).reason)).toMatch(/already used/);
    expect(await f.liveTokensOf(familyId)).toBe(0);
  });

  it("refuses a refresh queued behind a revoke of its token as revoked, not as a reuse", async () => {
    const { code, familyId } = await f.issueCode(await f.createGrant());
    const first = await f.exchangeCode(code);
    logLines.length = 0;

    // Stops the revocation at the refresh token's row, before it commits.
    const holder = await holdLock(
      Prisma.sql`SELECT 1 FROM "OAuthToken" WHERE "tokenHash" = ${sha256Hex(first.refresh_token!)} FOR UPDATE`,
    );
    const revoked = f.revoke(first.refresh_token!);
    await waitUntilBlockedBehind(holder.pid, 1);
    // Reads the token as live (the revocation has not committed), so it reaches the transaction.
    const refreshed = f.refresh(first.refresh_token!);
    await waitUntilBlockedBehind(holder.pid, 2);
    await holder.release();

    await expect(revoked).resolves.toBeUndefined();
    await expect(refreshed).rejects.toThrow("The refresh token was revoked.");
    expect(logLines.join("\n")).not.toContain("refresh_token_reuse");
    expect(await f.liveTokensOf(familyId)).toBe(0);
  });
});
