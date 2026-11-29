import { createHash, randomBytes } from "crypto";
import { prisma } from "../prisma";
import { MembershipRole } from "@prisma/client";

export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface CreatePortalSessionOptions {
  tenantId: string;
  userId: string;
  role: MembershipRole;
  ttlMs?: number;
}

export interface PortalSessionResult {
  token: string;
  expiresAt: Date;
}

export const generateSessionToken = () => randomBytes(48).toString("base64url");

export const hashSessionToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const createPortalSession = async ({
  tenantId,
  userId,
  role,
  ttlMs = DEFAULT_SESSION_TTL_MS,
}: CreatePortalSessionOptions): Promise<PortalSessionResult> => {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + ttlMs);

  await prisma.portalSession.create({
    data: {
      tokenHash,
      tenantId,
      userId,
      role,
      expiresAt,
    },
  });

  return { token, expiresAt };
};

export const findActivePortalSession = async (token: string) => {
  const tokenHash = hashSessionToken(token);

  return prisma.portalSession.findUnique({
    where: { tokenHash },
    // accessEndsAt: a session in a workspace whose access has ended is refused (utils/workspaceAccess.ts).
    include: { tenant: { select: { accessEndsAt: true } } },
  });
};

export const touchPortalSession = async (sessionId: string) => {
  await prisma.portalSession.update({
    where: { id: sessionId },
    data: { lastUsedAt: new Date() },
  });
};

export const revokePortalSession = async (sessionId: string) => {
  await prisma.portalSession.update({
    where: { id: sessionId },
    data: { revokedAt: new Date() },
  });
};
