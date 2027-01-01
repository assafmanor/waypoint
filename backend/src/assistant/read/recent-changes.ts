import type { Prisma } from '@prisma/client';
import { CHANGE_ACTION, ENTITY_TYPE, type EntityType } from '@waypoint/shared';
import type { PrismaService } from '../../prisma/prisma.service';
import type { AssistantCaller } from '../assistant-tool';
import type { AssistantTrip } from '../trip-choice';
import { cleaner, secretValues, type SecretFields } from './clean-text';

type Row = Record<string, unknown>;

/** What a person would call each kind. A kind missing here is never reported, which is what
 *  keeps documents and what they are attached to out of the answer. */
const KIND: Partial<Record<EntityType, string>> = {
  [ENTITY_TYPE.EVENT]: 'event',
  [ENTITY_TYPE.BOOKING]: 'booking',
  [ENTITY_TYPE.MAYBE_ITEM]: 'idea',
  [ENTITY_TYPE.PLACE]: 'place',
  [ENTITY_TYPE.NOTE]: 'note',
  [ENTITY_TYPE.TASK]: 'task',
  [ENTITY_TYPE.TRIP]: 'trip',
};

/** The fields worth saying changed. Names only, never the values. */
const FIELD: Record<string, string> = {
  title: 'title',
  name: 'name',
  nickname: 'name',
  body: 'text',
  date: 'date',
  endDate: 'date',
  startDate: 'date',
  targetDate: 'date',
  startsAt: 'time',
  endsAt: 'time',
  dueAt: 'due date',
  placeId: 'place',
  fromPlaceId: 'place',
  toPlaceId: 'place',
  status: 'status',
  assigneeUserId: 'assignee',
  flightNumber: 'flight number',
  gate: 'gate',
  provider: 'provider',
  consumed: 'status',
  aiSummary: 'description',
};

const MAX_ROWS = 1000;
const MAX_ITEMS = 50;

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** The same instant can be written two ways: the app sends its own offset, the log stores UTC. */
const comparable = (field: string, value: unknown) => {
  if (field.endsWith('At') && typeof value === 'string') return Date.parse(value);
  return typeof value === 'object' ? JSON.stringify(value) : (value ?? null);
};

/** `after` is sometimes only the fields that were sent, so a key missing from it is not a
 *  change. */
function changedFields(row: { action: string; before: Row | null; after: Row | null }): string[] {
  const { action, before, after } = row;
  if (action === CHANGE_ACTION.STATUS) return ['status']; // logged without a `before`
  if (!before || !after) return [];
  const changed = Object.keys(after).filter(
    (key) => FIELD[key] && comparable(key, after[key]) !== comparable(key, before[key]),
  );
  return [...new Set(changed.map((key) => FIELD[key]))];
}

export interface RecentChange {
  action: 'added' | 'changed' | 'deleted';
  kind: string;
  id: string;
  title?: string;
  fields?: string[];
  by?: string;
  byThisPerson: boolean;
  throughAssistant?: string;
  at: string;
}

/**
 * Who changed what in a trip, newest first (ADR-0245). `Change.before` and `after` hold whole
 * rows, confirmation codes included: this reads a title and the NAMES of changed fields out of
 * them and passes nothing else on.
 *
 * Several edits of one item by one person are one line, and a booking and its event are one
 * item, as they are to the group.
 */
export async function recentChanges(
  prisma: PrismaService,
  caller: AssistantCaller,
  trip: AssistantTrip,
  since: Date,
): Promise<{ changes: RecentChange[]; more: boolean }> {
  const where = { tripId: trip.id };
  const [rows, bookings, events, places, ideas, notes, tasks] = await Promise.all([
    prisma.change.findMany({
      where: { ...where, createdAt: { gte: since }, entityType: { in: Object.keys(KIND) } },
      orderBy: { seq: 'desc' },
      take: MAX_ROWS + 1,
      select: {
        entityType: true,
        entityId: true,
        action: true,
        before: true,
        after: true,
        createdAt: true,
        actorUserId: true,
        user: { select: { displayName: true } },
        assistantRequest: { select: { connection: { select: { name: true } } } },
      },
    }),
    prisma.booking.findMany({
      where,
      select: { id: true, title: true, confirmationCode: true, details: true },
    }),
    prisma.event.findMany({ where, select: { id: true, title: true, bookingId: true } }),
    prisma.place.findMany({ where, select: { id: true, name: true, nickname: true } }),
    prisma.maybeItem.findMany({ where, select: { id: true, title: true } }),
    prisma.note.findMany({ where, select: { id: true, title: true, documentId: true } }),
    prisma.task.findMany({
      where,
      select: { id: true, title: true, documentId: true, parentTaskId: true },
    }),
  ]);

  const asRow = (json: Prisma.JsonValue) =>
    json && typeof json === 'object' && !Array.isArray(json) ? (json as Row) : null;
  const log = rows
    .slice(0, MAX_ROWS)
    .map((row) => ({ ...row, before: asRow(row.before), after: asRow(row.after) }));

  // The log also holds codes no booking has any more, and an old title may repeat one.
  const clean = cleaner(
    secretValues([
      ...bookings,
      ...log.flatMap((row) => [row.before, row.after] as (SecretFields | null)[]),
    ]),
  );

  const current = new Map<string, Row>(
    [...bookings, ...events, ...places, ...ideas, ...notes, ...tasks].map((row) => [row.id, row]),
  );
  current.set(trip.id, { title: trip.name });

  // Every state of an item the log or the trip still holds, newest first. A row deleted since
  // is known only from here, and so is the document or booking it belonged to.
  const states = new Map<string, Row[]>();
  for (const row of log) {
    const held = states.get(row.entityId) ?? [];
    held.push(...[row.after, row.before].filter((state): state is Row => state !== null));
    states.set(row.entityId, held);
  }
  const known = (id: string, field: string): string | undefined => {
    const all = [current.get(id), ...(states.get(id) ?? [])];
    return text(all.find((state) => text(state?.[field]))?.[field]);
  };

  /** A step of a task belongs to what the task is on. When the task went without a trace, as a
   *  deleted document takes its tasks, nobody can say what that was, so the step stays out. */
  const onDocument = (id: string): boolean => {
    if (known(id, 'documentId')) return true;
    const parent = known(id, 'parentTaskId');
    if (!parent) return false;
    const traced = current.has(parent) || states.has(parent);
    return !traced || Boolean(known(parent, 'documentId'));
  };

  const lines = new Map<string, RecentChange>();
  for (const row of log) {
    if (onDocument(row.entityId)) continue;
    const bookingId =
      row.entityType === ENTITY_TYPE.EVENT ? known(row.entityId, 'bookingId') : undefined;
    const id = bookingId ?? row.entityId;
    const kind = bookingId ? 'booking' : KIND[row.entityType as EntityType]!;
    const assistant = row.assistantRequest?.connection.name;
    const key = [id, row.actorUserId, assistant].join(' ');

    // Deleting a booking or its event alone leaves the other one standing.
    const gone = row.action === CHANGE_ACTION.DELETE && !current.has(id);
    const action =
      row.action === CHANGE_ACTION.CREATE && !bookingId ? 'added' : gone ? 'deleted' : 'changed';
    const line = lines.get(key);
    if (!line) {
      const title =
        known(id, 'nickname') ??
        known(id, 'title') ??
        known(id, 'name') ??
        known(row.entityId, 'title');
      lines.set(key, {
        action,
        kind,
        id,
        title: clean(title),
        fields: action === 'changed' ? changedFields(row) : undefined,
        by: clean(row.user.displayName),
        byThisPerson: row.actorUserId === caller.userId,
        throughAssistant:
          assistant === undefined ? undefined : (clean(assistant) ?? 'an assistant'),
        at: row.createdAt.toISOString(),
      });
      continue;
    }
    // Walking back in time: an earlier edit adds its fields, and the creation outranks edits.
    if (line.action !== 'changed') continue;
    if (action === 'added') {
      line.action = 'added';
      line.fields = undefined;
    } else {
      line.fields = [...new Set([...(line.fields ?? []), ...changedFields(row)])];
    }
  }

  const changes = [...lines.values()];
  return {
    changes: changes.slice(0, MAX_ITEMS),
    more: changes.length > MAX_ITEMS || rows.length > MAX_ROWS,
  };
}
