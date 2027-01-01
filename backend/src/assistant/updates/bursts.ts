import {
  bookingSchema,
  CHANGE_ACTION,
  documentSummarySchema,
  ENTITY_TYPE,
  EVENT_KIND,
  isHousekeepingChange,
  maybeItemSchema,
  membershipSchema,
  noteSchema,
  placeSchema,
  taskSchema,
  TASK_STATUS,
  tripEventSchema,
  tripSchema,
  UPDATE_ITEMS_LISTED,
  type BookingType,
  type ChangeAction,
  type EntityType,
  type UpdateCount,
  type UpdateFact,
  type UpdateField,
  type UpdateItem,
  type UpdateMoment,
  type UpdateValue,
} from '@waypoint/shared';
import type { Row } from '../../sync/trip-rows';

const HOUR_MS = 60 * 60 * 1000;
/** A burst ends after this long without a change by the same person in the same trip. */
export const BURST_GAP_MS = HOUR_MS;
/** A booking or fixed event that is off or moved this close to now is never inside a count. */
export const URGENT_MS = 48 * HOUR_MS;
const DAY_MS = 24 * HOUR_MS;

/** One row of the change log, in `seq` order. */
export interface LoggedChange {
  id: string;
  actorUserId: string;
  entityType: EntityType;
  entityId: string;
  action: ChangeAction;
  before: Row | null;
  after: Row | null;
  createdAt: Date;
  requestId: string | null;
}

export interface BurstLine {
  id: string;
  actorUserId: string;
  requestId: string | null;
  at: Date;
  counts: UpdateCount[];
  items: UpdateItem[];
  day: string | null;
}

/** What the wording needs from the trip as it is now. */
export interface TripFacts {
  nowMs: number;
  /** When each end of this logged event row is, on the wall clock there. */
  moments: (event: Row) => { start: UpdateMoment; end: UpdateMoment };
  /** When this logged task is due, on the wall clock it is due by. */
  due: (task: Row) => UpdateMoment;
  exists: (entityType: EntityType, entityId: string) => boolean;
  /** What the trip calls this item, or null when it has no name to give. */
  nameOf: (entityType: EntityType, entityId: string) => string | null;
  memberName: (userId: string) => string;
}

/** First value to last, of one item in one burst. */
interface Net {
  entityType: EntityType;
  entityId: string;
  actorUserId: string;
  before: Row | null;
  after: Row | null;
  lastAt: number;
}

/**
 * The fields that count as an edit, per type. A type without an entry is never told on its own.
 *
 * Read from the schemas because an update may log its raw input, whose extra keys (a booking's
 * nested event) are not fields of the row.
 */
const FIELDS: Partial<Record<EntityType, string[]>> = {
  [ENTITY_TYPE.EVENT]: Object.keys(tripEventSchema.shape),
  [ENTITY_TYPE.BOOKING]: Object.keys(bookingSchema.shape),
  [ENTITY_TYPE.DOCUMENT]: Object.keys(documentSummarySchema.shape),
  [ENTITY_TYPE.MAYBE_ITEM]: Object.keys(maybeItemSchema.shape),
  [ENTITY_TYPE.TASK]: Object.keys(taskSchema.shape),
  [ENTITY_TYPE.TRIP]: Object.keys(tripSchema.shape),
  [ENTITY_TYPE.PLACE]: Object.keys(placeSchema.shape),
  [ENTITY_TYPE.NOTE]: Object.keys(noteSchema.shape),
  [ENTITY_TYPE.MEMBERSHIP]: Object.keys(membershipSchema.shape),
};
/** Bookkeeping, and `consumed`: an idea put on a day is told by the event it became. */
const NOT_AN_EDIT = new Set([
  'createdAt',
  'updatedAt',
  'updatedBy',
  'sortOrder',
  'consumed',
  'settledAt',
  'settledBy',
  'memberCount',
  'calendarSyncEnabled',
]);

/** One trip's changes as the page's lines, newest first. */
export function toLines(changes: LoggedChange[], facts: TripFacts): BurstLine[] {
  return groups(changes)
    .flatMap((group) => linesOf(group, facts))
    .sort((a, b) => b.at.getTime() - a.at.getTime());
}

function groups(changes: LoggedChange[]): LoggedChange[][] {
  const all: LoggedChange[][] = [];
  const open = new Map<string, LoggedChange[]>();
  for (const change of changes) {
    if (isHousekeepingChange({ after: change.after })) continue;
    const key = change.requestId ?? `by-hand:${change.actorUserId}`;
    const group = open.get(key);
    const last = group?.at(-1);
    const continues =
      last &&
      (change.requestId || change.createdAt.getTime() - last.createdAt.getTime() < BURST_GAP_MS);
    if (group && continues) group.push(change);
    else {
      const started = [change];
      open.set(key, started);
      all.push(started);
    }
  }
  return all;
}

function linesOf(group: LoggedChange[], facts: TripFacts): BurstLine[] {
  const { actorUserId, requestId, id } = group[0];
  const told = netChanges(group)
    .map((net) => ({ net, item: toItem(net, facts) }))
    .filter((entry): entry is { net: Net; item: UpdateItem } => entry.item !== null);
  // A place comes along with the thing standing on it, so it is told only by itself.
  const places = told.every(({ item }) => item.entityType === ENTITY_TYPE.PLACE);
  const shown = told.filter(({ item }) => places || item.entityType !== ENTITY_TYPE.PLACE);

  const line = (lineId: string, entries: typeof shown, at: number): BurstLine => {
    const items = entries.map(({ item }) => item);
    const days = new Set(items.map((item) => item.start?.date ?? null));
    return {
      id: lineId,
      actorUserId,
      requestId,
      at: new Date(at),
      counts: countByKind(items),
      items: items.length > UPDATE_ITEMS_LISTED ? [] : items,
      day: days.size === 1 ? [...days][0] : null,
    };
  };
  const groupAt = group.at(-1)!.createdAt.getTime();
  // An assistant's request is undone as a whole, so it stays one line, even with nothing to name.
  if (requestId) return [line(requestId, shown, groupAt)];

  const alone = shown.filter(({ net, item }) => standsAlone(net, item, facts.nowMs));
  const rest = shown.filter((entry) => !alone.includes(entry));
  const lines = alone.map((entry) =>
    line(`${id}:${entry.item.entityId}`, [entry], entry.net.lastAt),
  );
  if (rest.length > 0) {
    lines.push(line(id, rest, Math.max(...rest.map(({ net }) => net.lastAt))));
  }
  return lines;
}

function netChanges(group: LoggedChange[]): Net[] {
  const nets = new Map<string, Net>();
  for (const change of group) {
    const key = `${change.entityType}:${change.entityId}`;
    const net = nets.get(key) ?? {
      entityType: change.entityType,
      entityId: change.entityId,
      actorUserId: change.actorUserId,
      before: change.action === CHANGE_ACTION.CREATE ? null : (change.before ?? {}),
      after: change.before,
      lastAt: 0,
    };
    // Often only the fields that were sent, so it goes on top of what was there.
    net.after =
      change.action === CHANGE_ACTION.DELETE ? null : { ...net.after, ...(change.after ?? {}) };
    net.lastAt = change.createdAt.getTime();
    nets.set(key, net);
  }
  return foldLinkedEvents([...nets.values()]);
}

/** A booking and its event are one thing to a reader: the booking keeps the line and takes the
 *  event's times. */
function foldLinkedEvents(nets: Net[]): Net[] {
  const bookings = new Map(
    nets.filter((net) => net.entityType === ENTITY_TYPE.BOOKING).map((net) => [net.entityId, net]),
  );
  const kept: Net[] = [];
  for (const net of nets) {
    const bookingId = (net.after?.bookingId ?? net.before?.bookingId) as string | undefined;
    const booking =
      net.entityType === ENTITY_TYPE.EVENT && bookingId ? bookings.get(bookingId) : undefined;
    if (!booking) {
      kept.push(net);
      continue;
    }
    if (booking.before) booking.before = { ...booking.before, event: net.before };
    if (booking.after) booking.after = { ...booking.after, event: net.after };
    booking.lastAt = Math.max(booking.lastAt, net.lastAt);
  }
  return kept;
}

/** The event row behind a net's times: its own, or the one folded into a booking. */
const eventOf = (net: Net, side: 'before' | 'after'): Row | null => {
  const row = net[side];
  return net.entityType === ENTITY_TYPE.EVENT ? row : ((row?.event as Row | null) ?? null);
};

function toItem(net: Net, facts: TripFacts): UpdateItem | null {
  const action = actionOf(net);
  if (!action) return null;
  const row = { ...net.before, ...net.after };
  const isBooking = net.entityType === ENTITY_TYPE.BOOKING;
  const [was, is] = [eventOf(net, 'before'), eventOf(net, 'after')].map((event) =>
    event?.date ? facts.moments(event) : null,
  );
  const edge = action === 'moved' ? movedEdge(net) : null;
  const ideaDay = row.targetDate as string | null | undefined;
  return {
    entityType: net.entityType,
    entityId: net.entityId,
    action,
    title: titleOf(net.entityType, row, facts),
    bookingType: isBooking ? ((row.type as BookingType | undefined) ?? null) : null,
    start: (is ?? was)?.start ?? (ideaDay ? { date: ideaDay, time: null } : null),
    moved: edge && was && is ? { edge, from: was[edge], to: is[edge] } : null,
    facts: factsOf(net, action, facts),
    exists: action !== 'removed' && facts.exists(net.entityType, net.entityId),
  };
}

/** Raw fields whose change `valuesOf` already tells, or the action does. */
const TOLD = new Set([
  ...['title', 'name', 'nickname', 'status', 'endStatus', 'id', 'tripId', 'createdBy', 'source'],
  ...['date', 'endDate', 'startsAt', 'endsAt', 'displayTimezone', 'targetDate'],
  ...['startDisplayTimezone', 'endDisplayTimezone', 'dueAt', 'dueHasTime', 'assigneeUserId'],
  ...['placeId', 'fromPlaceId', 'toPlaceId', 'provider', 'flightNumber', 'gate'],
  ...['eventId', 'bookingId', 'maybeItemId', 'documentId', 'destination', 'startDate'],
]);
const HOSTS = [
  ['eventId', ENTITY_TYPE.EVENT],
  ['bookingId', ENTITY_TYPE.BOOKING],
  ['maybeItemId', ENTITY_TYPE.MAYBE_ITEM],
  ['documentId', ENTITY_TYPE.DOCUMENT],
  ['placeId', ENTITY_TYPE.PLACE],
] as const;

/** The only values that leave the log. Codes, note bodies and free details are not among them. */
function valuesOf(entityType: EntityType, row: Row, facts: TripFacts) {
  const values: Partial<Record<UpdateField, UpdateValue>> = {};
  const put = (field: UpdateField, value: unknown) => {
    if (value) values[field] = value as UpdateValue;
  };
  const place = (id: unknown) => id && facts.nameOf(ENTITY_TYPE.PLACE, id as string);
  const isHosted = entityType === ENTITY_TYPE.TASK || entityType === ENTITY_TYPE.NOTE;

  put('name', titleOf(entityType, row, facts));
  const event = entityType === ENTITY_TYPE.EVENT ? row : (row.event as Row | null | undefined);
  if (event?.date) {
    const { start, end } = facts.moments(event);
    put('start', start);
    if (event.endsAt || event.endDate) put('end', end);
  }
  if (entityType === ENTITY_TYPE.TASK) {
    if (row.dueAt) put('due', facts.due(row));
    put('assignee', row.assigneeUserId && facts.memberName(row.assigneeUserId as string));
  }
  if (isHosted) {
    const host = HOSTS.find(([key]) => row[key]);
    put('about', host && facts.nameOf(host[1], row[host[0]] as string));
  } else {
    put('place', place(row.placeId));
  }
  if (entityType === ENTITY_TYPE.BOOKING) {
    put('from', place(row.fromPlaceId));
    put('to', place(row.toPlaceId));
    put('provider', row.provider);
    put('flightNumber', row.flightNumber);
    put('gate', row.gate);
  }
  if (entityType === ENTITY_TYPE.MAYBE_ITEM && row.targetDate) {
    put('day', { date: row.targetDate as string, time: null });
  }
  if (entityType === ENTITY_TYPE.TRIP) {
    put('destination', row.destination);
    put('firstDay', row.startDate && { date: row.startDate as string, time: null });
    put('lastDay', row.endDate && { date: row.endDate as string, time: null });
  }
  return values;
}

function factsOf(net: Net, action: UpdateItem['action'], facts: TripFacts): UpdateFact[] {
  const { entityType, before, after } = net;
  if (entityType === ENTITY_TYPE.MEMBERSHIP) return [];
  const read = (row: Row | null) => (row ? valuesOf(entityType, row, facts) : {});
  const [was, is] = [read(before), read(after)];
  const isEdit = action === 'changed' || action === 'moved';
  if (!isEdit) {
    const { name: _, ...rest } = after ? is : was;
    return Object.entries(rest).map(([field, value]) => ({
      field: field as UpdateField,
      before: null,
      after: value,
    }));
  }
  const fields = [...new Set([...Object.keys(was), ...Object.keys(is)])] as UpdateField[];
  const told = fields
    .filter((field) => !sameValue(was[field], is[field]))
    .map((field) => ({ field, before: was[field] ?? null, after: is[field] ?? null }));
  return [...told, ...untoldFields(net).map((field) => ({ field, before: null, after: null }))];
}

function untoldFields(net: Net): UpdateField[] {
  const edited = (type: EntityType, before: Row | null, after: Row | null) =>
    before && after
      ? FIELDS[type]!.filter(
          (field) =>
            !NOT_AN_EDIT.has(field) && !TOLD.has(field) && !sameValue(before[field], after[field]),
        )
      : [];
  const raw = edited(net.entityType, net.before, net.after);
  if (net.entityType === ENTITY_TYPE.BOOKING) {
    raw.push(...edited(ENTITY_TYPE.EVENT, eventOf(net, 'before'), eventOf(net, 'after')));
  }
  const named = raw.map((field): UpdateField => {
    if (field === 'confirmationCode') return field;
    return ['body', 'url', 'aiSummary'].includes(field) ? 'text' : 'other';
  });
  return [...new Set(named)];
}

function titleOf(entityType: EntityType, row: Row, facts: TripFacts): string {
  if (entityType === ENTITY_TYPE.MEMBERSHIP) return facts.memberName(row.userId as string);
  return rowName(row);
}

/** A note may have only a body, which is too long to be a name. */
export const rowName = (row: Row): string =>
  (row.title ?? row.nickname ?? row.name ?? '') as string;

function actionOf(net: Net): UpdateItem['action'] | null {
  const { entityType, before, after } = net;
  if (!FIELDS[entityType] || (!before && !after)) return null;
  if (entityType === ENTITY_TYPE.MEMBERSHIP) {
    if (before && after) return null; // roles are read in the people sheet
    if (!before) return 'joined';
    return before.userId === net.actorUserId ? 'left' : 'removed';
  }
  if (!before) return 'added';
  if (!after) return isCommitment(net) ? 'cancelled' : 'removed';

  const status = change(eventOf(net, 'before'), eventOf(net, 'after'), 'status');
  if (status === 'skipped') return isCommitment(net) ? 'cancelled' : 'skipped';
  if (status === 'done') return 'done';
  if (entityType === ENTITY_TYPE.TASK && change(before, after, 'status') === TASK_STATUS.DONE) {
    return 'done';
  }
  if (movedEdge(net)) return 'moved';
  // What was written inside a note is read in the note.
  if (entityType === ENTITY_TYPE.NOTE) return null;
  const eventEdited = entityType === ENTITY_TYPE.BOOKING && isEdited(ENTITY_TYPE.EVENT, net);
  return isEdited(entityType, net) || eventEdited ? 'changed' : null;
}

function isEdited(entityType: EntityType, net: Net): boolean {
  const folded = entityType !== net.entityType;
  const [before, after] = folded
    ? [eventOf(net, 'before'), eventOf(net, 'after')]
    : [net.before, net.after];
  if (!before || !after) return folded && before !== after;
  return FIELDS[entityType]!.some(
    (field) => !NOT_AN_EDIT.has(field) && !sameValue(before[field], after[field]),
  );
}

function movedEdge(net: Net): 'start' | 'end' | null {
  const [before, after] = [eventOf(net, 'before'), eventOf(net, 'after')];
  if (!before?.date || !after?.date) return null;
  const differs = (field: string) => !sameValue(before[field], after[field]);
  // A time taken off is not a move to anywhere.
  if (differs('startsAt') ? after.startsAt : differs('date')) return 'start';
  if (differs('endsAt') ? after.endsAt : differs('endDate') && after.endDate) return 'end';
  return null;
}

const change = (before: Row | null, after: Row | null, field: string): unknown =>
  before && after && !sameValue(before[field], after[field]) ? after[field] : undefined;

const ISO_INSTANT = /^\d{4}-\d\d-\d\dT/;
/** Absent, null and undefined are one value, and so are two spellings of one instant. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && ISO_INSTANT.test(a) && ISO_INSTANT.test(b))
    return Date.parse(a) === Date.parse(b);
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function isCommitment(net: Net): boolean {
  const event = eventOf(net, 'after') ?? eventOf(net, 'before');
  return (
    net.entityType === ENTITY_TYPE.BOOKING || event?.kind === EVENT_KIND.HARD || !!event?.bookingId
  );
}

function standsAlone(net: Net, item: UpdateItem, nowMs: number): boolean {
  if (net.entityType === ENTITY_TYPE.MEMBERSHIP) return true;
  if (!isCommitment(net) || (item.action !== 'cancelled' && item.action !== 'moved')) return false;
  // Measured from the change on one side, so a line does not fold into a count once the flight
  // it is about has left. A day's slack, because a date without a time reads as its midnight.
  return [eventOf(net, 'before'), eventOf(net, 'after')].some((event) => {
    const at = event && Date.parse((event.startsAt ?? event.date) as string);
    return !!at && at >= net.lastAt - DAY_MS && at <= nowMs + URGENT_MS;
  });
}

function countByKind(items: UpdateItem[]): UpdateCount[] {
  const counts = new Map<string, UpdateCount>();
  for (const { entityType, bookingType, action } of items) {
    const key = `${entityType}:${bookingType}:${action}`;
    const count = counts.get(key);
    if (count) count.count += 1;
    else counts.set(key, { entityType, bookingType, action, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}
