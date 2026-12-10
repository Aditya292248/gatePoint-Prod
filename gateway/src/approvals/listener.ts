/**
 * Wakes held MCP calls as soon as their approval changes, through Postgres LISTEN/NOTIFY.
 *
 * Every change a held call waits for (a reviewer's decision, an approved call finishing) runs
 * `pg_notify(APPROVAL_CHANNEL, approvalId)` inside the transaction that makes it, so Postgres
 * delivers the notification only once that transaction has committed, and never for one that
 * rolled back. Notifications carry nothing but the approval id: a woken waiter re-reads the
 * rows, so a stray or forged notification can only cause an extra read.
 *
 * One process-wide listener holds one dedicated `pg` connection (not one per held call):
 * - Prisma cannot LISTEN, so this is a plain `pg` client.
 * - A transaction-mode pooler (Supabase's port 6543, PgBouncer pool_mode=transaction) hands each
 *   transaction a different server connection and silently drops notifications, so it connects
 *   with DATABASE_LISTEN_URL, a direct or session-mode URL, never DATABASE_URL.
 * NOTIFY itself is an ordinary statement and works through any pooler.
 *
 * LISTEN is an optimization, never required: waiters poll every APPROVAL_POLL_MS while the
 * listener is not connected (or not configured), and re-read now and then even when it is.
 */
import type { Prisma } from "@prisma/client";
import pg from "pg";

import { getConfig } from "../config";
import type { Logger } from "../lib/logger";

export const APPROVAL_CHANNEL = "gatepoint_approval";

/** The NOTIFY that wakes calls held on `approvalId`; run it inside the transaction that changes it. */
export function notifyApproval(db: Pick<Prisma.TransactionClient, "$executeRaw">, approvalId: string) {
  return db.$executeRaw`SELECT pg_notify(${APPROVAL_CHANNEL}, ${approvalId})`;
}

const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 30_000;

type Wake = () => void;

export interface ApprovalWaker {
  /** True while LISTEN is active, so notifications arrive without polling. */
  readonly listening: boolean;
  /** Calls `wake` whenever approvalId may have changed; returns the unsubscribe function. */
  subscribe(approvalId: string, wake: Wake): () => void;
}

export class ApprovalListener implements ApprovalWaker {
  private client: pg.Client | null = null;
  private ready = false;
  private closed = false;
  private reconnectMs = RECONNECT_MIN_MS;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connecting: Promise<void> | null = null;
  private readonly subscribers = new Map<string, Set<Wake>>();

  constructor(
    private readonly connectionString: string,
    private readonly log: Logger,
  ) {}

  get listening(): boolean {
    return this.ready;
  }

  /** Connects and LISTENs; resolves once listening or once the first attempt failed (it retries). */
  start(): Promise<void> {
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  subscribe(approvalId: string, wake: Wake): () => void {
    let wakes = this.subscribers.get(approvalId);
    if (!wakes) {
      wakes = new Set();
      this.subscribers.set(approvalId, wakes);
    }
    wakes.add(wake);
    return () => {
      const current = this.subscribers.get(approvalId);
      current?.delete(wake);
      if (current && current.size === 0) this.subscribers.delete(approvalId);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.ready = false;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  private wake(approvalId: string): void {
    for (const wake of this.subscribers.get(approvalId) ?? []) wake();
  }

  private wakeAll(): void {
    for (const approvalId of this.subscribers.keys()) this.wake(approvalId);
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const client = new pg.Client({ connectionString: this.connectionString });
    client.on("notification", (message) => {
      if (message.channel === APPROVAL_CHANNEL && message.payload) this.wake(message.payload);
    });
    // Without an error listener a dropped connection would crash the process.
    client.on("error", (error) => this.lost(client, error));
    client.on("end", () => this.lost(client));
    try {
      await client.connect();
      await client.query(`LISTEN ${APPROVAL_CHANNEL}`);
    } catch (error) {
      this.lost(client, error);
      await client.end().catch(() => undefined);
      return;
    }
    if (this.closed) {
      await client.end().catch(() => undefined);
      return;
    }
    this.client = client;
    this.ready = true;
    this.reconnectMs = RECONNECT_MIN_MS;
    this.log.info({ component: "approval-listener" }, "Listening for approval changes");
    // Anything that changed while disconnected was missed: every waiter re-reads.
    this.wakeAll();
  }

  private lost(client: pg.Client, error?: unknown): void {
    if (this.client !== null && this.client !== client) return;
    // Drop the client for good: an error does not always close its socket.
    client.removeAllListeners();
    client.on("error", () => undefined);
    void client.end().catch(() => undefined);
    const wasReady = this.ready;
    this.ready = false;
    this.client = null;
    if (this.closed || this.reconnectTimer) return;
    if (wasReady || error) {
      // The message only: a connection error can include the host, never the password.
      this.log.warn(
        { component: "approval-listener", err: error instanceof Error ? error.message : undefined },
        "Approval LISTEN connection unavailable; held calls poll until it reconnects",
      );
    }
    const delay = this.reconnectMs;
    this.reconnectMs = Math.min(this.reconnectMs * 2, RECONNECT_MAX_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.start();
    }, delay);
    this.reconnectTimer.unref();
  }
}

/** A waker that never wakes anyone: every waiter polls. */
export const POLL_ONLY: ApprovalWaker = Object.freeze({
  listening: false,
  subscribe: () => () => undefined,
});

let shared: ApprovalListener | null | undefined;

/**
 * The process-wide waker: an ApprovalListener on DATABASE_LISTEN_URL, started on first use,
 * or POLL_ONLY when that is not set.
 */
export function sharedApprovalWaker(log: Logger): ApprovalWaker {
  if (shared === undefined) {
    const url = getConfig().approvals.listenUrl;
    shared = url ? new ApprovalListener(url, log) : null;
    void shared?.start();
  }
  return shared ?? POLL_ONLY;
}

/** Closes the process-wide listener (graceful shutdown, tests). */
export async function closeSharedApprovalWaker(): Promise<void> {
  const listener = shared;
  shared = undefined;
  await listener?.close();
}
