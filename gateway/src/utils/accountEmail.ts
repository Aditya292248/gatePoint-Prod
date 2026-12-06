// The one spelling of an email address that accounts, SIGNUP_ALLOWED_EMAILS and sign-up invitations
// are stored and compared in: trimmed, lowercased, and with the domain in the IDNA/punycode form
// @gatepoint/policy uses for recipient domains. "Alice@Bücher.de" and "alice@xn--bcher-kva.de" are
// one account, match one allow-list entry and one invitation.
//
// Sign-up, login and Google sign-in only accept ASCII addresses (zod's email check), so accounts
// were never stored with a Unicode domain; the operator's invitation command and the allow-list
// accept one, and this maps it to the spelling sign-up uses.
import { recipientDomains } from "@gatepoint/policy";

/** One domain to its normalized (punycode, lowercase) form, or null when it is not a clean domain name. */
export function normalizeDomain(domain: string): string | null {
  if (domain === "" || domain.includes(",") || domain.includes(";")) return null;
  const [normalized, ...rest] = recipientDomains([domain]);
  return typeof normalized === "string" && rest.length === 0 ? normalized : null;
}

/** "local@domain" with the local part lowercased and the domain normalized, or null. */
export function splitAccountEmail(value: string): { local: string; domain: string } | null {
  const text = value.trim().toLowerCase();
  const at = text.lastIndexOf("@");
  if (at < 0) return null;
  const domain = normalizeDomain(text.slice(at + 1));
  return domain === null ? null : { local: text.slice(0, at), domain };
}

/** The address as accounts and invitations store it. Unparseable input is only trimmed and lowercased. */
export function normalizeAccountEmail(email: string): string {
  const parts = splitAccountEmail(email);
  return parts ? `${parts.local}@${parts.domain}` : email.trim().toLowerCase();
}
