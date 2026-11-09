// Recipient validation and the recipient facts `derive` computes. Domain normalization (lowercase,
// display names, IDNA/punycode) comes from @gatepoint/policy, so these facts and the policy engine's
// any_domain_* operators always agree on what a domain is.
import { domainSet, recipientDomains } from "@gatepoint/policy";
import { z } from "zod";

export interface Mailbox {
  // Display name, if the recipient had one.
  name?: string;
  // local@domain, with the domain lowercased and in punycode.
  address: string;
  domain: string;
}

// An unquoted local part: printable ASCII except the characters that delimit addresses.
const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;

// The address of one recipient: the content of the last <...>, or the whole text.
// Without <...>, the whole text must be the address ("bob@acme.com extra" is not one).
function addressText(recipient: string): { name: string; address: string } | null {
  const open = recipient.lastIndexOf("<");
  if (open === -1) {
    const address = recipient.trim();
    return /\s/.test(address) ? null : { name: "", address };
  }
  const close = recipient.indexOf(">", open);
  if (close === -1 || recipient.slice(close + 1).trim() !== "") {
    return null;
  }
  return { name: recipient.slice(0, open).trim(), address: recipient.slice(open + 1, close).trim() };
}

function unquoteName(name: string): string {
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(name);
  return (quoted ? quoted[1].replace(/\\(.)/g, "$1") : name).trim();
}

// Parses one recipient ("bob@acme.com", "Bob <bob@acme.com>", '"Smith, Bob" <bob@acme.com>').
// Returns null for anything that is not exactly one well-formed address: bare domains, lists,
// header injection (CR/LF), unparseable domains.
export function parseMailbox(recipient: string): Mailbox | null {
  if (/[\r\n\0]/.test(recipient)) {
    return null;
  }
  const domains = recipientDomains([recipient]);
  if (domains.length !== 1 || typeof domains[0] !== "string") {
    return null;
  }
  const parts = addressText(recipient);
  if (!parts) {
    return null;
  }
  const { name, address } = parts;
  const at = address.lastIndexOf("@");
  if (at <= 0) {
    return null;
  }
  const local = address.slice(0, at);
  if (!LOCAL_PART.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return null;
  }
  const domain = domains[0];
  const displayName = unquoteName(name);
  return { ...(displayName ? { name: displayName } : {}), address: `${local}@${domain}`, domain };
}

export const recipientSchema = z
  .string()
  .max(320)
  .refine((value) => parseMailbox(value) !== null, {
    message: 'Expected one email address, such as "bob@acme.com" or "Bob <bob@acme.com>"',
  });

export const recipientListSchema = z.array(recipientSchema).max(100);

export interface RecipientFacts {
  [key: string]: string[] | boolean | number;
  // Every distinct recipient domain across to, cc and bcc, sorted.
  recipient_domains: string[];
  // True when any recipient's domain is not one of the tenant's verified domains.
  external_recipients: boolean;
  // Distinct recipient addresses across to, cc and bcc.
  recipient_count: number;
}

export function recipientFacts(
  lists: ReadonlyArray<readonly string[] | undefined>,
  tenantVerifiedDomains: readonly string[],
): RecipientFacts {
  const verified = domainSet([...tenantVerifiedDomains]);
  const domains = new Set<string>();
  const addresses = new Set<string>();

  for (const recipient of lists.flatMap((list) => list ?? [])) {
    const mailbox = parseMailbox(recipient);
    if (!mailbox) {
      // Arguments are validated before derive runs; refuse rather than compute facts that miss someone.
      throw new Error("Cannot derive facts from an invalid recipient");
    }
    domains.add(mailbox.domain);
    addresses.add(mailbox.address.toLowerCase());
  }

  const recipient_domains = [...domains].sort();
  return {
    recipient_domains,
    external_recipients: recipient_domains.some((domain) => !verified.has(domain)),
    recipient_count: addresses.size,
  };
}
