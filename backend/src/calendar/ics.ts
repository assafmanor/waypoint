import type { CalendarEntry } from './calendar-entries';

/** Google ignores both hints and Apple's reader offers the first as its default. */
const REFRESH_EVERY = 'PT1H';
const LINE_OCTETS = 75;

/**
 * A trip as an iCalendar file (RFC 5545).
 *
 * **Times are UTC instants, not `TZID`.** A `TZID` obliges the file to carry that zone's whole
 * rule table, and every reader shows its own phone's time anyway; the entry's note says the time
 * on the ground.
 */
export function renderCalendar(name: string, entries: CalendarEntry[]): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Travelive//Trip//HE',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `NAME:${text(name)}`,
    `X-WR-CALNAME:${text(name)}`,
    `REFRESH-INTERVAL;VALUE=DURATION:${REFRESH_EVERY}`,
    `X-PUBLISHED-TTL:${REFRESH_EVERY}`,
    ...entries.flatMap(renderEntry),
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

function renderEntry(entry: CalendarEntry): string[] {
  return [
    'BEGIN:VEVENT',
    // Stable per plan: this is how a reader knows a moved dinner from a new one.
    `UID:${entry.eventId}@travelive.app`,
    `DTSTAMP:${instant(entry.updatedAt)}`,
    `LAST-MODIFIED:${instant(entry.updatedAt)}`,
    ...(entry.allDay
      ? [
          `DTSTART;VALUE=DATE:${day(entry.startDate)}`,
          `DTEND;VALUE=DATE:${day(entry.endDate)}`,
          // Staying at a hotel does not make you busy.
          'TRANSP:TRANSPARENT',
        ]
      : [`DTSTART:${instant(entry.start)}`, ...(entry.end ? [`DTEND:${instant(entry.end)}`] : [])]),
    `SUMMARY:${text(entry.title)}`,
    ...(entry.location ? [`LOCATION:${text(entry.location)}`] : []),
    ...(entry.note ? [`DESCRIPTION:${text(entry.note)}`] : []),
    'END:VEVENT',
  ];
}

const day = (date: string): string => date.replaceAll('-', '');

const instant = (at: Date): string =>
  at
    .toISOString()
    .replace(/\.\d{3}/, '')
    .replace(/[-:]/g, '');

/** A raw line break would let a title write lines of its own into the file. */
const text = (value: string): string =>
  value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');

/** Lines are limited in BYTES, and a Hebrew letter is two, so it splits between characters. */
function fold(line: string): string {
  let out = '';
  let used = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (used + size > LINE_OCTETS) {
      out += '\r\n ';
      used = 1;
    }
    out += char;
    used += size;
  }
  return out;
}
