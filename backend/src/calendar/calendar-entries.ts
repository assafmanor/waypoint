import {
  addDays,
  BOOKING_TYPE,
  EVENT_CATEGORY,
  EVENT_STATUS,
  eventDisplayZones,
  eventStopPlaceId,
  isJourney,
  isMultiDay,
  shareTimeLabel,
  todayInTz,
  tripZoneCrossings,
  type EventCategory,
} from '@waypoint/shared';
import type { Prisma } from '@prisma/client';
import {
  SHARE_EVENT_SELECT,
  SHARE_PLACE_SELECT,
  SHARE_ZONE_BOOKING_SELECT,
} from '../sharing/sharing.select';
import { toDateOnly } from '../trips/trips.mapper';
import { CALENDAR_COPY } from './calendar.copy';

/** No note, confirmation code, provider or booking detail is loaded, so none can leak out. */
export const CALENDAR_TRIP_SELECT = {
  name: true,
  timezone: true,
  events: {
    select: { ...SHARE_EVENT_SELECT, updatedAt: true },
    orderBy: [{ date: 'asc' }, { sortOrder: 'asc' }],
  },
  bookings: { select: SHARE_ZONE_BOOKING_SELECT },
  places: { select: SHARE_PLACE_SELECT },
} as const satisfies Prisma.TripSelect;

export type CalendarTrip = Prisma.TripGetPayload<{ select: typeof CALENDAR_TRIP_SELECT }>;
type CalendarEventRow = CalendarTrip['events'][number];

interface EntryBase {
  eventId: string;
  title: string;
  location?: string;
  /** The clock on the ground. A calendar app shows its own phone's time, so dinner in Tokyo
   *  reads as lunch until you land. */
  note?: string;
  updatedAt: Date;
}

export type CalendarEntry = EntryBase &
  (
    | { allDay: false; start: Date; end?: Date }
    /** `endDate` is exclusive, as both iCalendar and Google want it. */
    | { allDay: true; startDate: string; endDate: string }
  );

/**
 * **What belongs in somebody's calendar** (ADR-0248 §4). Every output reads this, so the link
 * and the Google connection cannot disagree about it.
 */
export function calendarEntries(trip: CalendarTrip): CalendarEntry[] {
  const { events, bookings, places } = trip;
  // The seam `SharingProjectionService` crosses: the fields these resolvers read have the same
  // runtime shape on a Prisma row.
  const zoneContext = {
    bookings: bookings as never,
    places: places as never,
    crossings: tripZoneCrossings(events as never, bookings as never, places as never),
    primaryZone: trip.timezone,
  };

  return events.flatMap((event): CalendarEntry[] => {
    if (event.status === EVENT_STATUS.SKIPPED) return [];
    const zones = eventDisplayZones(event as never, zoneContext);
    const base = {
      eventId: event.id,
      title: event.title,
      location: locationOf(event, places),
      updatedAt: event.updatedAt,
    };
    const startDate = toDateOnly(event.date);
    const startClock = event.startsAt && shareTimeLabel(event.startsAt, zones.start);
    const endClock = event.endsAt && shareTimeLabel(event.endsAt, zones.end);

    if (isStay(event)) {
      const checkOut = event.endDate
        ? toDateOnly(event.endDate)
        : event.endsAt
          ? todayInTz(zones.end, event.endsAt)
          : startDate;
      return [
        {
          ...base,
          allDay: true,
          startDate,
          endDate: checkOut > startDate ? checkOut : addDays(startDate, 1),
          note: CALENDAR_COPY.stay(startClock, endClock),
        },
      ];
    }

    if (!event.startsAt || !startClock) return [];

    // A hired car is held for days. As a timed entry it would cover every hour of them.
    if (isHeldForDays(event)) {
      return [
        {
          ...base,
          allDay: true,
          startDate,
          endDate: addDays(toDateOnly(event.endDate!), 1),
          note: CALENDAR_COPY.held(startClock, endClock),
        },
      ];
    }

    const end = event.endsAt && event.endsAt > event.startsAt ? event.endsAt : undefined;
    return [
      {
        ...base,
        allDay: false,
        start: event.startsAt,
        end,
        note: CALENDAR_COPY.localTime(startClock, end && endClock),
      },
    ];
  });
}

const isStay = (event: CalendarEventRow): boolean =>
  event.booking
    ? event.booking.type === BOOKING_TYPE.HOTEL
    : event.category === EVENT_CATEGORY.LODGING;

function isHeldForDays(event: CalendarEventRow): boolean {
  if (!event.endDate) return false;
  const shape = {
    date: toDateOnly(event.date),
    endDate: toDateOnly(event.endDate),
    category: (event.category as EventCategory | null) ?? undefined,
    icon: event.icon ?? undefined,
  };
  return isMultiDay(shape) && !isJourney(shape);
}

/** A journey is somewhere to be at its start, so it is placed where it leaves from. */
function locationOf(event: CalendarEventRow, places: CalendarTrip['places']): string | undefined {
  const placeId = event.booking?.fromPlaceId ?? eventStopPlaceId(event, event.booking ?? undefined);
  const place = places.find((candidate) => candidate.id === placeId);
  if (!place) return undefined;
  const address = place.address?.trim();
  return address && address !== place.name ? `${place.name}, ${address}` : place.name;
}
