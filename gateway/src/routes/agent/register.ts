// POST /v1/agents/register (tenant API key)
import express from "express";
import { randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { Base64ValidationError } from "../../utils/base64";
import { logAuditEventAsync, extractAuditContext, AUDIT_EVENTS } from "../../services/auditLog";
import { asyncHandler } from "../../lib/asyncHandler";
import { decodeBase64Url, assertPublicKeyLength } from "../../lib/ed25519";
import { tenantIdValidator, tenantNameValidator, agentIdValidator } from "../../lib/schemas";
import { authenticateTenantApiKey } from "../../middleware/tenantApiKey";

const registerAgentSchema = z
  .object({
    tenant_id: tenantIdValidator.optional(),
    tenant_name: tenantNameValidator.optional(),
    agent_id: agentIdValidator.optional(),
    agent_name: z
      .string()
      .min(1, "Agent name must be at least 1 character")
      .max(128, "Agent name must be at most 128 characters")
      .optional(),
    agent_pubkey_b64url: z
      .string()
      .min(1, "Agent public key is required")
      .regex(/^[A-Za-z0-9_-]+$/, "Agent public key must be valid base64url format (no padding)")
      .refine((val) => val.length >= 32 && val.length <= 256, {
        message: "Agent public key must be between 32 and 256 characters",
      }),
  })
  .strict("Unknown fields are not allowed")
  .refine((value) => Boolean(value.tenant_id || value.tenant_name), {
    message: "tenant_id or tenant_name is required",
    path: ["tenant_id"],
  });

const router = express.Router();

router.post(
  "/v1/agents/register",
  authenticateTenantApiKey,
  asyncHandler(async (req, res) => {
    const payload = registerAgentSchema.parse(req.body);
    const auditContext = extractAuditContext(req);
    const bodyWithTenant = req.body as { tenant_id?: string; tenant_name?: string };
    const tenantId = bodyWithTenant.tenant_id ?? payload.tenant_id!;
    const tenantName = bodyWithTenant.tenant_name ?? payload.tenant_name ?? null;
    const normalizedAgentName = payload.agent_name?.trim();
    const agentName = normalizedAgentName && normalizedAgentName.length > 0 ? normalizedAgentName : null;

    let agentId: string;
    let hasExistingAgent = false;

    if (payload.agent_id) {
      agentId = payload.agent_id;
      const agentRecord = await prisma.agent.findUnique({ where: { id: agentId } });

      if (!agentRecord || agentRecord.tenantId !== tenantId) {
        const errorCode = !agentRecord ? "agent_not_found" : "agent_tenant_conflict";

        logAuditEventAsync(
          AUDIT_EVENTS.AGENT_REGISTER_FAILURE,
          {
            tenantId,
            agentId,
            success: false,
            errorCode,
            metadata: !agentRecord
              ? undefined
              : {
                  existingTenantId: agentRecord.tenantId,
                },
          },
          auditContext,
        );

        if (!agentRecord) {
          throw new HttpError(404, "agent_not_found", "Agent not found for this tenant.");
        }

        throw new HttpError(409, "agent_tenant_conflict", "Agent already registered under a different tenant.");
      }

      hasExistingAgent = true;
    } else {
      let generatedId = randomUUID();

      // Extremely low probability of collision, but retry if it occurs
      while (await prisma.agent.findUnique({ where: { id: generatedId } })) {
        generatedId = randomUUID();
      }

      agentId = generatedId;
    }

    try {
      const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
      assertPublicKeyLength(decodedKey);
    } catch (error) {
      const errorCode = error instanceof Base64ValidationError ? "invalid_public_key_format" : "invalid_public_key";

      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_REGISTER_FAILURE,
        {
          tenantId,
          agentId,
          success: false,
          errorCode,
          metadata: {
            errorMessage: error instanceof Error ? error.message : String(error),
          },
        },
        auditContext,
      );

      if (error instanceof Base64ValidationError) {
        throw new HttpError(400, "invalid_public_key_format", error.message);
      }

      throw error;
    }

    // Log registration attempt
    logAuditEventAsync(
      AUDIT_EVENTS.AGENT_REGISTER_ATTEMPT,
      {
        tenantId,
        agentId,
        success: false,
        metadata: {
          publicKeyLength: payload.agent_pubkey_b64url.length,
          hasExistingAgent,
        },
      },
      auditContext,
    );

    let createdKey = false;
    let createdAgent = false;
    let registrationTimestamp: Date | null = null;

    try {
      await prisma.$transaction(async (tx) => {
        // Tenant must already exist (verified by API key authentication)
        const agentRecord = await tx.agent.findUnique({ where: { id: agentId } });
        const now = new Date();

        if (!agentRecord) {
          createdAgent = true;
          await tx.agent.create({
            data: {
              id: agentId,
              tenantId,
              name: agentName,
              slug: null,
              registeredAt: now,
            },
          });
          registrationTimestamp = now;
        } else {
          const updates: Prisma.AgentUpdateInput = {};

          if (agentName && agentRecord.name !== agentName) {
            updates.name = agentName;
          }

          if (!agentRecord.registeredAt) {
            updates.registeredAt = now;
            registrationTimestamp = now;
          }

          if (Object.keys(updates).length > 0) {
            await tx.agent.update({
              where: { id: agentId },
              data: updates,
            });
          }
        }

        const existingKey = await tx.agentKey.findFirst({
          where: {
            agentId,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        if (!existingKey) {
          createdKey = true;
          await tx.agentKey.create({
            data: {
              agentId,
              pubkeyB64url: payload.agent_pubkey_b64url,
            },
          });

          if (!registrationTimestamp) {
            const now = new Date();
            registrationTimestamp = now;
            await tx.agent.update({
              where: { id: agentId },
              data: { registeredAt: now },
            });
          }
        }
      });

      // Log successful registration
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_REGISTER_SUCCESS,
        {
          tenantId,
          agentId,
          success: true,
          metadata: {
            createdAgent,
            createdKey,
            publicKeyLength: payload.agent_pubkey_b64url.length,
          },
        },
        auditContext,
      );

      // Log key addition if a new key was created
      if (createdKey) {
        logAuditEventAsync(
          AUDIT_EVENTS.AGENT_KEY_ADD,
          {
            tenantId,
            agentId,
            success: true,
            metadata: {
              publicKeyLength: payload.agent_pubkey_b64url.length,
            },
          },
          auditContext,
        );
      }
    } catch (error) {
      const errorCode =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
          ? "public_key_conflict"
          : "database_error";

      // Log registration failure
      logAuditEventAsync(
        AUDIT_EVENTS.AGENT_REGISTER_FAILURE,
        {
          tenantId,
          agentId,
          success: false,
          errorCode,
          metadata: {
            errorMessage: error instanceof Error ? error.message : String(error),
            prismaErrorCode: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined,
          },
        },
        auditContext,
      );

      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "public_key_conflict", "Public key is already registered.");
      }

      throw error;
    }

    const agentRecord = await prisma.agent.findUnique({
      where: { id: agentId },
      select: { name: true },
    });

    res.status(createdKey ? 201 : 200).json({
      agent_id: agentId,
      agent_name: agentRecord?.name ?? agentName ?? agentId,
      tenant_id: tenantId,
      tenant_name: tenantName ?? undefined,
    });
  }),
);

export { router as agentRegisterRoutes };
