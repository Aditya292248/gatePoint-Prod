// Tenant and role guard for dashboard and audit routes. Runs after authenticateRootAdmin
// and turns req.portalAuth into req.tenant: the one tenant the request acts on, the
// caller's role there and who the caller is. Handlers scope every query by req.tenant.id.
import type { NextFunction, Request, Response as ExpressResponse } from "express";
import { MembershipRole } from "@prisma/client";

import { HttpError } from "../lib/errors";
import type { PortalRequest } from "./portalAuth";

export type TenantRole = "VIEWER" | "REVIEWER" | "ADMIN";

export type TenantActorKind = "root" | "session" | "pat";

export type TenantActor = { kind: "root"; userId?: undefined } | { kind: "session" | "pat"; userId: string };

export interface TenantContext {
  id: string;
  role: MembershipRole;
  actor: TenantActor;
}

export interface RequireTenantRoleOptions {
  /** PAT scopes the route requires. Root and session callers are not scope-checked. */
  scopes?: readonly string[];
  /**
   * Credential kinds the route accepts. Defaults to all three. Some routes need a signed-in
   * user (a session), or a user at all (session or PAT), because they record who acted.
   */
  actors?: readonly TenantActorKind[];
}

const ROLE_RANK: Record<MembershipRole, number> = {
  [MembershipRole.VIEWER]: 0,
  [MembershipRole.REVIEWER]: 1,
  [MembershipRole.ADMIN]: 2,
};

/** Whether `role` is `minRole` or higher. */
export function hasTenantRole(role: MembershipRole, minRole: TenantRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minRole];
}

const ALL_ACTORS: readonly TenantActorKind[] = ["root", "session", "pat"];

const ACTOR_LABELS: Record<TenantActorKind, string> = {
  root: "the root admin token",
  session: "a signed-in session",
  pat: "a personal access token",
};

function guardName(minRole: TenantRole, actors: readonly TenantActorKind[], scopes: readonly string[]): string {
  const parts: string[] = [minRole];
  if (actors.length !== ALL_ACTORS.length) {
    parts.push(actors.join("|"));
  }
  if (scopes.length > 0) {
    parts.push(`scopes=${scopes.join(",")}`);
  }
  return `requireTenantRole(${parts.join(", ")})`;
}

/**
 * Resolves and authorizes the tenant a dashboard request acts on.
 *
 * - 401 unauthorized: no portal credential (authenticateRootAdmin did not run or failed).
 * - 403 insufficient_role: the credential kind is not accepted here, or the role is below
 *   minRole. The root token counts as ADMIN for the tenant named in X-Gatepoint-Tenant.
 * - 403 insufficient_scope: a PAT lacks one of opts.scopes.
 * - 400 tenant_required: a root request without a tenant (kept from getTenantScope).
 *
 * The middleware's function name encodes its arguments, so routes/routeTable.test.ts
 * snapshots the role every route requires.
 */
export function requireTenantRole(minRole: TenantRole, opts: RequireTenantRoleOptions = {}) {
  const actors = opts.actors ?? ALL_ACTORS;
  const scopes = opts.scopes ?? [];
  const minRank = ROLE_RANK[minRole];

  const guard = (req: Request, _res: ExpressResponse, next: NextFunction): void => {
    const auth = (req as PortalRequest).portalAuth;

    if (!auth) {
      next(new HttpError(401, "unauthorized", "Admin authentication is required."));
      return;
    }

    if (!actors.includes(auth.kind)) {
      const accepted = actors.map((kind) => ACTOR_LABELS[kind]).join(" or ");
      next(new HttpError(403, "insufficient_role", `This action requires ${accepted}.`));
      return;
    }

    if (!auth.tenantId) {
      next(
        new HttpError(
          400,
          "tenant_required",
          "Root admin requests must name a tenant with the X-Gatepoint-Tenant header.",
        ),
      );
      return;
    }

    const role = auth.kind === "root" ? MembershipRole.ADMIN : auth.role;

    if (ROLE_RANK[role] < minRank) {
      next(new HttpError(403, "insufficient_role", `This action requires the ${minRole} role or higher.`));
      return;
    }

    if (auth.kind === "pat") {
      const missingScope = scopes.find((scope) => !auth.scopes.includes(scope));

      if (missingScope) {
        next(
          new HttpError(403, "insufficient_scope", `Personal access token is missing required scope: ${missingScope}.`),
        );
        return;
      }
    }

    req.tenant = {
      id: auth.tenantId,
      role,
      actor: auth.kind === "root" ? { kind: "root" } : { kind: auth.kind, userId: auth.userId },
    };

    next();
  };

  Object.defineProperty(guard, "name", { value: guardName(minRole, actors, scopes) });

  return guard;
}

/** The tenant context requireTenantRole set. Throws if a route forgot the guard. */
export function tenantOf(req: Request): TenantContext {
  if (!req.tenant) {
    throw new Error("requireTenantRole must run before this handler.");
  }

  return req.tenant;
}
