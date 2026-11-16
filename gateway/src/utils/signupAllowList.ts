// SIGNUP_ALLOWED_EMAILS: who may create a new account (and with it a workspace) on this gateway.
//
// A comma-separated list where each entry is an exact address ("priya@acme.com") or a whole
// domain ("@acme.com"). Entries and the addresses checked against them are trimmed and
// lowercased, and domains are compared in the IDNA/punycode form @gatepoint/policy uses for
// recipient domains, so "@Bücher.de" and "x@xn--bcher-kva.de" match.
//
// Unset or empty means no list: anyone may sign up. Pure: config.ts parses it at startup, and
// portal/signupGate.ts enforces it.
import { recipientDomains } from "@gatepoint/policy";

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

/** One domain to its normalized form, or null when it is not a clean domain name. */
function normalizeDomain(domain: string): string | null {
  if (domain === "" || domain.includes(",") || domain.includes(";")) return null;
  const [normalized, ...rest] = recipientDomains([domain]);
  return typeof normalized === "string" && rest.length === 0 ? normalized : null;
}

/** "local@domain" with the local part lowercased and the domain normalized, or null. */
function splitAddress(value: string): { local: string; domain: string } | null {
  const text = value.trim().toLowerCase();
  const at = text.lastIndexOf("@");
  if (at < 0) return null;
  const domain = normalizeDomain(text.slice(at + 1));
  return domain === null ? null : { local: text.slice(0, at), domain };
}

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
