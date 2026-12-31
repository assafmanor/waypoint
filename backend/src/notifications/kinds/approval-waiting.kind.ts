// `approval.waiting`: a change the person asked their assistant for is still waiting for their
// yes (ADR-0245).
//
// It waits a few minutes before speaking, because most requests are answered in the assistant's
// own box and never need it. One send covers everything waiting when it goes out, so twenty
// changes asked for together are one notification.
import { accessAllows, currentZone, NOTIFICATION_KIND } from '@waypoint/shared';
import { accessNeeded } from '../../assistant/approvals/approval-plan';
import { assistantAccess } from '../../assistant/assistant-access';
import {
  DEDUP,
  NOTIFY_PREF,
  type DueInput,
  type DueSend,
  type NotificationKind,
} from '../notification-kind';
import { approvalWaitingPayload } from '../notify-copy';
import { tripAudience } from './trip-audience';

/** Claude's approval box can stay open for up to about four minutes. */
export const ANSWER_GRACE_MS = 5 * 60 * 1000;

/** Long enough that a request made before bed arrives after quiet hours, with time left. */
const STALE_AFTER_MS = 12 * 60 * 60 * 1000;

export const approvalWaitingKind: NotificationKind = {
  id: NOTIFICATION_KIND.APPROVAL_WAITING,
  timeCritical: false,
  staleAfterMs: STALE_AFTER_MS,
  dedup: DEDUP.BY_INSTANT,
  pref: NOTIFY_PREF.OBLIGATIONS,

  async due({ prisma, nowMs, zonesFor }: DueInput): Promise<DueSend[]> {
    if (!accessAllows(assistantAccess(), 'plans')) return [];
    const rows = await prisma.pendingApproval.findMany({
      where: {
        status: 'pending',
        expiresAt: { gt: new Date(nowMs) },
        // The page would answer these two "no longer active", so nobody is called to it.
        connection: { revokedAt: null },
        trip: { assistantsAllowed: true },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        userId: true,
        tripId: true,
        createdAt: true,
        expiresAt: true,
        trip: { select: { name: true } },
        operations: true,
      },
    });
    const found = rows.filter((row) =>
      accessAllows(assistantAccess(), accessNeeded(row.operations)),
    );
    if (found.length === 0) return [];

    const audience = await tripAudience(prisma, found, nowMs);
    const waiting = found.filter((row) => audience.members(row.tripId).includes(row.userId));
    const userIds = [...new Set(waiting.map((row) => row.userId))];
    const told = await prisma.notificationSend.groupBy({
      by: ['userId'],
      where: { kind: NOTIFICATION_KIND.APPROVAL_WAITING, userId: { in: userIds } },
      _max: { sentAt: true },
    });
    const toldAt = new Map(told.map((row) => [row.userId, row._max.sentAt?.getTime() ?? 0]));

    const sends: DueSend[] = [];
    for (const userId of userIds) {
      const mine = waiting.filter((row) => row.userId === userId);
      const first = mine.find((row) => {
        const asked = row.createdAt.getTime();
        const age = nowMs - asked - ANSWER_GRACE_MS;
        return asked > (toldAt.get(userId) ?? 0) && age >= 0 && age <= STALE_AFTER_MS;
      });
      if (!first) continue;
      const zones = await zonesFor(first.tripId);
      sends.push({
        userId,
        tripId: first.tripId,
        kind: NOTIFICATION_KIND.APPROVAL_WAITING,
        subjectId: first.id,
        aimedAtMs: first.createdAt.getTime() + ANSWER_GRACE_MS,
        payload: approvalWaitingPayload({
          approvalId: first.id,
          tripName: first.trip.name,
          count: mine.length,
          expiresAtMs: first.expiresAt.getTime(),
          nowMs,
          zone: currentZone(nowMs, zones.crossings, zones.primaryZone),
        }),
      });
    }
    return sends;
  },
};
