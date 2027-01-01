import {
  CHANGE_ACTION,
  dueZone,
  ENTITY_TYPE,
  EVENT_KIND,
  eventDisplayZones,
  todayInTz,
  type ApprovalField,
  type ApprovalItem,
  type Booking,
  type ChangeAction,
  type MaybeItem,
  type Note,
  type Task,
  type TripEvent,
  type ZoneEvidence,
} from '@waypoint/shared';
import { bookingWifi } from '../read/clean-text';
import { dayAndClock } from './approval-copy';
import type { DeletableType } from './approval-plan';

/** One thing the person knows by name. A booking and the event it owns are one. */
export type Subject =
  | { type: 'booking'; booking: Booking; event?: TripEvent }
  | { type: 'event'; event: TripEvent }
  | { type: 'maybeItem'; idea: MaybeItem }
  | { type: 'note'; note: Note }
  | { type: 'task'; task: Task };

interface Fact {
  value: string;
  format: ApprovalField['format'];
  /** For an instant: where its clock is read. */
  zone?: string;
}
/** Field name to value. A missing field is an empty one. */
type Facts = Map<string, Fact>;

export function zonesOf(subject: Subject, evidence: ZoneEvidence): { start: string; end: string } {
  if (subject.type === 'task' && subject.task.dueAt) {
    const { crossings, primaryZone } = evidence;
    const zone = dueZone(subject.task, { nowMs: 0, crossings, primaryZone }); // reads no clock
    return { start: zone, end: zone };
  }
  const event = 'event' in subject ? subject.event : undefined;
  if (!event) return { start: evidence.primaryZone, end: evidence.primaryZone };
  const bookings =
    subject.type === 'booking'
      ? [...evidence.bookings.filter(({ id }) => id !== subject.booking.id), subject.booking]
      : evidence.bookings;
  return eventDisplayZones(event, { ...evidence, bookings });
}

/**
 * What a subject says, by the names of its own fields. It must cover every field a step can
 * write: one that is missing here changes without the person having seen it.
 */
function factsOf(subject: Subject | undefined, evidence: ZoneEvidence): Facts {
  const facts: Facts = new Map();
  if (!subject) return facts;
  const add = (field: string, value: string | null | undefined, rest: Partial<Fact> = {}) => {
    if (value) facts.set(field, { value, format: 'text', ...rest });
  };
  const place = (field: string, id: string | null | undefined) =>
    add(field, id && placeText(id, evidence));

  if (subject.type === 'note') {
    add('title', subject.note.title);
    add('body', subject.note.body);
    add('url', subject.note.url);
    return facts;
  }
  const zones = zonesOf(subject, evidence);
  if (subject.type === 'task') {
    const { task } = subject;
    add('title', task.title);
    add('body', task.body);
    if (task.dueHasTime) add('dueAt', task.dueAt, { format: 'instant', zone: zones.start });
    else add('dueAt', task.dueAt && dayIn(task.dueAt, zones.start), { format: 'date' });
    if (task.important) add('important', 'yes');
    add('status', task.status);
    return facts;
  }
  if (subject.type === 'maybeItem') {
    add('title', subject.idea.title);
    place('placeId', subject.idea.placeId);
    add('date', subject.idea.targetDate, { format: 'date' });
    add('category', subject.idea.category);
    return facts;
  }

  if (subject.type === 'booking') {
    const { booking } = subject;
    add('title', booking.title);
    add('type', booking.type);
    place('fromPlaceId', booking.fromPlaceId);
    place('toPlaceId', booking.toPlaceId);
    place('placeId', booking.placeId);
  } else {
    add('title', subject.event.title);
    place('placeId', subject.event.placeId);
    add('category', subject.event.category);
    add('status', subject.event.status);
  }
  const { event } = subject;
  if (event) {
    // The day is part of the time where there is one.
    if (!event.startsAt) add('date', event.date, { format: 'date' });
    add('startsAt', event.startsAt, { format: 'instant', zone: zones.start });
    add('startWindowEnd', event.startWindowEnd, { format: 'instant', zone: zones.start });
    add('endWindowStart', event.endWindowStart, { format: 'instant', zone: zones.end });
    add('endsAt', event.endsAt, { format: 'instant', zone: zones.end });
    if (!event.endsAt) add('endDate', event.endDate, { format: 'date' });
    add('kind', event.kind);
  }
  if (subject.type === 'booking') {
    const { booking } = subject;
    add('provider', booking.provider);
    add('flightNumber', booking.flightNumber);
    add('gate', booking.gate);
    add('confirmationCode', booking.confirmationCode);
    add('room', booking.details?.room as string | undefined);
    const wifi = bookingWifi(booking.details);
    add('wifi', wifi && [wifi.network, wifi.password].filter(Boolean).join(' · '));
  }
  return facts;
}

function placeText(id: string, { places }: ZoneEvidence): string | undefined {
  const place = places.find((p) => p.id === id);
  if (!place) return undefined;
  const name = place.nickname || place.name;
  // The address is what gives a wrong branch or the wrong city away.
  return place.address && !name.includes(place.address) ? `${name}, ${place.address}` : name;
}

const dayIn = (iso: string, timeZone: string): string => todayInTz(timeZone, new Date(iso));

/** Where a value is read in words instead of by the page: it is in a zone other than the
 *  item's, and the page has only one zone for each end. */
const inWords = (fact: Fact | undefined): string | null =>
  !fact ? null : fact.zone ? dayAndClock(fact.value, fact.zone) : fact.value;

/**
 * The item a change shows: `before` is `undefined` for something new, `after` for something
 * deleted. An update lists only what differs, and `null` means it differs in nothing.
 *
 * @param always fields to list even when they stay the same.
 */
export function describeChange(
  before: Subject | undefined,
  after: Subject | undefined,
  evidence: { before: ZoneEvidence; after: ZoneEvidence },
  always: readonly string[] = [],
): ApprovalItem | null {
  const subject = (after ?? before)!;
  const was = factsOf(before, evidence.before);
  const will = factsOf(after, evidence.after);
  const action: ChangeAction = !before
    ? CHANGE_ACTION.CREATE
    : after
      ? CHANGE_ACTION.UPDATE
      : CHANGE_ACTION.DELETE;
  const zones = zonesOf(subject, after ? evidence.after : evidence.before);

  const fields: ApprovalField[] = [];
  for (const field of new Set([...was.keys(), ...will.keys()])) {
    const [from, to] = [was.get(field), will.get(field)];
    // Said by the heading already, or news only when it changes.
    if (action !== CHANGE_ACTION.UPDATE && ['title', 'kind', 'status'].includes(field)) continue;
    const same = from?.value === to?.value && from?.format === to?.format;
    if (same && !always.includes(field)) continue;
    const moved = Boolean(from?.zone && to?.zone && from.zone !== to.zone);
    const format = moved ? 'text' : (to ?? from)!.format;
    const [a, b] = moved ? [inWords(from), inWords(to)] : [from?.value ?? null, to?.value ?? null];
    // The same hour on the wall, now somewhere else: the place is what changed.
    if (a !== b || same) fields.push({ field, format, before: a, after: b });
  }
  if (action === CHANGE_ACTION.UPDATE && fields.length === 0) return null;

  const shown = before ?? after!;
  const event = 'event' in subject ? subject.event : undefined;
  return {
    entityType: subject.type,
    entityId: idOf(subject),
    action,
    title: titleOf(shown),
    ...(subject.type === 'booking' && { bookingType: subject.booking.type }),
    hard: event?.kind === EVENT_KIND.HARD,
    startZone: zones.start,
    endZone: zones.end,
    fields,
  };
}

/** `fields` of a request that can no longer be answered, with what each one is today. */
export function withCurrent(
  item: ApprovalItem,
  current: Subject | undefined,
  evidence: ZoneEvidence,
): ApprovalField[] {
  const facts = factsOf(current, evidence);
  return item.fields.map((field) => {
    const fact = facts.get(field.field);
    return { ...field, now: field.format === 'text' ? inWords(fact) : (fact?.value ?? null) };
  });
}

function idOf(subject: Subject): string {
  switch (subject.type) {
    case ENTITY_TYPE.BOOKING:
      return subject.booking.id;
    case ENTITY_TYPE.EVENT:
      return subject.event.id;
    case ENTITY_TYPE.MAYBE_ITEM:
      return subject.idea.id;
    case ENTITY_TYPE.NOTE:
      return subject.note.id;
    case ENTITY_TYPE.TASK:
      return subject.task.id;
  }
}

const UNTITLED: Record<DeletableType, string> = {
  booking: 'הזמנה',
  event: 'תוכנית',
  maybeItem: 'רעיון',
  note: 'הערה',
  task: 'משימה',
};

function titleOf(subject: Subject): string {
  const title =
    subject.type === 'booking'
      ? subject.booking.title
      : subject.type === 'event'
        ? subject.event.title
        : subject.type === 'maybeItem'
          ? subject.idea.title
          : subject.type === 'task'
            ? subject.task.title
            : subject.note.title;
  return title?.trim() || UNTITLED[subject.type];
}
