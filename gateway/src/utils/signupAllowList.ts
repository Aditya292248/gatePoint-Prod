// SIGNUP_ALLOWED_EMAILS: who may create a new account (and with it a workspace) on this gateway.
//
// A comma-separated list where each entry is an exact address ("priya@acme.com") or a whole
// domain ("@acme.com"). Entries and the addresses checked against them are trimmed and
// lowercased, and domains are compared in the IDNA/punycode form (utils/accountEmail.ts, the same
// spelling accounts and sign-up invitations use), so "@Bücher.de" and "x@xn--bcher-kva.de" match.
//
// Unset or empty means no list: anyone may sign up. Pure: config.ts parses it at startup, and
// portal/signupGate.ts enforces it.
import { splitAccountEmail as splitAddress } from "./accountEmail";

export const SIGNUP_ALLOWED_EMAILS_VARIABLE = "SIGNUP_ALLOWED_EMAILS";

export interface SignupAllowList {
  /** Exact addresses, as "local@punycode-domain". */
  readonly emails: ReadonlySet<string>;
  /** Whole domains, in punycode. */
  readonly domains: ReadonlySet<string>;
}

// What may not appear in the part before "@": whitespace, list and address syntax, and "*",
// which would read as a wildcard but would only ever match a literal "*".
const BAD_LOCAL_PART = /[\s@,;<>()"[\]\\*]/;

/**
 * Parses SIGNUP_ALLOWED_EMAILS. Returns null (no list, open sign-up) when unset or blank; pushes
 * one issue per malformed entry, naming the entry, so the gateway refuses to start rather than
 * run with a list that does not mean what the operator wrote.
 */
export function parseSignupAllowList(raw: string | undefined, issues: string[]): SignupAllowList | null {
  if (raw === undefined || raw.trim() === "") return null;

  const emails = new Set<string>();
  const domains = new Set<string>();
  let malformed = false;

  for (const piece of raw.split(",")) {
    const entry = piece.trim();
    // Tolerate "a@x.com, b@y.com," and doubled commas: an empty piece names nobody.
    if (entry === "") continue;

    const parts = splitAddress(entry);
    const local = parts?.local ?? "";
    const valid =
      parts !== null &&
      entry.indexOf("@") === entry.lastIndexOf("@") &&
      !BAD_LOCAL_PART.test(local) &&
      parts.domain.includes(".");
    if (!valid) {
      malformed = true;
      issues.push(
        `${SIGNUP_ALLOWED_EMAILS_VARIABLE} entry "${entry}" is neither an email address (priya@acme.com) nor a whole domain (@acme.com).`,
      );
      continue;
    }
    if (local === "") domains.add(parts.domain);
    else emails.add(`${local}@${parts.domain}`);
  }

  if (malformed) return null;
  if (emails.size === 0 && domains.size === 0) {
    // "," or " , " was probably meant to say something; refusing beats silently opening sign-up.
    issues.push(
      `${SIGNUP_ALLOWED_EMAILS_VARIABLE} has no entries; leave it empty to allow anyone to sign up, or list addresses or @domains.`,
    );
    return null;
  }
  return Object.freeze({ emails, domains });
}

/** Whether `email` may create an account under `list` (null: no list, anyone may). */
export function isEmailAllowedBy(list: SignupAllowList | null, email: string): boolean {
  if (list === null) return true;
  const parts = splitAddress(email);
  if (parts === null || parts.local === "") return false;
  return list.domains.has(parts.domain) || list.emails.has(`${parts.local}@${parts.domain}`);
}
