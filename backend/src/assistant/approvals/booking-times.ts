import {
  addDays,
  eventDisplayZones,
  hasSpanSchedule,
  isoToTimeInput,
  MS_PER_DAY,
  spendsSpanInMotion,
  todayInTz,
  zonedIso,
  type Booking,
  type BookingEventSeed,
  type TripEvent,
  type ZoneEvidence,
} from '@waypoint/shared';
import { ToolProblem } from '../write/tool-problem';

/** A booking's schedule as people say it: the clock on the wall at each end. */
export interface BookingTimes {
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
}
interface Wall {
  date: string;
  time?: string;
}

export const mentionsTime = (times: BookingTimes): boolean =>
  [times.startDate, times.startTime, times.endDate, times.endTime].some((v) => v !== undefined);

/** Where each end's clock is read, once the booking says what `booking` says. */
function zonesFor(
  booking: Booking,
  start: Wall,
  end: Wall | undefined,
  evidence: ZoneEvidence,
): { start: string; end: string } {
  const bookings = [...evidence.bookings.filter(({ id }) => id !== booking.id), booking];
  const iso = (wall: Wall, zone: string) => zonedIso(wall.date, wall.time ?? '12:00', zone);
  let zones = { start: evidence.primaryZone, end: evidence.primaryZone };
  // An end with no place takes its zone from where the trip is at that instant, and the instant
  // needs a zone. Two passes settle it, as in the app's own `authoringZone`.
  for (let pass = 0; pass < 2; pass++) {
    const draft = {
      bookingId: booking.id,
      startsAt: iso(start, zones.start),
      endsAt: iso(end ?? start, zones.end),
    } as TripEvent;
    zones = eventDisplayZones(draft, { ...evidence, bookings });
  }
  return zones;
}

/** The linked event of a booking, or `undefined` for one with no day yet.
 *
 *  @param booking as it will be, with its new places already in `evidence`.
 *  @param event the one it has now. What was not mentioned stays as it was.
 */
export function bookingSeed(
  booking: Booking,
  times: BookingTimes,
  event: TripEvent | undefined,
  evidence: ZoneEvidence,
): BookingEventSeed | undefined {
  const span = hasSpanSchedule(booking.type);
  if (!span && times.endDate) {
    throw new ToolProblem('This kind of booking has no end day, only an end hour.');
  }

  const was = event && wallTimes(event, evidence);
  const startDate = times.startDate ?? was?.start.date;
  if (!startDate) {
    if (mentionsTime(times)) throw new ToolProblem('The hours need a start day.');
    return undefined;
  }
  const start: Wall = { date: startDate, time: times.startTime ?? was?.start.time };
  // A booking saved long ago may have a day alone. A new place must not be refused for it.
  if (span && !start.time && mentionsTime(times)) {
    throw new ToolProblem(
      'This kind of booking needs a start hour as well as a day. Ask the person, or leave the day out too.',
    );
  }

  const end = endWall(booking, times, start, was);
  if (end && !start.time) throw new ToolProblem('An end time needs a start time.');
  if (end && !end.time) throw new ToolProblem('The end needs an hour as well as a day.');

  const zones = zonesFor(booking, start, end, evidence);
  const startsAt = start.time && zonedIso(start.date, start.time, zones.start);
  let endsAt = end && zonedIso(end.date, end.time!, zones.end);
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    // "22:00 to 01:30" is the next day. A day that was given is not second-guessed.
    if (!times.endTime || times.endDate) {
      throw new ToolProblem('It would end before it starts. Give the new end as well.');
    }
    end!.date = addDays(end!.date, 1);
    endsAt = zonedIso(end!.date, end!.time!, zones.end);
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      throw new ToolProblem('It would end before it starts. Check the days and hours.');
    }
  }

  // A reception's closing hour is the hotel's: it follows the booking to another day and keeps
  // its clock, whatever hour the person now arrives. One that no longer fits is cleared, and
  // the person is shown that too.
  const kept = (
    bound: string | undefined,
    from: Wall | undefined,
    to: Wall | undefined,
    zone: string,
  ): string | null => {
    if (!bound || !from || !to) return null;
    const days = Math.round((Date.parse(to.date) - Date.parse(from.date)) / MS_PER_DAY);
    const date = addDays(todayInTz(zone, new Date(bound)), days);
    return zonedIso(date, isoToTimeInput(bound, zone), zone);
  };
  const windowEnd = kept(event?.startWindowEnd, was?.start, start, zones.start);
  const windowStart = kept(event?.endWindowStart, was?.end, end, zones.end);
  return {
    // A point booking after midnight can be filed under the evening before.
    date: event && !times.startDate && !times.startTime ? event.date : start.date,
    startsAt: startsAt || undefined,
    endsAt,
    endDate: span && end && end.date !== start.date ? end.date : undefined,
    startWindowEnd: windowEnd && startsAt && windowEnd > startsAt ? windowEnd : null,
    endWindowStart: windowStart && endsAt && windowStart < endsAt ? windowStart : null,
  };
}

function wallTimes(event: TripEvent, evidence: ZoneEvidence): { start: Wall; end?: Wall } {
  const zones = eventDisplayZones(event, evidence);
  const wall = (iso: string, zone: string): Wall => ({
    date: todayInTz(zone, new Date(iso)),
    time: isoToTimeInput(iso, zone),
  });
  return {
    start: event.startsAt ? wall(event.startsAt, zones.start) : { date: event.date },
    ...(event.endsAt && { end: wall(event.endsAt, zones.end) }),
  };
}

function endWall(
  booking: Booking,
  times: BookingTimes,
  start: Wall,
  was: { start: Wall; end?: Wall } | undefined,
): Wall | undefined {
  const mentioned = times.endDate !== undefined || times.endTime !== undefined;
  if (!was?.end) {
    return mentioned ? { date: times.endDate ?? start.date, time: times.endTime } : undefined;
  }
  // A later check-in does not move the check-out. A later train does arrive later.
  const stays = hasSpanSchedule(booking.type) && !spendsSpanInMotion(booking.type);
  const daysMoved = stays
    ? 0
    : Math.round((Date.parse(start.date) - Date.parse(was.start.date)) / MS_PER_DAY);
  const kept: Wall = { date: addDays(was.end.date, daysMoved), time: was.end.time };
  if (mentioned) {
    // An hour alone is on the start's day, unless the end was known to be on another one.
    const sameDay = was.end.date === was.start.date || !hasSpanSchedule(booking.type);
    return {
      date: times.endDate ?? (sameDay ? start.date : kept.date),
      time: times.endTime ?? kept.time,
    };
  }
  if (stays || !times.startTime || !was.start.time) return kept;
  // Only the start's hour moved: the length stays. Both walls keep their own zone, so adding
  // the same number of minutes to each is right across a border too.
  const minutes = clockMinutes(times.startTime) - clockMinutes(was.start.time);
  const total = clockMinutes(kept.time!) + minutes;
  const day = Math.floor(total / DAY_MINUTES);
  const rest = total - day * DAY_MINUTES;
  return {
    date: addDays(kept.date, day),
    time: `${String(Math.floor(rest / 60)).padStart(2, '0')}:${String(rest % 60).padStart(2, '0')}`,
  };
}

const DAY_MINUTES = 24 * 60;
const clockMinutes = (time: string): number => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};
