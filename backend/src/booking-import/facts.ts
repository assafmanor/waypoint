import {
  carriesRoute,
  dateOnlySchema,
  MAX_SERVICE_NUMBER_LENGTH,
  normalizeSearchTerm,
  proposedBookingSchema,
  titlesFromRoute,
  type Booking,
  type Place,
  type ProposedBooking,
  type TripEvent,
} from '@waypoint/shared';
import type { ReadBooking } from './read-confirmation';

const MAX_TEXT_LENGTH = 200;

/** One line of ordinary text, or nothing. Control and direction characters go: they could make
 *  a row on the review screen read as something else. */
const clean = (value: string | null, max = MAX_TEXT_LENGTH): string | undefined =>
  value
    ?.replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max) || undefined;

const ifValid = <T>(
  schema: { safeParse(value: unknown): { success: boolean; data?: T } },
  value: unknown,
) => schema.safeParse(value).data;

export type BookingFacts = Omit<ProposedBooking, 'place' | 'from' | 'to' | 'existingBookingId'> & {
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
