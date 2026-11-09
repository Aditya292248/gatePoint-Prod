// Agent authentication: the Bearer access token, then the Ed25519 request signature.
import { NextFunction, Request, Response as ExpressResponse } from "express";
import jwt from "jsonwebtoken";
import { verify as verifyEd25519 } from "@noble/ed25519";
import { Prisma } from "@prisma/client";

import { env } from "../env";
import { HttpError } from "../lib/errors";
import { prisma } from "../prisma";
import { buildSignedRequestCanonical, resolveSignatureHeaders } from "../utils/signatureHeaders";
import { type AsyncHandler } from "../lib/asyncHandler";
import { textEncoder, decodeBase64Url, assertPublicKeyLength, assertSignatureLength } from "../lib/ed25519";

const SIGNATURE_TTL_MS = 5 * 60 * 1000;

function authenticateAgent(req: Request, _res: ExpressResponse, next: NextFunction): void {
  const authorization = req.header("authorization");

  if (!authorization) {
    next(new HttpError(401, "unauthorized", "Missing Authorization header."));
    return;
  }

  const [scheme, token] = authorization.split(" ");

  if (!scheme || scheme.toLowerCase() !== "bearer" || !token) {
    next(new HttpError(401, "unauthorized", "Authorization header must be a Bearer token."));
    return;
  }

  try {
    const payload = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload & {
      sub?: string;
      tenant_id?: string;
      nonce?: string;
    };

    if (!payload.sub || !payload.tenant_id || !payload.nonce) {
      throw new HttpError(401, "unauthorized", "Token payload missing required claims.");
    }

    req.auth = {
      agentId: payload.sub,
      tenantId: payload.tenant_id,
      tokenNonce: payload.nonce,
    };
  } catch (error) {
    if (error instanceof HttpError) {
      next(error);
      return;
    }

    next(new HttpError(401, "unauthorized", "Invalid or expired access token."));
    return;
  }

  next();
}

function normalizeQuery(query: Request["query"]): Record<string, unknown> | undefined {
  const entries = Object.entries(query ?? {});

  if (entries.length === 0) {
    return undefined;
  }

  return entries.reduce<Record<string, unknown>>((acc, [key, value]) => {
    acc[key] = value;
    return acc;
  }, {});
}

const enforceSignedRequest: AsyncHandler = async (req, _res, next) => {
  if (!req.auth) {
    throw new HttpError(500, "internal_server_error", "Request missing authentication context.");
  }

  const signatureHeaders = resolveSignatureHeaders((name) => req.header(name));
  const { date: dateHeader, nonce: nonceHeader, signature: signatureHeader, alg: algHeader } = signatureHeaders;

  if (algHeader !== "Ed25519") {
    throw new HttpError(400, "unsupported_algorithm", "Only Ed25519 signatures are supported.");
  }

  const requestTimestamp = new Date(dateHeader);

  if (Number.isNaN(requestTimestamp.getTime())) {
    throw new HttpError(
      400,
      "invalid_signature_timestamp",
      `${signatureHeaders.dateHeaderName} must be an ISO 8601 timestamp.`,
    );
  }

  const now = Date.now();

  if (Math.abs(now - requestTimestamp.getTime()) > SIGNATURE_TTL_MS) {
    throw new HttpError(400, "signature_timestamp_out_of_range", "Signature timestamp is outside the allowed window.");
  }

  const signature = decodeBase64Url(signatureHeader);
  assertSignatureLength(signature);

  const agent = await prisma.agent.findUnique({
    where: { id: req.auth.agentId },
    include: { keys: { orderBy: { createdAt: "desc" } } },
  });

  if (!agent || agent.tenantId !== req.auth.tenantId) {
    throw new HttpError(401, "agent_not_authorized", "Agent is not registered for tenant.");
  }

  if (agent.keys.length === 0) {
    throw new HttpError(400, "agent_missing_key", "Agent does not have any registered keys.");
  }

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

  const [path] = req.originalUrl.split("?");
  // Canonicalize with the header names the client sent (x-gatepoint-* or legacy x-conduit-*):
  // they are part of the signed payload.
  const canonicalPayload = buildSignedRequestCanonical({
    tenantId: req.auth.tenantId,
    agentId: req.auth.agentId,
    method: req.method,
    path,
    query: normalizeQuery(req.query),
    headers: signatureHeaders.canonicalHeaders,
    body: req.body,
  });

  const payloadBytes = textEncoder.encode(canonicalPayload);
  const signatureValid = await verifyEd25519(signature, payloadBytes, publicKey);

  if (!signatureValid) {
    throw new HttpError(401, "signature_invalid", "Signature validation failed.");
  }

  req.agentPublicKeyB64Url = latestKey.pubkeyB64url;

  try {
    await prisma.requestNonce.create({
      data: {
        nonce: nonceHeader,
        tenantId: req.auth.tenantId,
        agentId: req.auth.agentId,
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, "replay_detected", "The provided request nonce has already been used.");
    }

    throw error;
  }

  next();
};

export { authenticateAgent, enforceSignedRequest };
