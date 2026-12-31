import type { Session } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { hashRefreshToken } from './token.util';

/** **The one answer to "is this refresh cookie signed in?"**, for every seat that reads it:
 *  refresh, logout, and the WS upgrade. The token before the current one still counts, because
 *  a phone that lost the reply to its last refresh holds exactly that one (ADR-0020). */
export async function findLiveSession(
  prisma: PrismaService,
  refreshTokenRaw: string,
): Promise<Session | null> {
  const hash = hashRefreshToken(refreshTokenRaw);
  const session = await prisma.session.findFirst({
    where: { OR: [{ refreshTokenHash: hash }, { previousTokenHash: hash }] },
  });
  if (!session || session.revokedAt || session.expiresAt < new Date()) return null;
  return session;
}
