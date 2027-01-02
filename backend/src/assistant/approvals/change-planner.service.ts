import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BOOKING_TYPE,
  BOOKING_TYPE_ICON,
  BOOKING_TYPE_TO_CATEGORY,
  bookingEventFields,
  carriesRoute,
  createBookingSchema,
  ENTITY_TYPE,
  EVENT_KIND,
  hasSpanSchedule,
  routeTitle,
  titlesFromRoute,
  updateEventSchema,
  type ApprovalItem,
  type Booking,
  type BookingEventSeed,
  type Place,
  type TripEvent,
  type UpdateBookingInput,
  type UpdateEventInput,
  type ZoneEvidence,
} from '@waypoint/shared';
import { z } from 'zod';
import { zoneAt } from '../../common/geo-zone';
import { notOnDocument, taskNotOnDocument } from '../read/trip-view';
import { PrismaService } from '../../prisma/prisma.service';
import { toMaybeItemDto, toNoteDto, toTaskDto } from '../../trips/trips.mapper';
import type { GrantItem } from '../assistant-context';
import { changedEventTimes } from '../write/event-times';
import { dateInput, idInput, timeInput, titleInput } from '../write/inputs';
import {
  PlaceFinderService,
  placeInputSchema,
  type PlaceInput,
} from '../write/place-finder.service';
import { assertInTrip } from '../write/plan-tools.service';
import { ToolProblem } from '../write/tool-problem';
import type { WriteTrip } from '../write/write-trip.service';
import { describeChange, type Subject } from './approval-facts';
import type { DeletableType, PlannedChange, PlannedItem } from './approval-plan';
import { attachedTo } from './attached';
import { bookingSeed, mentionsTime } from './booking-times';

const MAX_ROOM_LENGTH = 60;
const { type, provider, flightNumber, gate, confirmationCode } = createBookingSchema.shape;

const placeFields = {
  place: placeInputSchema.optional().describe('Where it is. Not for journeys and car hire.'),
  from: placeInputSchema
    .optional()
    .describe('Where a journey starts, or where a hired car is picked up.'),
  to: placeInputSchema
    .optional()
    .describe('Where a journey ends, or where a hired car is returned.'),
};
const timeFields = {
  startDate: dateInput
    .optional()
    .describe('Departure, check-in, pick-up, or the day of the reservation.'),
  startTime: timeInput.optional(),
  endDate: dateInput.optional().describe('Arrival, check-out or return day.'),
  endTime: timeInput
    .optional()
    .describe('On the clock at the place where it ends, so for a flight the local arrival time.'),
};
const factFields = {
  provider: provider.describe('The airline, hire company or site it was booked with.'),
  confirmationCode: confirmationCode.describe('Only one the person gave you.'),
};
const room = z.string().trim().min(1).max(MAX_ROOM_LENGTH);

export const newBookingInput = z.object({
  type,
  title: titleInput
    .optional()
    .describe(
      'The name of the hotel, restaurant or activity. Flights, trains and rides are named by their route.',
    ),
  ...factFields,
  flightNumber: flightNumber.describe('The number of the flight, train or line.'),
  gate,
  room: room.optional().describe('Hotels only.'),
  ...placeFields,
  ...timeFields,
});
export const bookingChangeInput = z.object({
  bookingId: idInput,
  type: type
    .optional()
    .describe(
      'Only to correct what kind of booking it is. A journey or car hire then needs from and to. What the new kind has no place for is removed, and the person is shown that.',
    ),
  title: titleInput.optional(),
  ...factFields,
  flightNumber: flightNumber.nullable().describe('null clears it'),
  gate: gate.nullable().describe('null clears it'),
  room: room.nullable().optional().describe('Hotels only. null clears it'),
  ...placeFields,
  ...timeFields,
});
export const fixedPlanChangeInput = z.object({
  eventId: idInput,
  title: titleInput.optional(),
  date: dateInput.optional(),
  startTime: timeInput.optional().describe('HH:MM. The length stays the same without endTime.'),
  endTime: timeInput.optional(),
  place: placeInputSchema.optional(),
});

export const DELETABLE = {
  booking: 'booking',
  plan: 'event',
  idea: 'maybeItem',
  note: 'note',
  task: 'task',
} as const satisfies Record<string, DeletableType>;
export const deletionInput = z.object({
  type: z.enum(['booking', 'plan', 'idea', 'note', 'task']),
  itemId: idInput,
});

type NewBooking = z.output<typeof newBookingInput>;
type BookingChange = z.output<typeof bookingChangeInput>;
type FixedPlanChange = z.output<typeof fixedPlanChangeInput>;
type Deletion = z.output<typeof deletionInput>;

/** One request being worked out. Places found on the way are kept here, unsaved. */
export class Draft implements PlannedChange {
  readonly steps: PlannedChange['steps'] = [];
  readonly newPlaces: PlannedChange['newPlaces'] = [];
  readonly items: PlannedItem[] = [];
  /** The trip as it is, for the "before" side. `trip.evidence` gains the new places. */
  readonly before: ZoneEvidence;
  /** By the words asked with: a return flight names both airports twice. */
  readonly found = new Map<string, Place>();

  constructor(
    readonly trip: WriteTrip,
    readonly userId: string,
  ) {
    this.before = { ...trip.evidence };
  }

  add(view: ApprovalItem, parts: GrantItem[]): void {
    const taken = new Set(this.items.flatMap((item) => item.parts.map(keyOf)));
    if (parts.some((part) => taken.has(keyOf(part)))) {
      throw new ToolProblem('The same item is in this request twice.');
    }
    this.items.push({ view, parts });
  }
}
const keyOf = ({ entityType, entityId }: GrantItem) => `${entityType}:${entityId}`;

/**
 * Turns what an assistant asks for into the exact service calls an approval will run, and into
 * what the person sees. It writes nothing.
 *
 * The two come from one place on purpose: `after` is computed the way the services will write
 * it, and `approvals.spec.ts` holds the shown values against the saved ones.
 */
@Injectable()
export class ChangePlannerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly finder: PlaceFinderService,
  ) {}

  async addBooking(draft: Draft, input: NewBooking): Promise<void> {
    const { trip } = draft;
    assertPlaces(input.type, input);
    assertRoom(input.type, input.room);
    if (carriesRoute(input.type) && !(input.from && input.to)) {
      throw new ToolProblem('This needs both places: from and to.');
    }
    if (input.startDate) assertInTrip(trip, input.startDate);

    const id = randomUUID();
    const eventId = randomUUID();
    const base = {
      id,
      tripId: trip.id,
      type: input.type,
      provider: input.provider?.trim() || undefined,
      flightNumber: input.flightNumber?.trim() || undefined,
      gate: input.gate?.trim() || undefined,
      confirmationCode: input.confirmationCode?.trim() || undefined,
      ...(input.room && { details: { room: input.room } }),
    } as Booking;
    // With no places yet, so that bad times are refused before a lookup, which costs money.
    bookingSeed(base, input, undefined, trip.evidence);

    const places = await this.bookingPlaces(draft, input);
    const booking = { ...base, ...places, title: newTitle(input, places, trip.evidence) };
    const seed = bookingSeed(booking, input, undefined, trip.evidence);

    const event = seed && ({ ...bookingEventFields(booking, seed), id: eventId } as TripEvent);
    const { tripId: _, ...fields } = booking;
    draft.steps.push({
      do: 'create-booking',
      input: {
        ...fields,
        ...(seed && { event: { ...seed, id: eventId, kind: EVENT_KIND.HARD } }),
      } as never,
    });
    const after: Subject = { type: 'booking', booking, event };
    draft.add(describeChange(undefined, after, sides(draft))!, [
      { entityType: 'booking', entityId: id, version: null },
      ...(event ? [{ entityType: 'event' as const, entityId: eventId, version: null }] : []),
    ]);
  }

  async changeBooking(draft: Draft, change: BookingChange): Promise<void> {
    const { trip } = draft;
    const booking = draft.before.bookings.find(({ id }) => id === change.bookingId);
    if (!booking) throw new ToolProblem('There is no such booking in this trip.');
    const event = draft.before.events.find(({ bookingId }) => bookingId === booking.id);
    const kind = change.type ?? booking.type;
    const switched = kind !== booking.type;
    assertPlaces(kind, change);
    assertRoom(kind, change.room);
    if (switched) assertSwitch(booking, kind, change, event);
    if (change.title && titlesFromRoute(kind)) {
      throw new ToolProblem('A journey is named by its route. Change from or to instead.');
    }
    if (change.startDate) assertInTrip(trip, change.startDate);
    if (mentionsTime(change)) bookingSeed({ ...booking, type: kind }, change, event, trip.evidence);

    const places = await this.bookingPlaces(draft, change);
    const moved = Object.keys(places).length > 0;
    const text = (value: string | null | undefined) =>
      value === undefined ? undefined : (value?.trim() ?? '');
    const patch: UpdateBookingInput = {
      type: change.type,
      title:
        change.title ??
        (moved || switched
          ? routeOf({ ...booking, ...places, type: kind }, trip.evidence)
          : undefined) ??
        (switched && titlesFromRoute(booking.type)
          ? nameOf(places.placeId, trip.evidence) || undefined
          : undefined),
      provider: text(change.provider),
      confirmationCode: text(change.confirmationCode),
      flightNumber: text(change.flightNumber),
      gate: text(change.gate),
      ...(change.room !== undefined && { details: withRoom(booking.details, change.room) }),
      ...(switched && switchedFields(booking, kind, change)),
      ...places,
    };
    const next = { ...booking, ...withoutUndefined(patch) } as Booking;
    if (switched && titlesFromRoute(booking.type) && !titlesFromRoute(kind) && !patch.title) {
      throw new ToolProblem('This booking was named by its route, so it now needs a title.');
    }

    let seed: BookingEventSeed | undefined;
    if (mentionsTime(change) || ((moved || switched) && event)) {
      seed = bookingSeed(next, change, event, trip.evidence);
    } else if (event && next.title !== booking.title) {
      // Only an update that carries the schedule also renames the event (ADR-0053).
      seed = scheduleOf(event);
    }
    if (seed && event && switched) {
      const ownIcon = event.icon && event.icon !== BOOKING_TYPE_ICON[booking.type];
      seed = {
        ...seed,
        category: BOOKING_TYPE_TO_CATEGORY[kind],
        icon: ownIcon ? event.icon : BOOKING_TYPE_ICON[kind],
        // Opening hours of a reception or a counter mean nothing to another kind of booking.
        startWindowEnd: null,
        endWindowStart: null,
      };
    }
    const eventId = event?.id ?? randomUUID();
    const nextEvent = !seed
      ? event
      : event
        ? ({
            ...event,
            ...withoutUndefined(seed),
            endDate: seed.endDate,
            title: next.title,
          } as TripEvent)
        : ({ ...bookingEventFields(next, seed), id: eventId } as TripEvent);

    const view = describeChange(
      { type: 'booking', booking, event },
      { type: 'booking', booking: next, event: nextEvent },
      sides(draft),
      // "Nothing would change" would tell an assistant that it guessed a hidden code.
      (['confirmationCode', 'room'] as const).filter((field) => change[field]),
    );
    if (!view) throw new ToolProblem('Nothing would change.');
    draft.steps.push({
      do: 'update-booking',
      bookingId: booking.id,
      input: {
        ...patch,
        ...(seed && {
          event: { ...seed, id: eventId, ...(!event && { kind: EVENT_KIND.HARD }) },
        }),
      },
    });
    draft.add(view, [
      versionOf('booking', booking),
      ...(event
        ? [versionOf('event', event)]
        : seed
          ? [{ entityType: 'event' as const, entityId: eventId, version: null }]
          : []),
    ]);
  }

  async changeFixedPlan(draft: Draft, change: FixedPlanChange): Promise<void> {
    const { trip } = draft;
    const event = draft.before.events.find(({ id }) => id === change.eventId);
    if (!event) throw new ToolProblem('There is no such plan in this trip.');
    if (event.bookingId) {
      throw new ToolProblem('This plan belongs to a booking. Use change_bookings with its id.');
    }
    if (event.kind !== EVENT_KIND.HARD) {
      throw new ToolProblem('This plan is flexible, so change_plans can change it at once.');
    }
    if (change.date) assertInTrip(trip, change.date);
    changedEventTimes(event, change, event.placeId, trip.evidence);

    const place = change.place && (await this.place(draft, change.place, false));
    const placeId = place?.id ?? event.placeId;
    const moves = change.date || change.startTime || change.endTime || place;
    const patch = withoutUndefined({
      title: change.title,
      placeId: place?.id,
      ...(moves && changedEventTimes(event, change, placeId, trip.evidence)),
    }) as UpdateEventInput;
    updateEventSchema.parse(patch); // checked, not taken: its output adds a `source`

    const view = describeChange(
      { type: 'event', event },
      { type: 'event', event: { ...event, ...patch } as TripEvent },
      sides(draft),
    );
    if (!view) throw new ToolProblem('Nothing would change.');
    draft.steps.push({ do: 'update-event', eventId: event.id, input: patch });
    draft.add(view, [versionOf('event', event)]);
  }

  /** All of them together, because one can hang on another. */
  async deleteAll(draft: Draft, deletions: Deletion[]): Promise<void> {
    const evidence = draft.before;
    const subjects: Subject[] = [];
    for (const { type: kind, itemId } of deletions) {
      subjects.push(await this.deletable(draft, DELETABLE[kind], itemId));
    }
    const hosts = subjects.map(rowsOf);
    // A task deleted with its own subtask is one deletion, and the second would find nothing.
    const attached = await attachedTo(this.prisma, hosts.flat());
    const alone = await Promise.all(
      hosts.map(async (own, i) => {
        const others = hosts.filter((_, j) => j !== i).flat();
        const taken = new Set((await attachedTo(this.prisma, others)).map(keyOf));
        return !own.some((row) => taken.has(keyOf(row)));
      }),
    );

    subjects.forEach((subject, i) => {
      draft.add(
        describeChange(subject, undefined, { before: evidence, after: evidence })!,
        hosts[i],
      );
      if (!alone[i]) return;
      const { entityType, entityId } = hosts[i][0];
      draft.steps.push({ do: 'delete', entityType: entityType as DeletableType, entityId });
    });
    for (const row of attached) {
      draft.add(await this.describeAttached(row, evidence), [row]);
    }
  }

  private async deletable(draft: Draft, kind: DeletableType, id: string): Promise<Subject> {
    const { bookings, events } = draft.before;
    const where = { id, tripId: draft.trip.id };
    const missing = new ToolProblem(`There is no such item in this trip.`, { id });
    switch (kind) {
      case 'booking': {
        const booking = bookings.find((b) => b.id === id);
        if (!booking) throw missing;
        return { type: 'booking', booking, event: events.find((e) => e.bookingId === id) };
      }
      case 'event': {
        const event = events.find((e) => e.id === id);
        if (!event) throw missing;
        if (event.bookingId) {
          throw new ToolProblem('This plan belongs to a booking. Delete the booking instead.', {
            bookingId: event.bookingId,
          });
        }
        return { type: 'event', event };
      }
      case 'maybeItem': {
        const idea = await this.prisma.maybeItem.findFirst({ where });
        if (!idea) throw missing;
        return { type: 'maybeItem', idea: toMaybeItemDto(idea) };
      }
      // One on a document is as good as missing: an assistant is never told that it exists.
      case 'note': {
        const note = await this.prisma.note.findFirst({ where: { ...where, ...notOnDocument } });
        if (!note) throw missing;
        return { type: 'note', note: toNoteDto(note) };
      }
      case 'task': {
        const task = await this.prisma.task.findFirst({
          where: { ...where, ...taskNotOnDocument },
        });
        if (!task) throw missing;
        return { type: 'task', task: toTaskDto(task) };
      }
    }
  }

  private async describeAttached(row: GrantItem, evidence: ZoneEvidence): Promise<ApprovalItem> {
    const where = { where: { id: row.entityId } };
    const gone = (subject: Subject) =>
      describeChange(subject, undefined, { before: evidence, after: evidence })!;
    if (row.entityType === 'note') {
      return gone({
        type: 'note',
        note: toNoteDto(await this.prisma.note.findUniqueOrThrow(where)),
      });
    }
    if (row.entityType === 'task') {
      return gone({
        type: 'task',
        task: toTaskDto(await this.prisma.task.findUniqueOrThrow(where)),
      });
    }
    const { document } = await this.prisma.documentAttachment.findUniqueOrThrow({
      ...where,
      select: { document: { select: { title: true } } },
    });
    return {
      entityType: ENTITY_TYPE.DOCUMENT_ATTACHMENT,
      entityId: row.entityId,
      action: 'delete',
      title: document.title,
      hard: false,
      startZone: evidence.primaryZone,
      endZone: evidence.primaryZone,
      fields: [],
    };
  }

  private async bookingPlaces(
    draft: Draft,
    { place, from, to }: { place?: PlaceInput; from?: PlaceInput; to?: PlaceInput },
  ): Promise<Pick<Booking, 'placeId' | 'fromPlaceId' | 'toPlaceId'>> {
    const ids: Pick<Booking, 'placeId' | 'fromPlaceId' | 'toPlaceId'> = {};
    if (place) ids.placeId = (await this.place(draft, place, false)).id;
    if (from) ids.fromPlaceId = (await this.place(draft, from, true)).id;
    if (to) ids.toPlaceId = (await this.place(draft, to, true)).id;
    return ids;
  }

  /** The place as it will be, saved or not. */
  async place(draft: Draft, input: PlaceInput, anywhere: boolean): Promise<Place> {
    const { trip, userId, found } = draft;
    const asked = input.choice ?? input.name.toLocaleLowerCase();
    const known = found.get(asked);
    if (known) return known;

    const match = await this.finder.match(trip, userId, input, { anywhere });
    let place: Place;
    if (match.kind === 'in-trip') place = match.place;
    else {
      const result = match.kind === 'found' ? match.result : undefined;
      const name = result?.primaryText ?? input.name;
      const ref = randomUUID();
      draft.newPlaces.push({ ref, name, found: result });
      place = {
        id: ref,
        tripId: trip.id,
        name,
        address: result?.secondaryText,
        lat: result?.lat,
        lng: result?.lng,
        timezone: zoneAt(result?.lat, result?.lng),
      } as Place;
      trip.evidence.places = [...trip.evidence.places, place];
    }
    found.set(asked, place);
    return place;
  }
}

const sides = ({ before, trip }: Draft) => ({ before, after: trip.evidence });

const versionOf = (
  entityType: 'booking' | 'event',
  row: { id: string; updatedAt: string },
): GrantItem => ({ entityType, entityId: row.id, version: row.updatedAt });

/** A deleted subject's own rows, the one that names it first. */
function rowsOf(subject: Subject): GrantItem[] {
  switch (subject.type) {
    case 'booking':
      return [
        versionOf('booking', subject.booking),
        ...(subject.event ? [versionOf('event', subject.event)] : []),
      ];
    case 'event':
      return [versionOf('event', subject.event)];
    case 'maybeItem':
      return [
        { entityType: 'maybeItem', entityId: subject.idea.id, version: subject.idea.updatedAt },
      ];
    case 'note':
      return [{ entityType: 'note', entityId: subject.note.id, version: subject.note.updatedAt }];
    case 'task':
      return [{ entityType: 'task', entityId: subject.task.id, version: subject.task.updatedAt }];
  }
}

function assertPlaces(
  bookingType: Booking['type'],
  { place, from, to }: { place?: unknown; from?: unknown; to?: unknown },
): void {
  if (carriesRoute(bookingType) ? !place : !from && !to) return;
  throw new ToolProblem(
    carriesRoute(bookingType)
      ? 'A journey or a car hire has two places, from and to, and not place.'
      : 'This has one place. Use place, not from and to.',
  );
}

function assertRoom(bookingType: Booking['type'], room: string | null | undefined): void {
  if (room && bookingType !== BOOKING_TYPE.HOTEL) throw new ToolProblem('Only a stay has a room.');
}

/** What the new kind needs and the booking does not have. */
function assertSwitch(
  booking: Booking,
  kind: Booking['type'],
  { from, to, endTime }: BookingChange,
  event: TripEvent | undefined,
): void {
  const hasRoute = (from || booking.fromPlaceId) && (to || booking.toPlaceId);
  if (carriesRoute(kind) && !hasRoute) {
    throw new ToolProblem('This kind of booking needs both places: from and to.');
  }
  if (hasSpanSchedule(booking.type) && !hasSpanSchedule(kind) && event?.endDate && !endTime) {
    throw new ToolProblem('This kind of booking ends the day it starts. Give its endTime as well.');
  }
}

/** What the app's own form clears when a booking becomes another kind. */
function switchedFields(
  booking: Booking,
  kind: Booking['type'],
  change: BookingChange,
): UpdateBookingInput {
  const { wifi: _wifi, room: _room, ...kept } = booking.details ?? {};
  const numbered = titlesFromRoute(kind);
  return {
    ...(carriesRoute(kind)
      ? { placeId: null }
      : { fromPlaceId: null, toPlaceId: null, endDisplayTimezone: null }),
    ...(!numbered && !change.flightNumber && { flightNumber: '' }),
    ...(!numbered && !change.gate && { gate: '' }),
    ...(booking.type === BOOKING_TYPE.HOTEL && { details: kept }),
  };
}

/** `details` is replaced whole on an update, so the rest of it is sent back. */
function withRoom(details: Booking['details'], room: string | null): Booking['details'] {
  const { room: _, ...rest } = details ?? {};
  return room ? { ...rest, room } : rest;
}

const nameOf = (id: string | undefined, { places }: ZoneEvidence): string =>
  places.find((place) => place.id === id)?.name ?? '';

/** The title of a booking that its route names, when its type is one. */
const routeOf = (booking: Booking, evidence: ZoneEvidence): string | undefined =>
  titlesFromRoute(booking.type)
    ? routeTitle(nameOf(booking.fromPlaceId, evidence), nameOf(booking.toPlaceId, evidence))
    : undefined;

function newTitle(
  input: NewBooking,
  places: Pick<Booking, 'placeId' | 'fromPlaceId' | 'toPlaceId'>,
  evidence: ZoneEvidence,
): string {
  const title =
    routeOf({ type: input.type, ...places } as Booking, evidence) ??
    input.title ??
    (nameOf(places.placeId, evidence) || input.provider?.trim());
  if (!title) throw new ToolProblem('This booking needs a title.');
  return title;
}

/** An event's schedule as it is, for an update that must carry one. */
const scheduleOf = (event: TripEvent): BookingEventSeed => ({
  date: event.date,
  endDate: event.endDate,
  startsAt: event.startsAt,
  endsAt: event.endsAt,
  startWindowEnd: event.startWindowEnd ?? null,
  endWindowStart: event.endWindowStart ?? null,
});

const withoutUndefined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
