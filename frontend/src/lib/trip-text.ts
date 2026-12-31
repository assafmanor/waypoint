// The trip as plain text, for pasting into any AI assistant (ADR-0245). Built on the device
// from the stored trip, so it works offline.
//
// Every field is read by name. Confirmation codes, WiFi, room numbers, documents, emails,
// addresses, notes, tasks and links are not read at all; what people typed into titles and
// place names goes through `redactForAssistant`.
import {
  eventDisplayZones,
  eventStopPlaceId,
  eventTransitionKeys,
  EVENT_KIND,
  EVENT_STATUS,
  isBracketed,
  isMultiDay,
  placeDisplayLabel,
  redactForAssistant,
  tripDates,
  withoutBidiControls,
  type Booking,
  type MaybeItem,
  type Trip,
  type TripEnrichments,
  type TripEvent,
  type ZoneEvidence,
} from '@waypoint/shared';
import { DOT_SEPARATOR } from '../constants';
import { t } from '../i18n/he';
import { assistantCopy } from '../i18n/he-assistant';
import { parseRouteTitle, shortTitleText } from './route-title';
import { crossesMidnightZoned, formatDayDateLong, formatDayMonthYear, formatTime } from './time';
import { edgeTimePhrase, transitionLabel } from './transitions';

const words = assistantCopy.tripText;

export interface TripTextSource {
  trip: Trip;
  maybeItems: readonly MaybeItem[];
  enrichments: TripEnrichments;
  /** Carries the events, bookings and places too. */
  zoneEvidence: ZoneEvidence;
}

export interface TripTextLine {
  text: string;
  heading?: boolean;
}

/** The secret values this device holds, so one repeated inside a title is removed too. */
function knownSecrets(bookings: readonly Booking[]): string[] {
  return bookings.flatMap((booking) => {
    const wifi = booking.details?.wifi as { password?: unknown } | undefined;
    return [booking.confirmationCode, wifi?.password].filter(
      (value): value is string => typeof value === 'string',
    );
  });
}

export function tripTextLines({
  trip,
  maybeItems,
  enrichments,
  zoneEvidence,
}: TripTextSource): TripTextLine[] {
  const { events, bookings, places, crossings, primaryZone } = zoneEvidence;
  const secrets = knownSecrets(bookings);
  const clean = (text: string) =>
    redactForAssistant(withoutBidiControls(text).replace(/\s+/gu, ' '), secrets).trim();

  const placeName = (placeId: string | undefined): string => {
    const place = placeId ? places.find((p) => p.id === placeId) : undefined;
    return place ? clean(placeDisplayLabel(place, enrichments[place.id]) ?? '') : '';
  };

  /** `title, place`, saying the place only when the title does not already. */
  const named = (title: string, placeId: string | undefined, fallback = ''): string => {
    const route = parseRouteTitle(shortTitleText(title));
    const name = route
      ? words.route(clean(route.from!), clean(route.to!))
      : clean(title) || fallback;
    const place = placeName(placeId);
    return place && !name.includes(place) ? [name, place].filter(Boolean).join(', ') : name;
  };

  const bookingName = (booking: Booking, title = booking.title): string => {
    const type = t.index.bookingType[booking.type];
    const name = named(title, eventStopPlaceId({}, booking), type);
    return parseRouteTitle(title) ? `${type} ${name}` : name;
  };

  const eventName = (event: TripEvent): string => {
    const booking = bookings.find((b) => b.id === event.bookingId);
    const name = booking
      ? bookingName(booking, event.title)
      : named(event.title, event.placeId, words.unnamed);
    const marks = [
      booking ? words.booking : event.kind === EVENT_KIND.HARD && words.fixed,
      event.status === EVENT_STATUS.SKIPPED && words.skipped,
    ].filter(Boolean);
    return marks.length > 0 ? `${name} (${marks.join(', ')})` : name;
  };

  interface Row {
    date: string;
    atMs: number;
    text: string;
  }
  const rowsOf = (event: TripEvent): Row[] => {
    const zones = eventDisplayZones(event, { bookings, places, crossings, primaryZone });
    const name = eventName(event);

    const keys = eventTransitionKeys(event);
    if (isMultiDay(event) && isBracketed(event) && keys) {
      const edge = (which: 'start' | 'end'): Row => {
        const at = which === 'start' ? event.startsAt : event.endsAt;
        const atMs = at ? Date.parse(at) : Infinity;
        // The window's dash reverses in an RTL chat box once its isolate is gone.
        const clock = at
          ? withoutBidiControls(edgeTimePhrase(event, which, atMs, zones[which])).replace(
              /^(\d\d:\d\d)–(\d\d:\d\d)$/u,
              (_, from: string, to: string) => words.until(from, to),
            )
          : '';
        const label = transitionLabel(which === 'start' ? keys.startKey : keys.endKey);
        return {
          date: which === 'start' ? event.date : event.endDate!,
          atMs,
          text: `${clock} ${label}, ${name}`.trim(),
        };
      };
      return [edge('start'), edge('end')];
    }

    let clock = event.startsAt ? formatTime(event.startsAt, zones.start) : '';
    if (event.startsAt && event.endsAt && event.endsAt !== event.startsAt) {
      const nextDay = crossesMidnightZoned(event.startsAt, event.endsAt, zones.start, zones.end);
      const end = formatTime(event.endsAt, zones.end);
      clock = words.until(clock, nextDay ? `${end} ${words.nextDay}` : end);
    }
    const lastDay = isMultiDay(event)
      ? ` (${t.day.untilTime(formatDayDateLong(event.endDate!))})`
      : '';
    return [
      {
        date: event.date,
        atMs: event.startsAt ? Date.parse(event.startsAt) : Infinity,
        text: `${clock} ${name}${lastDay}`.trim(),
      },
    ];
  };

  const rows = [...events].sort((a, b) => a.sortOrder - b.sortOrder).flatMap(rowsOf);
  // A flight home can land after the last day, so the events' own dates count as days too.
  const dates = [
    ...new Set([...tripDates(trip.startDate, trip.endDate), ...rows.map((row) => row.date)]),
  ].sort();

  const lines: TripTextLine[] = [
    {
      text: [trip.name, trip.destination].map(clean).filter(Boolean).join(` ${DOT_SEPARATOR} `),
      heading: true,
    },
    { text: words.dates(formatDayMonthYear(trip.startDate), formatDayMonthYear(trip.endDate)) },
    { text: words.localTimes },
  ];
  const section = (title: string, texts: readonly string[]) =>
    lines.push({ text: '' }, { text: title, heading: true }, ...texts.map((text) => ({ text })));

  for (const date of dates) {
    const texts = rows
      .filter((row) => row.date === date)
      .sort((a, b) => (a.atMs === b.atMs ? 0 : a.atMs - b.atMs))
      .map((row) => row.text);
    section(formatDayDateLong(date), texts.length > 0 ? texts : [words.emptyDay]);
  }

  const scheduled = new Set(events.map((event) => event.bookingId));
  const unscheduled = bookings
    .filter((booking) => !scheduled.has(booking.id))
    .map((booking) => bookingName(booking));
  if (unscheduled.length > 0) section(words.unscheduled, unscheduled);

  const ideas = maybeItems
    .filter((item) => !item.consumed)
    .map((item) => {
      const day = item.targetDate ? ` (${formatDayDateLong(item.targetDate)})` : '';
      const name = named(item.title, item.placeId);
      return name && `${name}${day}`;
    })
    .filter(Boolean);
  if (ideas.length > 0) section(words.ideas, ideas);

  return lines;
}

export const tripText = (lines: readonly TripTextLine[]): string =>
  lines.map((line) => line.text).join('\n');
