// Recipient parsing for the any_domain_in / any_domain_not_in operators.
//
// A recipient field may hold a bare domain ("acme.com", "@acme.com"), an address ("bob@acme.com"),
// a display-name address ('"Bob" <bob@acme.com>'), a header-style list of those ("a@x.com, b@y.com"),
// or an array of any of these. Every recipient is reduced to one lowercase ASCII domain
// (IDNA/punycode applied), so "BOB@Bücher.de" and "bob@xn--bcher-kva.de" compare equal.
//
// Anything that is not a clean domain is kept as UNRECOGNIZED instead of being dropped. It is never
// "in" a list, so an allowlist check (any_domain_not_in) treats it as outside: fail closed.

export const UNRECOGNIZED: unique symbol = Symbol("unrecognized-recipient");

export type RecipientDomain = string | typeof UNRECOGNIZED;

// Lowercase ASCII labels separated by dots, as URL's IDNA step produces them.
const HOSTNAME = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?)*$/;
// Characters that would make URL parse part of the text as a path, port, userinfo or query.
const NOT_IN_DOMAIN = /[\s/?#\\:@[\]%<>"(),;]/;

// Splits a header-style list on commas or semicolons that are outside quotes, comments and <...>.
function splitAddressList(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote = false;
  let comment = 0;
  let angle = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuote) {
      if (ch === "\\") {
        current += ch + (text[i + 1] ?? "");
        i++;
        continue;
      }
      if (ch === '"') inQuote = false;
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === "(") {
      comment++;
    } else if (ch === ")" && comment > 0) {
      comment--;
    } else if (ch === "<") {
      angle = true;
    } else if (ch === ">") {
      angle = false;
    } else if ((ch === "," || ch === ";") && comment === 0 && !angle) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

// Returns the address part of one recipient: the last <...> if there is one, otherwise the text with
// quoted display names and (comments) removed. '"bob@acme.com" <x@evil.com>' gives "x@evil.com".
function addressOf(recipient: string): string {
  let bare = "";
  let angle: string | null = null;
  let buffer = "";
  let capturing = false;
  let inQuote = false;
  let comment = 0;

  for (let i = 0; i < recipient.length; i++) {
    const ch = recipient[i];
    if (capturing) {
      if (ch === ">") {
        capturing = false;
        angle = buffer;
      } else buffer += ch;
      continue;
    }
    if (inQuote) {
      if (ch === "\\") i++;
      else if (ch === '"') inQuote = false;
      continue;
    }
    if (comment > 0) {
      if (ch === "(") comment++;
      else if (ch === ")") comment--;
      continue;
    }
    if (ch === '"') inQuote = true;
    else if (ch === "(") comment = 1;
    else if (ch === "<") {
      capturing = true;
      buffer = "";
    } else bare += ch;
  }

  // An unterminated "<bob@x.com" still names the address.
  if (capturing) {
    angle = buffer;
  }

  return (angle ?? bare).trim();
}

// One address or domain to a normalized domain. null means "nothing here" (empty input).
function domainOf(address: string): RecipientDomain | null {
  const text = address.trim();
  if (text === "") {
    return null;
  }

  const domain = text
    .slice(text.lastIndexOf("@") + 1)
    .trim()
    .replace(/\.$/, "");
  if (domain === "" || NOT_IN_DOMAIN.test(domain)) {
    return UNRECOGNIZED;
  }

  let ascii: string;
  try {
    // URL applies IDNA: lowercases, maps full-width dots, converts Unicode labels to punycode.
    ascii = new URL(`http://${domain}`).hostname;
  } catch {
    return UNRECOGNIZED;
  }

  return HOSTNAME.test(ascii) ? ascii : UNRECOGNIZED;
}

// Every recipient domain found in the values a jsonpath returned. Arrays are flattened, strings may
// hold several addresses, empty strings and null/undefined are ignored, other values are UNRECOGNIZED.
export function recipientDomains(values: unknown[]): RecipientDomain[] {
  const out: RecipientDomain[] = [];
  const visit = (value: unknown): void => {
    if (value === null || value === undefined) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (typeof value !== "string") {
      out.push(UNRECOGNIZED);
      return;
    }
    for (const recipient of splitAddressList(value)) {
      const domain = domainOf(addressOf(recipient));
      if (domain !== null) {
        out.push(domain);
      }
    }
  };
  values.forEach(visit);
  return out;
}

// The policy's list (`values`) as a set of normalized domains. Entries may be "acme.com", "@acme.com"
// or "someone@acme.com"; schema validation rejects anything else, so unrecognized entries are dropped.
export function domainSet(values: unknown[] | undefined): Set<string> {
  const set = new Set<string>();
  for (const entry of values ?? []) {
    const domain = typeof entry === "string" ? domainOf(addressOf(entry)) : null;
    if (typeof domain === "string") {
      set.add(domain);
    }
  }
  return set;
}

export function isValidDomainEntry(entry: unknown): boolean {
  return typeof entry === "string" && typeof domainOf(addressOf(entry)) === "string";
}
