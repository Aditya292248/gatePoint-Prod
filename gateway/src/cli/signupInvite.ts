// The operator command for sign-up invitations (src/portal/signupInvitations.ts): on a gateway with
// SIGNUP_ALLOWED_EMAILS, password sign-up needs one for the address being signed up. Runs where the
// gateway runs, with the gateway's environment (DATABASE_URL, WEB_APP_URL, SIGNUP_ALLOWED_EMAILS);
// docs/deploy.md has the docker compose line.
//
//   signup-invite create <email> [--label "Priya, support lead"] [--days 7]
//   signup-invite list
//   signup-invite revoke <invitation id>
//   signup-invite unproven
//
// `create` prints the link once; the secret in it is not stored (only its hash) and is not logged.
// Audit entries record who ran the command as "<OS user>@<host>".
import { hostname, userInfo } from "os";
import { pathToFileURL } from "url";

import { prisma } from "../prisma";
import {
  DAY_MS,
  DEFAULT_SIGNUP_INVITATION_TTL_MS,
  MAX_SIGNUP_INVITATION_TTL_MS,
  SignupInvitationError,
  createSignupInvitation,
  listSignupInvitations,
  listUnprovenPasswordAccounts,
  revokeSignupInvitation,
  signupInvitationLink,
  signupInvitationState,
} from "../portal/signupInvitations";
import { AUDIT_EVENTS, SYSTEM_AUDIT_TENANT, logAuditEvent } from "../services/auditLog";
import { getConfig, type Config } from "../config";

const USAGE = `Usage:
  signup-invite create <email> [--label TEXT] [--days N]
      Issue a password sign-up invitation for one address on SIGNUP_ALLOWED_EMAILS and print its
      link (shown once). Send it to that address. Google sign-up needs no invitation.
      --days  how long the link works (default ${DEFAULT_SIGNUP_INVITATION_TTL_MS / DAY_MS}, at most ${MAX_SIGNUP_INVITATION_TTL_MS / DAY_MS})
  signup-invite list
      Every invitation, newest first, with its state.
  signup-invite revoke <invitation id>
      Void an unused invitation.
  signup-invite unproven
      Password accounts created without an invitation and not linked to Google: before invitations,
      anyone could create one for a listed address they do not own. Review them (docs/deploy.md).`;

export class CliError extends Error {}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index < 0) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new CliError(`${name} needs a value.`);
  return value;
}

/** Who ran the command, for audit entries: the OS user and host (in a container, its id). */
function operator(): string {
  let user = "unknown";
  try {
    user = userInfo().username || user;
  } catch {
    // No passwd entry for this uid (some containers): keep "unknown".
  }
  return `${user}@${hostname()}`;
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

  switch (command) {
    case "create": {
      const email = rest[0];
      if (!email || email.startsWith("--")) throw new CliError("create needs an email address.");
      const label = flag(rest, "--label");
      const daysRaw = flag(rest, "--days");
      const days = daysRaw === undefined ? DEFAULT_SIGNUP_INVITATION_TTL_MS / DAY_MS : Number(daysRaw);
      if (!Number.isFinite(days) || days <= 0 || days * DAY_MS > MAX_SIGNUP_INVITATION_TTL_MS) {
        throw new CliError(
          `--days must be a number greater than 0 and at most ${MAX_SIGNUP_INVITATION_TTL_MS / DAY_MS}.`,
        );
      }
      const { invitation, secret } = await createSignupInvitation({
        email,
        label,
        validForMs: Math.round(days * DAY_MS),
      }).catch((error: unknown) => {
        throw error instanceof SignupInvitationError ? new CliError(error.message) : error;
      });
      await logAuditEvent(
        AUDIT_EVENTS.SIGNUP_INVITATION_CREATED,
        {
          tenantId: SYSTEM_AUDIT_TENANT,
          userId: "operator",
          success: true,
          metadata: {
            invitationId: invitation.id,
            email: invitation.email,
            expiresAt: invitation.expiresAt.toISOString(),
            operator: operator(),
          },
        },
        {},
      );
      log(`Invitation ${invitation.id} for ${invitation.email}${invitation.label ? ` (${invitation.label})` : ""}`);
      log(`  Works once, until ${iso(invitation.expiresAt)}, and only for that address.`);
      log("  Send this link to that address. It is shown only now:");
      log("");
      log(`  ${signupInvitationLink(config.webAppUrl, secret, invitation.email)}`);
      log("");
      return;
    }
    case "list": {
      const rows = await listSignupInvitations();
      if (rows.length === 0) {
        log("No invitations yet. Create one with: signup-invite create <email>");
        return;
      }
      const now = new Date();
      for (const row of rows) {
        const state = signupInvitationState(row, now);
        log(
          [
            row.id,
            state.padEnd(7),
            row.email,
            `created ${iso(row.createdAt)}`,
            state === "used" ? `used ${iso(row.usedAt)}` : `expires ${iso(row.expiresAt)}`,
            row.label ?? "",
          ]
            .filter(Boolean)
            .join("  "),
        );
      }
      return;
    }
    case "revoke": {
      const id = rest[0];
      if (!id) throw new CliError("revoke needs an invitation id (from: signup-invite list).");
      const { invitation, changed } = await revokeSignupInvitation(id).catch((error: unknown) => {
        throw error instanceof SignupInvitationError ? new CliError(error.message) : error;
      });
      if (changed) {
        await logAuditEvent(
          AUDIT_EVENTS.SIGNUP_INVITATION_REVOKED,
          {
            tenantId: SYSTEM_AUDIT_TENANT,
            userId: "operator",
            success: true,
            metadata: { invitationId: invitation.id, email: invitation.email, operator: operator() },
          },
          {},
        );
      }
      log(
        changed
          ? `Revoked ${invitation.id}: the link no longer works.`
          : `${invitation.id} was already ${signupInvitationState(invitation)}; nothing changed.`,
      );
      return;
    }
    case "unproven": {
      const accounts = await listUnprovenPasswordAccounts();
      if (accounts.length === 0) {
        log("Every password account was created with an invitation or is linked to Google.");
        return;
      }
      log(`${accounts.length} password account(s) created without an invitation and not linked to Google:`);
      for (const account of accounts) {
        log(
          [account.id, account.email, `created ${iso(account.createdAt)}`, account.workspaces.join(", ") || "-"].join(
            "  ",
          ),
        );
      }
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
