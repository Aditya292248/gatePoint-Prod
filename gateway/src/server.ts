/**
 * Gateway entrypoint: validates config, builds the app, listens, and shuts down
 * gracefully. `pnpm dev` runs this file through tsx; Docker runs dist/server.js.
 * Everything about routes and middleware lives in app.ts.
 */
import { ConfigError, callbackHostWarning, getConfig, type Config } from "./config";
import {
  BootstrapSecretsError,
  bootstrapSecretsReport,
  describeBootstrapSecrets,
  vaultKeyFromSecretsFile,
} from "./lib/bootstrapSecrets";
import { logger } from "./lib/logger";
import { createShutdownHandler } from "./lib/shutdown";
import { prisma } from "./prisma";
import { describeUnreadableCredentials, findUnreadableCredentials } from "./vault/keyCheck";

// Registered first so a crash anywhere below is logged before the process exits.
// Continuing after either of these leaves the process in an unknown state.
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "Unhandled promise rejection; exiting");
  process.exit(1);
});
process.on("uncaughtException", (error) => {
  logger.fatal({ err: error }, "Uncaught exception; exiting");
  process.exit(1);
});

function loadConfigOrExit(): Config {
  try {
    return getConfig();
  } catch (error) {
    if (error instanceof ConfigError || error instanceof BootstrapSecretsError) {
      // Plain text on stderr rather than a log line: the message lists one problem
      // per line, and JSON logging would fold the list into one escaped string.
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = loadConfigOrExit();

// Which secrets came from (or were generated into) the data directory: names and the file, never values.
for (const { level, msg } of describeBootstrapSecrets(bootstrapSecretsReport())) {
  logger[level](msg);
}

// A vault key from secrets.json must open the credentials already stored. One that can't (a stack
// upgraded from the old default dev key, or a lost secrets.json) would fail every connection later.
const bootstrap = bootstrapSecretsReport();
if (bootstrap?.file && vaultKeyFromSecretsFile(bootstrap)) {
  let unreadable: Awaited<ReturnType<typeof findUnreadableCredentials>>;
  try {
    unreadable = await findUnreadableCredentials(prisma, config.vault);
  } catch (err) {
    logger.fatal({ err }, "Could not check the vault key against the stored credentials; exiting");
    process.exit(1);
  }
  if (unreadable.length > 0) {
    process.stderr.write(`${describeUnreadableCredentials(unreadable, bootstrap.file)}\n`);
    process.exit(1);
  }
}

// Production refuses to start without a KEK (config.ts); elsewhere, say so once.
if (!config.vault.configured) {
  logger.warn(
    `VAULT_KEK_V${config.vault.currentVersion} is not set: the credential vault cannot store or read credentials.`,
  );
}

if (!config.email) {
  logger.warn(
    "RESEND_API_KEY is not set: emails are logged instead of sent, new accounts are not asked to confirm their address, and invitations are shared by link only.",
  );
}

// Callbacks follow PUBLIC_BASE_URL; one on another host than the web UI cannot see the session.
{
  const warning = callbackHostWarning(process.env, config.oauth.publicBaseUrl, config.webAppUrl);
  if (warning) logger.warn(warning);
}

// Imported only after validation, so an invalid environment ends with the message above
// instead of a stack trace from a module that reads config at import time.
const { createApp } = await import("./app");

// Provider credentials saved in the dashboard (providers/credentials.ts), read before the first
// request; then every 60 s, so a save on another instance is picked up. If the database is not
// reachable yet, providers the environment does not set read as not configured until the next read.
const { loadProviderSettings, startProviderSettingsRefresh } = await import("./providers/credentials");
await loadProviderSettings(prisma, logger).catch((err: unknown) =>
  logger.error({ err }, "Reading provider settings failed; retrying in the background"),
);
const providerSettingsRefresh = startProviderSettingsRefresh(prisma, { log: logger });

let shuttingDown = false;
const app = createApp({ isShuttingDown: () => shuttingDown });

const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, `Gateway listening on port ${config.port}`);
});

// e.g. EADDRINUSE. The listen callback never runs in that case.
server.on("error", (error) => {
  logger.fatal({ err: error }, "HTTP server failed");
  process.exit(1);
});

const { closeSharedApprovalWaker } = await import("./approvals/listener");
const { startApprovalSweeper } = await import("./approvals/sweeper");

// Expires undecided approvals and marks stuck calls OUTCOME_UNKNOWN; safe to run in every instance.
const sweeper =
  config.approvalSweeper.intervalMs > 0 ? startApprovalSweeper({ ...config.approvalSweeper, log: logger }) : null;
if (!sweeper) logger.warn("APPROVAL_SWEEP_INTERVAL_MS=0: this instance does not sweep approvals or stuck calls");

const shutdown = createShutdownHandler({
  server,
  disconnect: async () => {
    // First, while the database is still connected: a sweep in progress finishes its transaction.
    await sweeper?.stop();
    providerSettingsRefresh.stop();
    await closeSharedApprovalWaker();
    await prisma.$disconnect();
  },
  logger,
  timeoutMs: config.shutdownTimeoutMs,
  drainDelayMs: config.shutdownDrainDelayMs,
  exit: (code) => process.exit(code),
  onShutdownStart: () => {
    shuttingDown = true;
  },
});

// Risk-tier grid defaults for tenants (or connector actions) that have none yet. Idempotent and
// off the request path: until it finishes, an unseeded action has no policy and is denied.
const { backfillGridDefaults } = await import("./policies/gridCells");
void backfillGridDefaults(prisma, {
  onError: (tenantId, err) => logger.error({ err, tenantId }, "Seeding grid defaults failed; the next start retries"),
})
  .then((result) => {
    if (result.cellsCreated > 0) logger.info(result, "Seeded permission grid defaults");
  })
  .catch((err: unknown) => logger.error({ err }, "Seeding grid defaults failed"));

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
