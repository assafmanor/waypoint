import type { Prisma } from '@prisma/client';
import {
  BOOKING_TYPE,
  dueZone,
  EVENT_KIND,
  eventDisplayZones,
  EVENT_STATUS,
  eventStopPlaceId,
  todayInTz,
  tripZoneCrossings,
  zoneOffsetAt,
  type Booking,
  type LatLng,
  type MaybeItem,
  type Note,
  type Place,
  type Task,
  type TripEvent,
} from '@waypoint/shared';
import type { PrismaService } from '../../prisma/prisma.service';
import {
  toBookingDto,
  toEventDto,
  toMaybeItemDto,
  toNoteDto,
  toPlaceDto,
  toTaskDto,
} from '../../trips/trips.mapper';
import type { AssistantCaller } from '../assistant-tool';
import type { AssistantTrip } from '../trip-choice';
import { bookingWifi, cleaner, secretValues, type CleanText } from './clean-text';

type Json = Record<string, unknown>;

/** Somewhere a plan happens. A trip leg has two, a stay is at one on several days. */
export interface Stop {
  event: TripEvent;
  /** The days it is there, first to last. */
  from: string;
  to: string;
  /** What happens there on the first and last of several days, or at each end of a leg. */
  edges?: { first?: 'start'; last?: 'end' };
  flight: boolean;
  placeId: string;
  point?: LatLng;
}

/** `2027-04-12T09:00+09:00`: the clock on the wall there, still exact. */
function localTime(iso: string | undefined, timeZone: string): string | undefined {
  if (!iso) return undefined;
  const at = new Date(iso);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return `${todayInTz(timeZone, at)}T${clock}${zoneOffsetAt(at, timeZone)}`;
}

/** Rows about a document are left out whole: documents never reach an assistant, and a note
 *  on a passport says what is in it. */
export const notOnDocument = { documentId: null } satisfies Prisma.NoteWhereInput &
  Prisma.TaskWhereInput;
/** A step holds no document of its own: it belongs to whatever its task is on (ADR-0196). */
export const taskNotOnDocument = {
  ...notOnDocument,
  OR: [{ parentTaskId: null }, { parent: notOnDocument }],
} satisfies Prisma.TaskWhereInput;

/**
 * One trip as an assistant may see it (ADR-0245).
 *
 * **Every answer is built here by naming its fields**, never by passing a row on, so a column
 * added later stays private until somebody adds it. Nothing here may come from `getSnapshot`,
 * which carries confirmation codes. What people typed goes through `clean`.
 */
export class TripView {
  private readonly crossings;
  /** The person allowed it when connecting AND an admin allowed it for this trip. */
  private readonly showSecrets: boolean;

  private constructor(
    readonly trip: AssistantTrip,
    readonly settings: { currency?: string },
    readonly clean: CleanText,
    readonly events: TripEvent[],
    readonly bookings: Booking[],
    readonly places: Place[],
    readonly ideas: MaybeItem[],
    readonly notes: Note[],
    readonly tasks: Task[],
    private readonly names: Map<string, string>,
    readonly memberIds: string[],
    showSecrets: boolean,
  ) {
    this.crossings = tripZoneCrossings(events, bookings, places);
    this.showSecrets = showSecrets;
  }

  /** @param trip one of `assistantTrips`, which is what checked that this caller may read it. */
  static async load(
    prisma: PrismaService,
    caller: AssistantCaller,
    trip: AssistantTrip,
  ): Promise<TripView> {
    const where = { tripId: trip.id };
    const oldestFirst = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];
    const [settings, events, bookings, places, ideas, notes, tasks, members] = await Promise.all([
      prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
        select: { currency: true, assistantSecretsAllowed: true },
      }),
      prisma.event.findMany({ where, orderBy: [{ date: 'asc' }, { sortOrder: 'asc' }] }),
      prisma.booking.findMany({ where, orderBy: oldestFirst }),
      prisma.place.findMany({ where, orderBy: oldestFirst }),
      prisma.maybeItem.findMany({ where: { ...where, consumed: false }, orderBy: oldestFirst }),
      prisma.note.findMany({ where: { ...where, ...notOnDocument }, orderBy: oldestFirst }),
      prisma.task.findMany({ where: { ...where, ...taskNotOnDocument }, orderBy: oldestFirst }),
      prisma.membership.findMany({
        where,
        orderBy: { joinedAt: 'asc' },
        select: { userId: true, user: { select: { displayName: true } } },
      }),
    ]);
    const clean = cleaner(secretValues(bookings));
    return new TripView(
      trip,
      { currency: settings.currency ?? undefined },
      clean,
      events.map(toEventDto).sort(byTime),
      bookings.map(toBookingDto),
      places.map(toPlaceDto),
      ideas.map(toMaybeItemDto),
      notes.map(toNoteDto),
      tasks.map(toTaskDto),
      new Map(members.map((m) => [m.userId, clean(m.user.displayName) ?? 'A member'])),
      members.map((m) => m.userId),
      caller.secretsAllowed && settings.assistantSecretsAllowed,
    );
  }

  /** On every answer, so the person can see which trip it is about. */
  header(): Json {
    return { id: this.trip.id, name: this.clean(this.trip.name) };
  }

  memberName(userId: string | undefined): string | undefined {
    return userId && this.names.get(userId);
  }

  private bookingOf(event: TripEvent): Booking | undefined {
    return this.bookings.find((booking) => booking.id === event.bookingId);
  }

  private zones(event: TripEvent) {
    return eventDisplayZones(event, {
      bookings: this.bookings,
      places: this.places,
      crossings: this.crossings,
      primaryZone: this.trip.timezone,
    });
  }

  place(id: string | undefined): Json | undefined {
    const place = id && this.places.find((p) => p.id === id);
    if (!place) return undefined;
    return {
      id: place.id,
      name: this.clean(place.nickname) ?? this.clean(place.name),
      address: this.clean(place.address),
      mapPin: place.lat != null && place.lng != null,
    };
  }

  private times(event: TripEvent): Json {
    const zones = this.zones(event);
    return {
      date: event.date,
      endDate: event.endDate,
      start: localTime(event.startsAt, zones.start),
      startLatest: localTime(event.startWindowEnd, zones.start),
      end: localTime(event.endsAt, zones.end),
      endEarliest: localTime(event.endWindowStart, zones.end),
    };
  }

  /** Where the trip's plans happen, in order. What was skipped is not on the way. */
  stops(): Stop[] {
    return this.events
      .filter((event) => event.status !== EVENT_STATUS.SKIPPED)
      .flatMap((event): Stop[] => {
        const booking = this.bookingOf(event);
        const until = event.endDate ?? event.date;
        const stop = (
          placeId: string | undefined,
          from: string,
          to: string,
          edges?: Stop['edges'],
        ): Stop[] => {
          const place = placeId && this.places.find((p) => p.id === placeId);
          if (!place) return [];
          const { lat, lng } = place;
          const point = lat != null && lng != null ? { lat, lng } : undefined;
          const flight = booking?.type === BOOKING_TYPE.FLIGHT;
          return [{ event, from, to, edges, flight, placeId: place.id, point }];
        };
        if (booking?.fromPlaceId || booking?.toPlaceId) {
          return [
            ...stop(booking.fromPlaceId, event.date, event.date, { first: 'start' }),
            ...stop(booking.toPlaceId, until, until, { last: 'end' }),
          ];
        }
        const placeId = eventStopPlaceId(event, booking);
        if (until === event.date) return stop(placeId, event.date, until);
        // A hired car is picked up and given back. In between it is not at that place.
        if (booking?.type === BOOKING_TYPE.CAR) {
          return [
            ...stop(placeId, event.date, event.date, { first: 'start' }),
            ...stop(placeId, until, until, { last: 'end' }),
          ];
        }
        return stop(placeId, event.date, until, { first: 'start', last: 'end' });
      });
  }

  /** One stop as a day's map lists it. */
  stop({ event, from, to, edges, placeId }: Stop, date: string): Json {
    const { start, end } = this.times(event);
    const edge =
      edges &&
      (edges.first && date === from
        ? 'start'
        : edges.last && date === to
          ? 'end'
          : from < date && date < to && 'night');
    return {
      title: this.clean(event.title),
      type: this.bookingOf(event)?.type ?? event.category,
      edge: edge || undefined,
      at: edge === 'end' ? end : edge === 'night' ? undefined : start,
      place: this.place(placeId),
    };
  }

  /** Enough to list a day. */
  eventLine(event: TripEvent): Json {
    return {
      id: event.id,
      title: this.clean(event.title),
      ...this.times(event),
      type: this.bookingOf(event)?.type ?? event.category,
      fixed: event.kind === EVENT_KIND.HARD || Boolean(event.bookingId),
      status: event.status,
    };
  }

  event(event: TripEvent): Json {
    const booking = this.bookingOf(event);
    return {
      ...this.eventLine(event),
      place: this.place(eventStopPlaceId(event, booking)),
      booking: booking && this.bookingFacts(booking),
      ...this.attached(
        (row) =>
          row.eventId === event.id || (booking !== undefined && row.bookingId === booking.id),
      ),
    };
  }

  private bookingFacts(booking: Booking): Json {
    const wifi = bookingWifi(booking.details);
    const room = booking.details?.room;
    const secrets = {
      confirmationCode: booking.confirmationCode,
      wifi,
      room: typeof room === 'string' && room ? room : undefined,
    };
    const held = Object.entries(secrets).filter(([, value]) => value !== undefined);
    return {
      id: booking.id,
      provider: this.clean(booking.provider),
      flightNumber: this.clean(booking.flightNumber),
      gate: this.clean(booking.gate),
      from: this.place(booking.fromPlaceId),
      to: this.place(booking.toPlaceId),
      ...(this.showSecrets
        ? secrets
        : held.length > 0 && { hiddenFromAssistants: held.map(([name]) => name) }),
    };
  }

  booking(booking: Booking): Json {
    const event = this.events.find((e) => e.bookingId === booking.id);
    return {
      ...this.bookingFacts(booking),
      type: booking.type,
      title: this.clean(booking.title),
      place: this.place(booking.placeId),
      eventId: event?.id,
      ...(event ? { ...this.times(event), status: event.status } : { scheduled: false }),
      ...this.attached(
        (row) => row.bookingId === booking.id || (event !== undefined && row.eventId === event.id),
      ),
    };
  }

  private attached(on: (row: Note | Task) => boolean): Json {
    const notes = this.notes.filter(on).map((note) => this.note(note));
    const tasks = this.tasks.filter(on).map((task) => this.task(task));
    return {
      notes: notes.length > 0 ? notes : undefined,
      tasks: tasks.length > 0 ? tasks : undefined,
    };
  }

  idea(idea: MaybeItem): Json {
    return {
      id: idea.id,
      title: this.clean(idea.title),
      type: idea.category,
      place: this.place(idea.placeId),
      forDate: idea.targetDate,
      ...this.attached((row) => row.maybeItemId === idea.id),
    };
  }

  note(note: Note): Json {
    return {
      id: note.id,
      title: this.clean(note.title),
      text: this.clean(note.body),
      link: this.clean(note.url),
      by: this.memberName(note.createdBy),
    };
  }

  taskDue(task: Task): string | undefined {
    if (!task.dueAt) return undefined;
    const zone = dueZone(task, {
      nowMs: 0, // not read by `dueZone`
      crossings: this.crossings,
      primaryZone: this.trip.timezone,
    });
    const due = localTime(task.dueAt, zone)!;
    return task.dueHasTime ? due : due.slice(0, 10);
  }

  task(task: Task): Json {
    const parent = this.tasks.find((t) => t.id === task.parentTaskId);
    return {
      id: task.id,
      title: this.clean(task.title),
      text: this.clean(task.body),
      partOf: parent && this.clean(parent.title),
      due: this.taskDue(task),
      for: this.memberName(task.assigneeUserId),
      important: task.important || undefined,
      status: task.status,
    };
  }

  placeFacts(place: Place): Json {
    return { ...this.place(place.id), ...this.attached((row) => row.placeId === place.id) };
  }
}

/** Timed items by the clock, untimed ones after them in the order the group gave. */
function byTime(a: TripEvent, b: TripEvent): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  const at = (event: TripEvent) => (event.startsAt ? Date.parse(event.startsAt) : Infinity);
  return at(a) === at(b) ? 0 : at(a) - at(b);
}
