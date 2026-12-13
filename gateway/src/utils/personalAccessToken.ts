import { prisma } from "../prisma";
import { verifyApiKey } from "./security";
import { workspaceAccessEnded } from "./workspaceAccess";

/** How many leading characters of a token are stored in the clear, to find its row. */
export const PAT_PREFIX_LENGTH = 8;

export async function findActivePersonalAccessToken(token: string) {
  if (!token || token.length < PAT_PREFIX_LENGTH) {
    return null;
  }

  const prefix = token.slice(0, PAT_PREFIX_LENGTH);
  const candidates = await prisma.portalPersonalAccessToken.findMany({
    where: {
      tokenPrefix: prefix,
      revokedAt: null,
    },
    // membership: the one it was issued under, null once the member was removed (middleware/portalAuth.ts).
    include: { tenant: { select: { accessEndsAt: true } }, membership: { select: { role: true } } },
  });

  for (const candidate of candidates) {
    const matches = await verifyApiKey(token, candidate.tokenHash);
    if (!matches) {
      continue;
    }

    if (candidate.expiresAt.getTime() <= Date.now() || workspaceAccessEnded(candidate.tenant)) {
      continue;
    }

    return candidate;
  }

  return null;
}

export async function touchPersonalAccessToken(tokenId: string): Promise<void> {
  await prisma.portalPersonalAccessToken.update({
    where: { id: tokenId },
    data: { lastUsedAt: new Date() },
  });
}

export async function revokePersonalAccessToken(tokenId: string): Promise<Date> {
  const revokedAt = new Date();

  await prisma.portalPersonalAccessToken.update({
    where: { id: tokenId },
    data: { revokedAt },
  });

  return revokedAt;
}
