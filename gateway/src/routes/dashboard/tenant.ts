// GET /v1/dashboard/tenant
import express from "express";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { asyncHandler } from "../../lib/asyncHandler";
import { authenticateRootAdmin } from "../../middleware/portalAuth";
import { requireTenantRole, tenantOf } from "../../middleware/requireTenantRole";

const router = express.Router();

router.get(
  "/v1/dashboard/tenant",
  authenticateRootAdmin,
  requireTenantRole("VIEWER", { actors: ["session"] }),
  asyncHandler(async (req, res) => {
    const tenant = tenantOf(req);

    const tenantRecord = await prisma.tenant.findUnique({
      where: { id: tenant.id },
      select: { id: true, name: true },
    });

    if (!tenantRecord) {
      throw new HttpError(404, "tenant_not_found", "Tenant could not be found.");
    }

    // The caller's own role in this workspace (the web app's sidebar shows it) and their user id
    // (their own permissions live at /v1/dashboard/people/:userId).
    res.json({
      tenant: { id: tenantRecord.id, name: tenantRecord.name },
      role: tenant.role,
      user_id: tenant.actor.userId ?? null,
    });
  }),
);

export { router as dashboardTenantRoutes };
