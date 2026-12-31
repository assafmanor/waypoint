import type { Prisma } from '@prisma/client';
import type { AssistantMark } from '@waypoint/shared';
import type { PrismaService } from '../prisma/prisma.service';

interface MarkRow {
  entityType: string;
  entityId: string;
  actorUserId: string;
  requestId: string;
  name: string;
  createdAt: Date;
}

/**
 * The items whose LATEST change came from an assistant (ADR-0245): a person's later edit takes
 * the label off. It starts from the trip's assistant requests rather than its whole change log,
 * so a trip no assistant touched pays one empty index read on every snapshot.
 */
export function assistantMarksQuery(
  prisma: PrismaService,
  tripId: string,
): Prisma.PrismaPromise<MarkRow[]> {
  return prisma.$queryRaw<MarkRow[]>`
    SELECT c."entityType", c."entityId", c."actorUserId", c."createdAt",
           r."id" AS "requestId", a."name"
    FROM "AssistantRequest" r
    JOIN "Change" c ON c."assistantRequestId" = r."id"
    JOIN "AssistantConnection" a ON a."id" = r."connectionId"
    WHERE r."tripId" = ${tripId}
      AND c."action" <> 'delete'
      AND NOT EXISTS (
        SELECT 1 FROM "Change" n
        WHERE n."tripId" = ${tripId} AND n."seq" > c."seq"
          AND n."entityType" = c."entityType" AND n."entityId" = c."entityId"
      )
    ORDER BY c."seq" DESC`;
}

export const toAssistantMarkDto = (row: MarkRow): AssistantMark => ({
  entityType: row.entityType as AssistantMark['entityType'],
  entityId: row.entityId,
  actorUserId: row.actorUserId,
  assistant: { requestId: row.requestId, name: row.name },
  changedAt: row.createdAt.toISOString(),
});
