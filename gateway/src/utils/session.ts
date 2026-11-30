import { createHash, randomBytes } from "crypto";
import { prisma } from "../prisma";
import { MembershipRole } from "@prisma/client";
import { membershipIdFor } from "./membership";

export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface CreatePortalSessionOptions {
  tenantId: string;
  userId: string;
  role: MembershipRole;
  ttlMs?: number;
  /** Ends the session no later than this (a hosted demo's end). */
  notAfter?: Date;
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
  notAfter,
}: CreatePortalSessionOptions): Promise<PortalSessionResult> => {
  const membershipId = await membershipIdFor(tenantId, userId);
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const end = Date.now() + ttlMs;
  const expiresAt = new Date(notAfter ? Math.min(end, notAfter.getTime()) : end);

  await prisma.portalSession.create({
    data: {
      tokenHash,
      tenantId,
      userId,
      membershipId,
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
    // membership: the one it was issued under, null once the member was removed (middleware/portalAuth.ts).
    include: { tenant: { select: { accessEndsAt: true } }, membership: { select: { role: true } } },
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
