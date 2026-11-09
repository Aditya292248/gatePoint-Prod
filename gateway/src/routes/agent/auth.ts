// /v1/auth/challenge, /v1/auth/verify, /v1/auth/certificate
import express from "express";
import { randomBytes } from "crypto";
import jwt from "jsonwebtoken";
import { sign as signEd25519, verify as verifyEd25519 } from "@noble/ed25519";
import { canonicalize } from "json-canonicalize";
import { z } from "zod";

import { env } from "../../env";
import { HttpError } from "../../lib/errors";
import { prisma } from "../../prisma";
import { toBase64Url } from "../../utils/base64";
import { asyncHandler } from "../../lib/asyncHandler";
import {
  textEncoder,
  decodeBase64Url,
  decodeBase64Flexible,
  assertPublicKeyLength,
  assertSignatureLength,
} from "../../lib/ed25519";
import { tenantIdValidator, agentIdValidator } from "../../lib/schemas";
import { authenticateAgent, enforceSignedRequest } from "../../middleware/agentAuth";

const TOKEN_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const challengeSchema = z
  .object({
    tenant_id: tenantIdValidator,
    agent_id: agentIdValidator,
  })
  .strict("Unknown fields are not allowed");

const verifySchema = z
  .object({
    tenant_id: tenantIdValidator,
    agent_id: agentIdValidator,
    ts: z
      .string()
      .min(1, "Timestamp is required")
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z?$/, "Timestamp must be in ISO 8601 format"),
    nonce: z
      .string()
      .min(32, "Nonce must be at least 32 characters")
      .max(128, "Nonce must be at most 128 characters")
      .regex(/^[A-Za-z0-9_-]+$/, "Nonce must be valid base64url format"),
    sig_b64: z
      .string()
      .min(64, "Signature must be at least 64 characters")
      .max(256, "Signature must be at most 256 characters")
      .regex(/^[A-Za-z0-9_-]+$/, "Signature must be valid base64url format"),
  })
  .strict("Unknown fields are not allowed");

const certificateRequestSchema = z
  .object({
    subject_pubkey_b64url: z
      .string()
      .min(32, "Subject public key must be at least 32 characters")
      .max(256, "Subject public key must be at most 256 characters")
      .regex(/^[A-Za-z0-9_-]+$/, "Subject public key must be valid base64url format (no padding)"),
    expires_in_seconds: z
      .number({ coerce: true })
      .int()
      .min(60)
      .max(24 * 60 * 60)
      .optional(),
  })
  .strict("Unknown fields are not allowed");

function encodeAuthMessage(payload: z.infer<typeof verifySchema>): Uint8Array {
  const message = JSON.stringify({
    tenant_id: payload.tenant_id,
    agent_id: payload.agent_id,
    nonce: payload.nonce,
    ts: payload.ts,
  });

  return textEncoder.encode(message);
}

const router = express.Router();

router.post(
  "/v1/auth/challenge",
  asyncHandler(async (req, res) => {
    const payload = challengeSchema.parse(req.body);

    const agent = await prisma.agent.findUnique({ where: { id: payload.agent_id } });

    if (!agent || agent.tenantId !== payload.tenant_id) {
      throw new HttpError(404, "agent_not_found", "Agent not found for tenant.");
    }

    const nonce = toBase64Url(randomBytes(32));
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);

    await prisma.nonce.create({
      data: {
        nonce,
        tenantId: payload.tenant_id,
        agentId: payload.agent_id,
      },
    });

    res.json({ nonce, expires_at: expiresAt.toISOString() });
  }),
);

router.post(
  "/v1/auth/verify",
  asyncHandler(async (req, res) => {
    const payload = verifySchema.parse(req.body);

    const agent = await prisma.agent.findUnique({
      where: { id: payload.agent_id },
      include: { keys: { orderBy: { createdAt: "desc" } } },
    });

    if (!agent || agent.tenantId !== payload.tenant_id) {
      throw new HttpError(401, "agent_not_authorized", "Agent is not registered for tenant.");
    }

    if (agent.keys.length === 0) {
      throw new HttpError(400, "agent_missing_key", "Agent does not have any registered keys.");
    }

    const nonceRecord = await prisma.nonce.findUnique({ where: { nonce: payload.nonce } });

    if (!nonceRecord || nonceRecord.agentId !== payload.agent_id || nonceRecord.tenantId !== payload.tenant_id) {
      throw new HttpError(400, "invalid_nonce", "Nonce is not valid for the provided agent and tenant.");
    }

    if (nonceRecord.usedAt) {
      throw new HttpError(409, "nonce_used", "Nonce has already been used.");
    }

    const now = Date.now();
    const nonceCreatedAt = nonceRecord.createdAt.getTime();
    if (now - nonceCreatedAt > CHALLENGE_TTL_MS) {
      throw new HttpError(400, "nonce_expired", "Nonce has expired.");
    }

    const timestamp = new Date(payload.ts);
    if (Number.isNaN(timestamp.getTime())) {
      throw new HttpError(400, "invalid_timestamp", "Timestamp must be an ISO 8601 string.");
    }

    if (Math.abs(now - timestamp.getTime()) > CHALLENGE_TTL_MS) {
      throw new HttpError(400, "timestamp_out_of_range", "Timestamp is outside the allowed window.");
    }

    const signature = decodeBase64Url(payload.sig_b64);
    assertSignatureLength(signature);

    const latestKey = agent.keys[0];

    // Check if the key is revoked
    if (latestKey.revokedAt) {
      throw new HttpError(
        401,
        "key_revoked",
        `Agent key was revoked at ${latestKey.revokedAt.toISOString()}. Reason: ${latestKey.revokedReason || "No reason provided"}`,
      );
    }

    const publicKey = decodeBase64Url(latestKey.pubkeyB64url);
    assertPublicKeyLength(publicKey);

    const message = encodeAuthMessage(payload);
    const signatureValid = await verifyEd25519(signature, message, publicKey);

    if (!signatureValid) {
      throw new HttpError(401, "signature_invalid", "Signature validation failed.");
    }

    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    const token = jwt.sign(
      {
        sub: payload.agent_id,
        tenant_id: payload.tenant_id,
        nonce: payload.nonce,
      },
      env.JWT_SECRET,
      { expiresIn: Math.floor(TOKEN_TTL_MS / 1000) },
    );

    await prisma.nonce.update({
      where: { nonce: payload.nonce },
      data: { usedAt: new Date() },
    });

    res.json({ access_token: token, token_type: "Bearer", expires_at: expiresAt.toISOString() });
  }),
);

router.post(
  "/v1/auth/certificate",
  authenticateAgent,
  asyncHandler(enforceSignedRequest),
  asyncHandler(async (req, res) => {
    if (!req.auth) {
      throw new HttpError(500, "internal_server_error", "Missing authentication context.");
    }

    if (!env.GW_CA_ED25519_PRIVATE_B64 || !env.GW_CA_ED25519_PUBLIC_B64) {
      throw new HttpError(503, "certificate_unavailable", "Gateway certificate authority is not configured.");
    }

    const payload = certificateRequestSchema.parse(req.body);
    const expiresInSeconds = payload.expires_in_seconds ?? 15 * 60;

    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + expiresInSeconds * 1000);

    const certificate = {
      tenant_id: req.auth.tenantId,
      agent_id: req.auth.agentId,
      token_nonce: req.auth.tokenNonce,
      issued_at: issuedAt.toISOString(),
      expires_at: expiresAt.toISOString(),
      subject_pubkey_b64url: payload.subject_pubkey_b64url,
      issuer_pubkey_b64url: toBase64Url(decodeBase64Flexible(env.GW_CA_ED25519_PUBLIC_B64)),
    } as const;

    const canonicalCertificate = canonicalize(certificate);
    const certificateBytes = textEncoder.encode(canonicalCertificate);
    const caPrivateKey = decodeBase64Flexible(env.GW_CA_ED25519_PRIVATE_B64);

    if (caPrivateKey.length !== 32) {
      throw new HttpError(500, "certificate_authority_invalid", "Gateway CA private key must be 32 bytes.");
    }

    const signature = await signEd25519(certificateBytes, caPrivateKey);

    res.json({
      certificate,
      signature_b64url: toBase64Url(Buffer.from(signature)),
    });
  }),
);

export { router as agentAuthRoutes };
