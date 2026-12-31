import {
  addDays,
  authoringZone,
  eventDisplayZones,
  isoToTimeInput,
  MS_PER_DAY,
  resolveEndIso,
  todayInTz,
  zonedIso,
  type TripEvent,
  type ZoneEvidence,
} from '@waypoint/shared';
import { ToolProblem } from './tool-problem';

// An assistant says "10:00" and means the clock on the wall there. These turn that into the
// instants the app stores, with the same zone rules its own forms use.

export interface TypedTimes {
  date?: string;
  startTime?: string;
  endTime?: string;
}

type EventInstants = Pick<
  Partial<TripEvent>,
  'date' | 'endDate' | 'startsAt' | 'endsAt' | 'startWindowEnd' | 'endWindowStart'
>;

function assertTimes(startTime: string | undefined, endTime: string | undefined): void {
  if (!endTime) return;
  if (!startTime) throw new ToolProblem('An end time needs a start time.');
  if (startTime === endTime) throw new ToolProblem('The start and end times are the same.');
}

/** Checked before a place is looked up, so a bad time costs nothing. */
export function assertNewTimes({ startTime, endTime }: TypedTimes): void {
  assertTimes(startTime, endTime);
}

export function newEventTimes(
  { date, startTime, endTime }: TypedTimes & { date: string },
  placeId: string | undefined,
  evidence: ZoneEvidence,
): Pick<TripEvent, 'startsAt' | 'endsAt'> {
  if (!startTime) return {};
  const zone = authoringZone({ placeId }, { date, time: startTime }, evidence);
  return {
    startsAt: zonedIso(date, startTime, zone),
    ...(endTime && { endsAt: resolveEndIso(date, startTime, endTime, zone) }),
  };
}

/** The times after an edit. What was not mentioned stays: the wall clock when only the day or
 *  the place changes, and the length when only the start does. */
export function changedEventTimes(
  event: TripEvent,
  change: TypedTimes,
  placeId: string | undefined,
  evidence: ZoneEvidence,
): EventInstants {
  const { startsAt, endsAt } = event;
  const date = change.date ?? event.date;
  const daysMoved = Math.round((Date.parse(date) - Date.parse(event.date)) / MS_PER_DAY);
  const days: EventInstants = {
    ...(change.date && { date }),
    ...(change.date && event.endDate && { endDate: addDays(event.endDate, daysMoved) }),
  };

  const zoneWas = eventDisplayZones(event, evidence).start;
  const startTime = change.startTime ?? (startsAt && isoToTimeInput(startsAt, zoneWas));
  assertTimes(startTime, change.endTime);
  if (!startTime) return days;

  // A plan after midnight can sit on the evening before, so the start's own day is what moves.
  const startDay =
    change.startTime || !startsAt
      ? date
      : addDays(todayInTz(zoneWas, new Date(startsAt)), daysMoved);
  const zone =
    event.displayTimezone ??
    authoringZone({ placeId }, { date: startDay, time: startTime }, evidence);
  const start = zonedIso(startDay, startTime, zone);
  const shifted = (iso: string) =>
    new Date(Date.parse(iso) + Date.parse(start) - Date.parse(startsAt!)).toISOString();

  return {
    ...days,
    startsAt: start,
    ...(change.endTime
      ? { endsAt: resolveEndIso(startDay, startTime, change.endTime, zone) }
      : startsAt && endsAt && { endsAt: shifted(endsAt) }),
    ...(startsAt && event.startWindowEnd && { startWindowEnd: shifted(event.startWindowEnd) }),
    ...(startsAt && event.endWindowStart && { endWindowStart: shifted(event.endWindowStart) }),
  };
}
