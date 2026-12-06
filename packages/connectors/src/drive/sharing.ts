// Who a Drive permission lets in, for the sharing facts. Address parsing is Gmail's recipient logic and
// domain normalization comes from @gatepoint/policy, so a grantee's domain here, a Gmail recipient's
// domain and the policy engine's any_domain_* operators always agree on what a domain is.
import { domainSet, recipientDomains } from "@gatepoint/policy";

import { parseMailbox } from "../gmail/recipients.js";

// The fields of a permission the facts read. Matches both DrivePermission (upstream) and
// DrivePermissionInput (a share the agent asks for).
export interface DrivePermissionLike {
  type: "user" | "group" | "domain" | "anyone";
  emailAddress?: string;
  domain?: string;
}

// A bare domain ("acme.com"), lowercased and in punycode, or null for anything else: an address, a list,
// a single label, a URL.
export function normalizeDomain(value: string): string | null {
  const text = value.trim();
  if (text === "" || /[@\s,;]/.test(text)) return null;
  const found = recipientDomains([text]);
  if (found.length !== 1 || typeof found[0] !== "string") return null;
  return found[0].includes(".") ? found[0] : null;
}

// The domain a permission names: the user's or group's address domain, or the domain itself. Null for
// anyone, and for an address or domain that does not parse (the facts treat that as outside).
export function drivePermissionDomain(permission: DrivePermissionLike): string | null {
  if (permission.type === "anyone") return null;
  if (permission.type === "domain") return normalizeDomain(permission.domain ?? "");
  return parseMailbox(permission.emailAddress ?? "")?.domain ?? null;
}

export type IsVerifiedDomain = (domain: string) => boolean;

export function verifiedTest(tenantVerifiedDomains: readonly string[]): IsVerifiedDomain {
  const verified = domainSet([...tenantVerifiedDomains]);
  return (domain) => verified.has(domain);
}

// Lets in someone outside the organization: anyone with the link, or a person, group or domain whose
// domain is not verified. A grantee that does not parse counts as outside.
export function isExternalDrivePermission(permission: DrivePermissionLike, isVerified: IsVerifiedDomain): boolean {
  if (permission.type === "anyone") return true;
  const domain = drivePermissionDomain(permission);
  return domain === null || !isVerified(domain);
}

// Makes the file public: anyone with the link, or everyone at a domain that is not the organization's.
// A single outside person is external but not public.
export function isPublicDrivePermission(permission: DrivePermissionLike, isVerified: IsVerifiedDomain): boolean {
  if (permission.type === "anyone") return true;
  if (permission.type !== "domain") return false;
  const domain = drivePermissionDomain(permission);
  return domain === null || !isVerified(domain);
}

// The distinct domains a set of permissions names, sorted. Anyone and unparseable grantees add none.
export function drivePermissionDomains(permissions: readonly DrivePermissionLike[]): string[] {
  const domains = new Set<string>();
  for (const permission of permissions) {
    const domain = drivePermissionDomain(permission);
    if (domain !== null) domains.add(domain);
  }
  return [...domains].sort();
}
