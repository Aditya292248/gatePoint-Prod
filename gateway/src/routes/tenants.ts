// POST /v1/tenants (root admin token only)
import express from "express";
import { z } from "zod";

import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { generateApiKey, hashApiKey, sanitizeTenantId } from "../utils/security";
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
    api_key_name: z
      .string()
      .min(1, "API key name must be at least 1 character")
      .max(128, "API key name must be at most 128 characters")
      .regex(/^[a-zA-Z0-9_-]+$/, "API key name must contain only alphanumeric characters, underscores, and hyphens")
      .optional(),
    expires_in_days: z.number().int().min(1).max(365).optional(),
  })
  .strict("Unknown fields are not allowed");

const router = express.Router();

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

    // Generate API key
    const apiKey = generateApiKey();
    const keyHash = await hashApiKey(apiKey);

    // Calculate expiration date if provided
    const expiresAt = payload.expires_in_days
      ? new Date(Date.now() + payload.expires_in_days * 24 * 60 * 60 * 1000)
      : null;

    // Create tenant and API key in transaction
    await prisma.$transaction(async (tx) => {
      // Create tenant
      await tx.tenant.create({
        data: {
          id: payload.tenant_id,
          name: payload.name,
          // Create API key in the same transaction
          apiKey: {
            create: {
              keyHash,
              name: payload.api_key_name || "Default API Key",
              expiresAt,
              isActive: true,
            },
          },
        },
      });
      await seedGridDefaults(tx, payload.tenant_id);
    });

    // Log tenant creation for audit
    console.info("Tenant created:", {
      tenantId: sanitizeTenantId(payload.tenant_id),
      name: payload.name,
      hasApiKey: true,
      expiresAt: expiresAt?.toISOString(),
      timestamp: new Date().toISOString(),
    });

    res.status(201).json({
      tenant_id: payload.tenant_id,
      api_key: apiKey, // Only returned once during creation
      expires_at: expiresAt?.toISOString() || null,
    });
  }),
);

export { router as tenantRoutes };
