// POST /v1/tenants (root admin token only)
import type { Prisma } from "@prisma/client";
import express from "express";
import { z } from "zod";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { sanitizeTenantId } from "../utils/security";
import { asyncHandler } from "../lib/asyncHandler";
import { seedGridDefaults } from "../policies/gridCells";
import { type PortalRequest, authenticateRootAdmin } from "../middleware/portalAuth";

const createTenantSchema = z
  .object({
    tenant_id: z
      .string()
      .min(3, "Tenant ID must be at least 3 characters")
      .max(128, "Tenant ID must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "Tenant ID must contain only alphanumeric characters, underscores, and hyphens")
      .refine((val) => !val.includes("..") && !val.includes("\\") && !val.includes("\0"), {
        message: "Tenant ID cannot contain path traversal patterns or null bytes",
      }),
    name: z
      .string()
      .min(1, "Tenant name is required")
      .max(256, "Tenant name must be at most 256 characters")
      .refine((val) => !val.includes("\0"), {
        message: "Tenant name cannot contain null bytes",
      }),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

/**
 * The rows of a tenant created by the root admin, in the caller's transaction. It has no users, so
 * it never becomes the instance owner: that is the first workspace created with an ADMIN
 * (portal/accounts.ts insertPortalAccount), whose admins can then reach /v1/admin/providers.
 */
export async function insertRootTenant(tx: Prisma.TransactionClient, id: string, name: string): Promise<void> {
  await tx.tenant.create({ data: { id, name } });
  await seedGridDefaults(tx, id);
}

router.post(
  "/v1/tenants",
  authenticateRootAdmin,
  asyncHandler(async (req, res) => {
    const auth = (req as PortalRequest).portalAuth;
    if (auth?.kind !== "root") {
      throw new HttpError(403, "forbidden", "Only platform administrators can create tenants.");
    }

    const payload = createTenantSchema.parse(req.body);

    // Check if tenant already exists
    const existingTenant = await prisma.tenant.findUnique({
      where: { id: payload.tenant_id },
    });

    if (existingTenant) {
      throw new HttpError(409, "tenant_exists", "Tenant with this ID already exists.");
    }

    await prisma.$transaction((tx) => insertRootTenant(tx, payload.tenant_id, payload.name));

    // Log tenant creation for audit
    console.info("Tenant created:", {
      tenantId: sanitizeTenantId(payload.tenant_id),
      name: payload.name,
      timestamp: new Date().toISOString(),
    });

    res.status(201).json({ tenant_id: payload.tenant_id, name: payload.name });
  }),
);

export { router as tenantRoutes };
