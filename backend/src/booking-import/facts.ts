import {
  BOOKING_TYPE,
  carriesRoute,
  dateOnlySchema,
  haversineMeters,
  MAX_SERVICE_NUMBER_LENGTH,
  normalizeSearchTerm,
  proposedBookingSchema,
  titlesFromRoute,
  zonedIso,
  type Booking,
  type LatLng,
  type Place,
  type ProposedBooking,
  type TripEvent,
} from '@waypoint/shared';
import type { ReadBooking } from './read-confirmation';

const MAX_TEXT_LENGTH = 200;

/** One line of ordinary text, or nothing. Control and direction characters go: they could make
 *  a row on the review screen read as something else. */
export const clean = (value: string | null, max = MAX_TEXT_LENGTH): string | undefined =>
  value
    ?.replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || undefined;

const ifValid = <T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  value: unknown,
) => schema.safeParse(value).data;

export type BookingFacts = Omit<
  ProposedBooking,
  'place' | 'from' | 'to' | 'existingBookingId' | 'documents'
> & {
  place?: string;
  from?: string;
  to?: string;
};

/** What a model wrote, as fields the booking form can hold. A value in the wrong shape counts
 *  as not written, and a field the kind of booking has no use for is dropped. */
export function factsOf(read: ReadBooking): BookingFacts {
  const { type } = read;
  const routed = carriesRoute(type);
  const time = proposedBookingSchema.shape.startTime;
  const startDate = ifValid(dateOnlySchema, read.startDate);
  const endDate = ifValid(dateOnlySchema, read.endDate);
  const facts: BookingFacts = {
    type,
    title: routed ? undefined : clean(read.title),
    provider: clean(read.provider),
    flightNumber: titlesFromRoute(type)
      ? clean(read.serviceNumber, MAX_SERVICE_NUMBER_LENGTH)
      : undefined,
    confirmationCode: clean(read.confirmationCode),
    place: routed ? undefined : clean(read.place),
    from: routed ? clean(read.from) : undefined,
    to: routed ? clean(read.to) : undefined,
    startDate,
    startTime: startDate && ifValid(time, read.startTime),
    endDate,
    endTime: ifValid(time, read.endTime),
  };
  return Object.fromEntries(
    Object.entries(facts).filter(([, value]) => value !== undefined),
  ) as BookingFacts;
}

const plain = (value: string | undefined) =>
  value ? normalizeSearchTerm(value).replace(/[^\p{L}\p{N}]/gu, '') : undefined;

const same = (a: string | undefined, b: string | undefined) =>
  plain(a) !== undefined && plain(a) === plain(b);

/** Two readings of one booking, such as the same flight listed once per passenger. */
export const isSameReading = (a: BookingFacts, b: BookingFacts): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const agree = (a: string | undefined, b: string | undefined) => !a || !b || a === b;

/** One booking read from two documents, such as the tickets of two travellers on one flight.
 *  Their codes may differ, so a code can only join them and never keep them apart. */
function isSameBooking(a: BookingFacts, b: BookingFacts): boolean {
  if (a.type !== b.type || !agree(a.startDate, b.startDate)) return false;
  const sameDay = a.startDate !== undefined && a.startDate === b.startDate;
  const sameCode = same(a.confirmationCode, b.confirmationCode);
  if (titlesFromRoute(a.type)) {
    if (a.flightNumber && b.flightNumber) {
      return same(a.flightNumber, b.flightNumber) && (sameDay || sameCode);
    }
    return (
      agree(a.startTime, b.startTime) &&
      same(a.from, b.from) &&
      same(a.to, b.to) &&
      (sameDay || sameCode)
    );
  }
  if (!agree(a.startTime, b.startTime) || !agree(a.endDate, b.endDate)) return false;
  return (
    sameCode ||
    (sameDay && (carriesRoute(a.type) ? same(a.provider, b.provider) : same(a.title, b.title)))
  );
}

export interface DocumentedFacts {
  facts: BookingFacts;
  /** The documents it was read from, by position. */
  documents: number[];
}

/** Each booking once, with every document that holds it. What one document leaves out is taken
 *  from the next, and codes that differ are all kept. */
export function joined(perDocument: BookingFacts[][]): DocumentedFacts[] {
  const all: DocumentedFacts[] = [];
  perDocument.forEach((bookings, document) => {
    for (const facts of bookings) {
      const known = all.find((one) =>
        one.documents.includes(document)
          ? isSameReading(one.facts, facts)
          : isSameBooking(one.facts, facts),
      );
      if (!known) {
        all.push({ facts, documents: [document] });
        continue;
      }
      if (known.documents.includes(document)) continue;
      const [a, b] = [known.facts.confirmationCode, facts.confirmationCode];
      const codes = a && b && !a.split(', ').some((one) => same(one, b)) ? `${a}, ${b}` : (a ?? b);
      known.facts = { ...facts, ...known.facts, ...(codes && { confirmationCode: codes }) };
      known.documents.push(document);
    }
  });
  return all;
}

const HOUR_MS = 3_600_000;

/** Whether a flight between two places could take this long, generously. */
function couldFly(hours: number, from: ZonedPoint, to: ZonedPoint): boolean {
  const km = haversineMeters(from, to) / 1000;
  return hours > km / 1100 && hours < km / 600 + 2;
}

export type ZonedPoint = LatLng & { timezone: string };

/**
 * A flight whose two times, or two airports, were read the wrong way round, put right. A model
 * does this with Hebrew text now and then, whatever it is told (ADR-0247), and nobody notices.
 * Only when what was read cannot be a flight and exactly one of the two turned round can.
 */
export function asPossibleFlight<T extends Omit<ProposedBooking, 'documents'>>(
  booking: T,
  from: ZonedPoint | undefined,
  to: ZonedPoint | undefined,
): T {
  const { type, startDate, startTime, endTime, endDate = startDate } = booking;
  if (type !== BOOKING_TYPE.FLIGHT || !from || !to) return booking;
  if (!startDate || !startTime || !endDate || !endTime) return booking;
  const could = (leaves: string, lands: string, a: ZonedPoint, b: ZonedPoint) => {
    const landed = Date.parse(zonedIso(endDate, lands, b.timezone));
    const left = Date.parse(zonedIso(startDate, leaves, a.timezone));
    return couldFly((landed - left) / HOUR_MS, a, b);
  };
  if (could(startTime, endTime, from, to)) return booking;
  const times = could(endTime, startTime, from, to);
  const airports = could(startTime, endTime, to, from);
  if (times === airports) return booking;
  return times
    ? { ...booking, startTime: endTime, endTime: startTime }
    : { ...booking, from: booking.to, to: booking.from };
}

/**
 * The booking of the trip that this one already is, if any. By kind and day, and then by what
 * tells two bookings of one day apart. A journey's code is not enough: a connection shares it.
 */
export function existingBooking(
  booking: ProposedBooking,
  trip: { bookings: Booking[]; events: TripEvent[]; places: Place[] },
): string | undefined {
  const google = new Map(trip.places.map((place) => [place.id, place.googlePlaceId]));
  const isPlace = (id: string | undefined, proposed: ProposedBooking['place']) =>
    id !== undefined &&
    proposed !== undefined &&
    (id === proposed.placeId ||
      (proposed.found !== undefined && google.get(id) === proposed.found.googlePlaceId));

  return trip.bookings.find((known) => {
    if (known.type !== booking.type) return false;
    const day = trip.events.find((event) => event.bookingId === known.id)?.date;
    if (day && booking.startDate && day !== booking.startDate) return false;
    const sameCode = same(known.confirmationCode, booking.confirmationCode);
    const sameRoute =
      isPlace(known.fromPlaceId, booking.from) && isPlace(known.toPlaceId, booking.to);
    if (titlesFromRoute(known.type)) {
      const sameNumber = same(known.flightNumber, booking.flightNumber);
      const sameDay = day !== undefined && day === booking.startDate;
      return sameDay ? sameNumber || sameRoute : sameCode && (sameNumber || sameRoute);
    }
    if (sameCode) return true;
    if (day === undefined || day !== booking.startDate) return false;
    return (
      isPlace(known.placeId, booking.place) ||
      same(known.title, booking.title) ||
      (carriesRoute(known.type) && same(known.provider, booking.provider))
    );
  })?.id;
}
