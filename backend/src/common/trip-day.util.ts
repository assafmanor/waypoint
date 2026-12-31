import { todayInTz } from '@waypoint/shared';

/** Today's date (`YYYY-MM-DD`) where the trip is, or in UTC if its stored timezone is
 *  unusable. */
export function tripToday(timezone: string, now: Date): string {
  try {
    return todayInTz(timezone, now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}
