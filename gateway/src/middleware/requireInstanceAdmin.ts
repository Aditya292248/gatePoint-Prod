// Instance-admin guard for /v1/admin/*, after requireTenantRole("ADMIN", ...): an ADMIN of the
// instance-owner workspace (the first one signed up, providers/instanceOwner.ts) is an instance
// admin; an ADMIN of any other workspace gets 403 not_instance_admin.
import type { NextFunction, Request, Response } from "express";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { tenantOf } from "./requireTenantRole";

export async function requireInstanceAdmin(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantOf(req).id },
      select: { isInstanceOwner: true },
    });
    if (!tenant?.isInstanceOwner) {
      throw new HttpError(
        403,
        "not_instance_admin",
        "Only admins of the workspace that owns this Gatepoint server can change its settings.",
      );
    }
    next();
  } catch (error) {
    next(error);
  }
}
