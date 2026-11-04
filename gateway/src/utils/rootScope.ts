import { HttpError } from "../lib/errors";

/** Header a root-token caller uses to name the tenant it is acting on. */
export const ROOT_TENANT_HEADER = "x-gatepoint-tenant";

/**
 * Routes that are genuinely cross-tenant, so a root-token request may omit the
 * tenant header. Tenant creation is the only one: the tenant does not exist yet.
 */
const CROSS_TENANT_ROOT_ROUTES: ReadonlySet<string> = new Set(["POST /v1/tenants"]);

export function isCrossTenantRootRoute(method: string, path: string): boolean {
  const normalizedPath = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return CROSS_TENANT_ROOT_ROUTES.has(`${method.toUpperCase()} ${normalizedPath}`);
}

/** Parses ROOT_ADMIN_ALLOWED_IPS (comma-separated). Unset or empty means no restriction. */
export function parseAllowedIps(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }

  return raw
    .split(",")
    .map((value) => normalizeIp(value.trim()))
    .filter((value) => value.length > 0);
}

/** Strips the IPv4-mapped IPv6 prefix so "::ffff:10.0.0.1" matches "10.0.0.1". */
export function normalizeIp(ip: string): string {
  return ip.toLowerCase().startsWith("::ffff:") && ip.includes(".") ? ip.slice(7) : ip;
}

export interface ResolveRootScopeInput {
  headerTenant: string | undefined;
  ip: string | undefined;
  allowedIps: readonly string[];
  method: string;
  path: string;
  tenantExists: (tenantId: string) => Promise<boolean>;
}

/**
 * Decides which tenant a request authenticated with ROOT_ADMIN_TOKEN acts on.
 * Returns null only for cross-tenant routes; throws 403 for a disallowed IP,
 * 400 when the tenant header is missing, and 404 when the tenant is unknown.
 */
export async function resolveRootScope(input: ResolveRootScopeInput): Promise<{ tenantId: string | null }> {
  if (input.allowedIps.length > 0) {
    const ip = input.ip ? normalizeIp(input.ip) : undefined;

    if (!ip || !input.allowedIps.includes(ip)) {
      throw new HttpError(403, "forbidden", "Root admin token is not allowed from this address.");
    }
  }

  if (isCrossTenantRootRoute(input.method, input.path)) {
    return { tenantId: null };
  }

  const tenantId = input.headerTenant?.trim();

  if (!tenantId) {
    throw new HttpError(400, "tenant_required", "Root admin requests must name a tenant with the X-Gatepoint-Tenant header.");
  }

  if (!(await input.tenantExists(tenantId))) {
    throw new HttpError(404, "tenant_not_found", "Tenant could not be found.");
  }

  return { tenantId };
}
