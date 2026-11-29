// The hosted demo's operator command: issue, list and retire invitations (src/demo/invitations.ts).
// Runs where the gateway runs, with the gateway's environment (DATABASE_URL, WEB_APP_URL,
// DEMO_MODE=true); docs/demo.md has the exact docker compose line.
//
//   demo invite [--label "Dana at Acme"] [--redeem-days 7] [--demo-hours 72]
//   demo list
//   demo retire <invitation id>
//
// `invite` prints the link once; the secret in it is not stored (only its hash) and is not logged.
import { pathToFileURL } from "url";

import { getConfig, type Config } from "../config";
import {
  DAY_MS,
  DEFAULT_DEMO_TTL_MS,
  DEFAULT_REDEEM_WITHIN_MS,
  HOUR_MS,
  createInvitation,
  invitationLink,
  listInvitations,
  retireInvitation,
  stateOf,
} from "../demo/invitations";
import { prisma } from "../prisma";
import { AUDIT_EVENTS, logAuditEvent } from "../services/auditLog";

const USAGE = `Usage:
  demo invite [--label TEXT] [--redeem-days N] [--demo-hours N]
      Issue an invitation and print its link (shown once).
      --redeem-days  how long the link can be redeemed (default ${DEFAULT_REDEEM_WITHIN_MS / DAY_MS})
      --demo-hours   how long the demo lasts once the visitor starts it (default ${DEFAULT_DEMO_TTL_MS / HOUR_MS})
  demo list
      Every invitation, newest first, with its state.
  demo retire <invitation id>
      End a demo now (or void an unused invitation): its sessions, MCP tokens and mailbox stop working.`;

export class CliError extends Error {}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new CliError(`${name} needs a value.`);
  return value;
}

function positiveNumber(argv: string[], name: string, fallback: number, max: number): number {
  const raw = flag(argv, name);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > max) {
    throw new CliError(`${name} must be a number greater than 0 and at most ${max}.`);
  }
  return value;
}

/** True for a link a visitor elsewhere can open: https, or http on this machine (local development). */
function isUsableLinkOrigin(webAppUrl: string): boolean {
  const url = new URL(webAppUrl);
  return url.protocol === "https:" || ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

const iso = (date: Date | null) => (date ? date.toISOString().replace(/\.\d{3}Z$/, "Z") : "-");

export async function run(
  argv: string[],
  log: (line: string) => void = console.log,
  config: Config = getConfig(),
): Promise<void> {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "help") {
    log(USAGE);
    return;
  }

  if (!config.demo.enabled) {
    throw new CliError(
      "This gateway does not run the hosted demo: set DEMO_MODE=true (with CONNECTOR_MODE=fake). See docs/demo.md.",
    );
  }

  switch (command) {
    case "invite": {
      if (!isUsableLinkOrigin(config.webAppUrl)) {
        throw new CliError(
          `WEB_APP_URL (${config.webAppUrl}) is not https, so the link would not work for a visitor. Set it to the demo's https origin.`,
        );
      }
      const label = flag(rest, "--label");
      const redeemDays = positiveNumber(rest, "--redeem-days", DEFAULT_REDEEM_WITHIN_MS / DAY_MS, 90);
      const demoHours = positiveNumber(rest, "--demo-hours", DEFAULT_DEMO_TTL_MS / HOUR_MS, 24 * 30);
      const { invitation, secret } = await createInvitation({
        label,
        redeemWithinMs: Math.round(redeemDays * DAY_MS),
        demoTtlMs: Math.round(demoHours * HOUR_MS),
      });
      await logAuditEvent(
        AUDIT_EVENTS.DEMO_INVITATION_CREATED,
        {
          tenantId: "system",
          userId: "operator",
          success: true,
          metadata: { invitationId: invitation.id, redeemBy: invitation.redeemBy.toISOString(), demoHours },
        },
        {},
      );
      log(`Invitation ${invitation.id}${invitation.label ? ` (${invitation.label})` : ""}`);
      log(
        `  Redeem by: ${iso(invitation.redeemBy)}. The demo lasts ${demoHours} hour${demoHours === 1 ? "" : "s"} from when the visitor starts it.`,
      );
      log("  Send this link to one person. It is shown only now, and works in the first browser that opens it:");
      log("");
      log(`  ${invitationLink(config.webAppUrl, secret)}`);
      log("");
      return;
    }
    case "list": {
      const rows = await listInvitations();
      if (rows.length === 0) {
        log("No invitations yet. Create one with: demo invite --label <who it is for>");
        return;
      }
      for (const row of rows) {
        const state = row.retiredAt ? "retired" : stateOf(row, undefined).replace("claimed_elsewhere", "in use");
        log(
          [
            row.id,
            state.padEnd(8),
            `created ${iso(row.createdAt)}`,
            row.claimedAt
              ? `started ${iso(row.claimedAt)} (${row.client ?? "?"}), ends ${iso(row.expiresAt)}`
              : `redeem by ${iso(row.redeemBy)}`,
            row.label ?? "",
          ]
            .filter(Boolean)
            .join("  "),
        );
      }
      return;
    }
    case "retire": {
      const id = rest[0];
      if (!id) throw new CliError("retire needs an invitation id (from: demo list).");
      const { invitation, changed } = await retireInvitation(id);
      if (changed) {
        await logAuditEvent(
          AUDIT_EVENTS.DEMO_INVITATION_RETIRED,
          {
            tenantId: invitation.tenantId ?? "system",
            userId: "operator",
            success: true,
            metadata: { invitationId: invitation.id, claimed: Boolean(invitation.claimedAt) },
          },
          {},
        );
      }
      log(
        changed
          ? invitation.tenantId
            ? `Retired ${invitation.id}: its workspace is closed and its sessions, MCP tokens and mailbox are revoked.`
            : `Retired ${invitation.id}: the unused link no longer works.`
          : `${invitation.id} was already retired.`,
      );
      return;
    }
    default:
      throw new CliError(`Unknown command "${command}".\n\n${USAGE}`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  run(process.argv.slice(2))
    .then(() => prisma.$disconnect())
    .catch(async (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      await prisma.$disconnect().catch(() => undefined);
      process.exit(1);
    });
}
