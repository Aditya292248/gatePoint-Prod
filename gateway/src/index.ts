import express, { NextFunction, Request, Response } from "express";
import { randomBytes } from "crypto";
import { TextEncoder } from "util";
import jwt from "jsonwebtoken";
import { verify as verifyEd25519 } from "@noble/ed25519";
import { Prisma } from "@prisma/client";
import { z, ZodError } from "zod";

import { env, port } from "./env";
import { prisma } from "./prisma";

const TOKEN_TTL_MS = 15 * 60 * 1000;
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

type AsyncHandler = (req: Request, res: Response, next: NextFunction) => Promise<void>;

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

function asyncHandler(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    void fn(req, res, next).catch(next);
  };
}

function toBase64Url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function decodeBase64Url(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

const registerAgentSchema = z.object({
  tenant_id: z.string().min(1),
  agent_id: z.string().min(1),
  agent_pubkey_b64url: z.string().min(1),
});

const challengeSchema = z.object({
  tenant_id: z.string().min(1),
  agent_id: z.string().min(1),
});

const verifySchema = z.object({
  tenant_id: z.string().min(1),
  agent_id: z.string().min(1),
  ts: z.string().min(1),
  nonce: z.string().min(1),
  sig_b64: z.string().min(1),
});

const textEncoder = new TextEncoder();

function encodeAuthMessage(payload: z.infer<typeof verifySchema>): Uint8Array {
  const message = JSON.stringify({
    tenant_id: payload.tenant_id,
    agent_id: payload.agent_id,
    nonce: payload.nonce,
    ts: payload.ts,
  });

  return textEncoder.encode(message);
}

function assertPublicKeyLength(publicKey: Buffer): void {
  if (publicKey.length !== 32) {
    throw new HttpError(
      400,
      "invalid_public_key",
      "Agent public key must decode to exactly 32 bytes.",
    );
  }
}

function assertSignatureLength(signature: Buffer): void {
  if (signature.length !== 64) {
    throw new HttpError(400, "invalid_signature", "Signature must decode to exactly 64 bytes.");
  }
}

const app = express();

app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.post(
  "/v1/agents/register",
  asyncHandler(async (req, res) => {
    const payload = registerAgentSchema.parse(req.body);

    const decodedKey = decodeBase64Url(payload.agent_pubkey_b64url);
    assertPublicKeyLength(decodedKey);

    const existingAgent = await prisma.agent.findUnique({
      where: { id: payload.agent_id },
    });

    if (existingAgent && existingAgent.tenantId !== payload.tenant_id) {
      throw new HttpError(
        409,
        "agent_tenant_conflict",
        "Agent already registered under a different tenant.",
      );
    }

    let createdKey = false;

    try {
      await prisma.$transaction(async (tx) => {
        await tx.tenant.upsert({
          where: { id: payload.tenant_id },
          create: { id: payload.tenant_id, name: payload.tenant_id },
          update: {},
        });

        if (!existingAgent) {
          await tx.agent.create({
            data: {
              id: payload.agent_id,
              tenantId: payload.tenant_id,
              name: payload.agent_id,
            },
          });
        }

        const existingKey = await tx.agentKey.findFirst({
          where: {
            agentId: payload.agent_id,
            pubkeyB64url: payload.agent_pubkey_b64url,
          },
        });

        if (!existingKey) {
          createdKey = true;
          await tx.agentKey.create({
            data: {
              agentId: payload.agent_id,
              pubkeyB64url: payload.agent_pubkey_b64url,
            },
          });
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new HttpError(409, "public_key_conflict", "Public key is already registered.");
      }

      throw error;
    }

    res.status(createdKey ? 201 : 200).json({ agent_id: payload.agent_id });
  }),
);

app.post(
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

app.post(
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

app.use((_req, res) => {
  res.status(404).json({ error: { code: "not_found", message: "Not Found" } });
});

app.use(
  (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: "invalid_request",
          message: "Request body validation failed.",
          details: err.flatten(),
        },
      });
      return;
    }

    console.error(err);
    res.status(500).json({ error: { code: "internal_server_error", message: "An unexpected error occurred." } });
  },
);

export function startServer(): void {
  app.listen(port, () => {
    console.log(`Gateway listening on port ${port}`);
  });
}

export { app };

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
