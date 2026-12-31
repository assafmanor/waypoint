import type { Prisma } from '@prisma/client';
import type { GrantItem } from '../assistant-context';

type Host = Pick<GrantItem, 'entityType' | 'entityId'>;

/** What the database deletes along with these: their notes, tasks, subtasks and links to
 *  documents. The documents themselves stay. */
export async function attachedTo(
  db: Pick<Prisma.TransactionClient, 'note' | 'task' | 'documentAttachment'>,
  hosts: Host[],
): Promise<GrantItem[]> {
  const ids = (type: Host['entityType']) =>
    hosts.filter(({ entityType }) => entityType === type).map(({ entityId }) => entityId);
  const [bookings, events, ideas] = [ids('booking'), ids('event'), ids('maybeItem')];
  const onHost = [{ bookingId: { in: bookings } }, { eventId: { in: events } }];
  const onHostOrIdea = [...onHost, { maybeItemId: { in: ideas } }];

  const [notes, tasks, links] = await Promise.all([
    db.note.findMany({ where: { OR: onHostOrIdea }, select: { id: true, updatedAt: true } }),
    db.task.findMany({ where: { OR: onHostOrIdea }, select: { id: true, updatedAt: true } }),
    db.documentAttachment.findMany({
      where: { OR: onHost },
      select: { id: true, createdAt: true },
    }),
  ]);
  // A subtask carries no host of its own (ADR-0196 §8), so it is found by its parent.
  const parents = [...ids('task'), ...tasks.map(({ id }) => id)];
  const subtasks = await db.task.findMany({
    where: { parentTaskId: { in: parents } },
    select: { id: true, updatedAt: true },
  });

  const items: GrantItem[] = [
    ...notes.map(({ id, updatedAt }) => part('note', id, updatedAt)),
    ...[...tasks, ...subtasks].map(({ id, updatedAt }) => part('task', id, updatedAt)),
    ...links.map(({ id, createdAt }) => part('documentAttachment', id, createdAt)),
  ];
  const own = new Set(hosts.map(({ entityType, entityId }) => `${entityType}:${entityId}`));
  return items.filter(({ entityType, entityId }) => !own.has(`${entityType}:${entityId}`));
}

const part = (entityType: GrantItem['entityType'], entityId: string, version: Date): GrantItem => ({
  entityType,
  entityId,
  version: version.toISOString(),
});
