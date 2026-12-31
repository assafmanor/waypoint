// Trip-timezone formatting + client-side "now" derivation.
// "Now" is never stored (ADR-0018) — it's computed from event startsAt/endsAt vs the clock.
import {
  EVENT_KIND,
  EVENT_STATUS,
  eventEndBoundary,
  eventMidSpan,
  typicalMinutesFor,
  type TripEvent,
} from '@waypoint/shared';
import {
  APP_LOCALE,
  COUNTDOWN_MONTHS_THRESHOLD,
  DAY_NOON,
  DAY_WINDOW,
  DAYS_PER_MONTH,
  DOT_SEPARATOR,
  MINUTES_PER_HOUR,
  MINUTES_PER_DAY,
  MS_PER_DAY,
  MS_PER_MINUTE,
} from '../constants';
import { dayCount, dayPhrase, monthCount } from './hebrew';
import { ltrIsolate, measure } from './bidi';

/** "Today" in a specific timezone as YYYY-MM-DD — the trip's own calendar day,
 *  not the browser's (mirrors backend/prisma/seed.mjs's todayInTz). `at` is
 *  required (no `new Date()` default, ADR-0026): callers must source it from
 *  `useClock()`/`getNow()` so dev time-travel stays authoritative everywhere. */
/** **A wall clock, as minutes since midnight, and back.** The pair every surface that does
 *  arithmetic on an `HH:MM` needs.
 *
 *  It lived twice: `ui/primitives/TimeField` exported it (so `lib/gaps.ts` could not reach it
 *  without a lib→ui import) and `lib/gaps.ts` kept a private, character-identical copy of
 *  `toHHMM`. Consolidated here when a third caller wanted both (ADR-0161 §5's create block) —
 *  a wall clock is time, and this is where time lives. */
const pad = (n: number) => String(n).padStart(2, '0');
export const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const toHHMM = (min: number) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

// `todayInTz` moved to `@waypoint/shared`'s `zones.ts` (ADR-0197 §5, phase 2) — the zone
// model needs it and the server now reads that model. Re-exported here because 14 files
// import it from `lib/time`, and one definition with a familiar path beats a second copy:
// two implementations of "which calendar day is this, over there" is precisely how a
// notification comes to fire on a different day than the row it is about.
// Imported for this file's own use (three call sites below) as well as re-exported.
import {
  addDays,
  todayInTz,
  tripDates,
  tripRangeShape,
  zoneOffsetMinutes,
  zonedIso,
} from '@waypoint/shared';

// `addDays`, `tripDates` and `zonedIso` moved to `@waypoint/shared`'s `trip-dates.ts` with
// `computeReadiness` (ADR-0198 phase C) — the server derives the same readiness the card
// shows, and it needs all three. Re-exported for the same reason `todayInTz` is: 22 files
// import them from here.
//
// **`zoneOffsetMinutes` joined them on 2026-09-03**, and unlike the others nothing in this
// file reads it — it is here for the four files that import it from `lib/time`. It was
// defined here over `zoneOffsetAt`, whose own docblock had been naming that arrangement; the
// server had meanwhile grown a private second copy, and the day-consensus derivation promoted
// the same day needs a third. One probe, three readers.
export { addDays, todayInTz, tripDates, zoneOffsetMinutes, zonedIso };

/** Clamp a YYYY-MM-DD date string into [min, max] — lexical compare is valid
 *  since ISO date strings sort chronologically. */
export function clampDate(date: string, min: string, max: string): string {
  return date < min ? min : date > max ? max : date;
}

const monthAbbrev = new Intl.DateTimeFormat(APP_LOCALE, { month: 'short', timeZone: 'UTC' });

/** Month label for a day-strip pill: shown only on the first pill (no
 *  `prevDate`) and the first pill after a month rollover — null otherwise. */
export function monthLabelFor(date: string, prevDate: string | undefined): string | null {
  if (prevDate && date.slice(0, 7) === prevDate.slice(0, 7)) return null;
  return monthAbbrev.format(new Date(`${date}T00:00:00Z`));
}

const weekdayNarrow = new Intl.DateTimeFormat(APP_LOCALE, { weekday: 'narrow', timeZone: 'UTC' });

/** The day strip's one-letter weekday. Read in **UTC**, like every other calendar-date
 *  helper here: the strip's own formatter was pinned to the trip zone yet handed a
 *  `T00:00:00Z` instant, so for a trip zone west of UTC every pill named the day before. */
export function weekdayLetter(date: string): string {
  return weekdayNarrow.format(new Date(`${date}T00:00:00Z`));
}

/**
 * **The day of the month, two digits** — the numeral the day head stamps (ADR-0219 §2).
 *
 * Sliced out of `YYYY-MM-DD` without building a `Date`, so a browser in any zone reads the
 * same day the string names: parsing it as a date would shift the label across the date line.
 * The reader's own head reads this too, which is what keeps the app's `13` and the reader's
 * `13` the same two characters.
 */
export function dayOfMonth(date: string): string {
  return date.slice(8, 10);
}

/** A trip day's full weekday name, in the trip's own zone — read at that day's **noon**,
 *  so no offset can push the name onto a neighbouring day. Both day surfaces (Trip and
 *  Plan) read this one; they held a byte-identical formatter each. */
export function weekdayName(date: string, timeZone: string): string {
  return new Intl.DateTimeFormat(APP_LOCALE, { weekday: 'long', timeZone }).format(
    new Date(zonedIso(date, DAY_NOON, timeZone)),
  );
}

// ── Trip date-range display ──────────────────────────────────────────────────
// One helper for every "start–end" trip-range surface, replacing four drifted
// copies (AllTrips' Intl numeric, PlanHome's prose formatDateRange, JoinTrip's
// raw-slice ddmm, TripSettings' raw ISO). Trip start/end are calendar-only
// YYYY-MM-DD (no time, no zone), so they're read in UTC — never the trip/device
// zone. Two styles: `numeric` (DD.MM–DD.MM) for dense meta rows, tickets, and
// the settings record; `prose` (localized Hebrew month names) for the trip
// record and hero surfaces.
export type TripDateStyle = 'numeric' | 'prose';

const tripDateNumeric = new Intl.DateTimeFormat(APP_LOCALE, {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
});
const tripDateDay = new Intl.DateTimeFormat(APP_LOCALE, { day: 'numeric', timeZone: 'UTC' });
const tripDateDayMonth = new Intl.DateTimeFormat(APP_LOCALE, {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const tripDateDayMonthYear = new Intl.DateTimeFormat(APP_LOCALE, {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const dateNumericYear = new Intl.DateTimeFormat(APP_LOCALE, {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
});

const EN_DASH = '–';

/** Prose range with month names, never repeating a shared month/year (ADR-0028
 *  RTL copy). `withYear` places the year once, at the end, when both ends share
 *  it — and on both ends only when the range crosses a year:
 *    same day               → "11 בספטמבר 2026"
 *    same month + year      → "11–22 בספטמבר 2026"
 *    different month, 1 year → "27 בספטמבר – 3 באוקטובר 2026"
 *    different years        → "27 בדצמבר 2026 – 3 בינואר 2027"
 *  Without `withYear`, the same shape drops every year (hero surfaces). */
function proseTripRange(startDate: string, endDate: string, withYear: boolean): string {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const dayMonthEnd = withYear ? tripDateDayMonthYear : tripDateDayMonth;

  // The four cases are `tripRangeShape`'s now, not this function's (ADR-0220 §4): the link
  // preview composes the same range in Nest, where a crawler that runs no JS is the reader,
  // and two copies of this branching is how the invite ticket and the preview that
  // advertised it come to disagree about one trip. The WORDS stay here — product formatting
  // and the ambient locale are the consumer's, per `packages/shared/CLAUDE.md`.
  switch (tripRangeShape(startDate, endDate)) {
    case 'same-day':
      return dayMonthEnd.format(start);
    case 'same-month': {
      // **The one shape with a neutral between two numbers**, and so the one that reversed
      // in RTL prose (ADR-0221 §5; the owner's own screenshot read `22–11 בספטמבר`). The
      // isolate goes around the numeric island alone — never the sentence holding it, which
      // is how ADR-0220's preview flipped a cross-month range the other way.
      const range = ltrIsolate(`${tripDateDay.format(start)}${EN_DASH}${tripDateDay.format(end)}`);
      return dayMonthEnd.format(end).replace(/^\d+/, range);
    }
    case 'same-year':
      return `${tripDateDayMonth.format(start)} ${EN_DASH} ${dayMonthEnd.format(end)}`;
    case 'cross-year':
      // Name the year on both ends so neither is ambiguous — but only when years are shown
      // at all; the no-year hero mode stays year-free.
      return `${(withYear ? tripDateDayMonthYear : tripDateDayMonth).format(start)} ${EN_DASH} ${dayMonthEnd.format(end)}`;
  }
}

/** Formats a trip's calendar date range for display. `numeric` is the compact
 *  DD.MM–DD.MM used in dense meta rows/tickets (with `withYear` appending the
 *  year via the app separator); `prose` is the localized month-name range used
 *  by the trip-settings record and hero surfaces (year rules in
 *  {@link proseTripRange}). Trip dates are calendar-only, so they're read in
 *  UTC — never the trip/device zone. */
export function formatTripDates(
  startDate: string,
  endDate: string,
  { style = 'numeric', withYear = false }: { style?: TripDateStyle; withYear?: boolean } = {},
): string {
  if (style === 'prose') return proseTripRange(startDate, endDate, withYear);
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const range = `${tripDateNumeric.format(start)}${EN_DASH}${tripDateNumeric.format(end)}`;
  return withYear ? `${range} ${DOT_SEPARATOR} ${end.getUTCFullYear()}` : range;
}

/** A day+month date in the SAME numeric format trip dates use (`14.03`) — zero-padded
 *  and dot-separated, off the one `he-IL` formatter, so a second surface can't invent
 *  its own shape. The member surface's joined date is the second caller (ADR-0133 §9).
 *
 *  Formatted in UTC like every other date here: these are calendar dates, not
 *  instants to localise. */
export function formatDayMonth(iso: string): string {
  return tripDateNumeric.format(new Date(iso));
}

/** A whole calendar date, day-first with the year (`09.08.2026`) — the same numeric
 *  shape as the range above, one rung longer. It is what a **date input** reads as,
 *  and the reason it is ours to render: a native `<input type="date">` is formatted by
 *  the platform, not by the page, so on an en-US phone the app's own field said
 *  `08/09/2026` while every other date on the screen said `09.08` (ADR-0176). */
export function formatDayMonthYear(date: string): string {
  return dateNumericYear.format(new Date(`${date}T00:00:00Z`));
}

const dayDateShort = new Intl.DateTimeFormat(APP_LOCALE, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});

/** A calendar date as a named day (`יום ו׳, 11 בספט׳`) — what an **untimed** row shows
 *  where a timed one shows {@link formatDayTime}. UTC-anchored, because a calendar date
 *  carries no zone: reading it in a zone behind UTC would name the day before. Three
 *  detail rows rendered the raw `2026-09-11` here. */
export function formatDayDate(date: string): string {
  return dayDateShort.format(new Date(`${date}T00:00:00Z`));
}

const dayDateLong = new Intl.DateTimeFormat(APP_LOCALE, {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

/** {@link formatDayDate} with the month spelled out (`יום ג׳, 6 באפריל`), for text that
 *  leaves the app, where an abbreviation has no row width to save. */
export function formatDayDateLong(date: string): string {
  return dayDateLong.format(new Date(`${date}T00:00:00Z`));
}

/** An instant as its named day plus its clock (`יום ו׳, 11 בספט׳ · 14:30`), in `timeZone`.
 *  Lived in `ui/BookingDetail` — a formatter, in a component, that a second component
 *  imported from the first.
 *
 *  **`endClock` makes it a window** (`… · 14:30–16:00`), and it is a parameter here rather
 *  than a caller's own `` `${a}–${b}` `` because that concatenation is the bug: two clocks
 *  either side of a dash in an RTL flow are two numeric islands, and the layout puts the
 *  SECOND one first — so the event sheet read `19:30–18:30` for a 90-minute event (owner,
 *  2026-08-21), the exact reversal {@link clockRange} was extracted to end, on the one call
 *  site that had concatenated instead of calling it. Already FORMATTED, because an end can be
 *  read in a different zone from its start (a flight's arrival). */
export function formatDayTime(iso: string, timeZone: string, endClock?: string | null): string {
  const day = new Intl.DateTimeFormat(APP_LOCALE, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone,
  }).format(new Date(iso));
  return `${day} ${DOT_SEPARATOR} ${clockRange(formatTime(iso, timeZone), endClock)}`;
}

/** Wall-clock parts for an instant, rendered in a specific IANA timezone. */
export function tzParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return {
    year: +get('year'),
    month: +get('month'),
    day: +get('day'),
    hour: +get('hour'),
    minute: +get('minute'),
    weekday: get('weekday'),
  };
}

/** HH:MM in the trip timezone, for a Date or an ISO instant. */
export function formatTime(at: Date | string, timeZone: string) {
  const d = typeof at === 'string' ? new Date(at) : at;
  return new Intl.DateTimeFormat(APP_LOCALE, {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
}

/**
 * **A clock range as one LTR island**: `15:00–18:00`, and it stays in that order inside
 * Hebrew copy (ADR-0118).
 *
 * The isolate is the whole point. Two `HH:MM` runs either side of a dash in an RTL flow are
 * two separate numeric islands, so the layout puts the SECOND one first and the sheet's
 * header read `18:00–15:00` — a range that means nothing, on the one surface whose header is
 * the slot. Two call sites already isolated the pair by hand and a third did not; this is
 * that derivation, once.
 *
 * `end` is optional because a start-only event is the common builder shape.
 */
export function clockRange(start: string, end?: string | null): string {
  return ltrIsolate(end ? `${start}${EN_DASH}${end}` : start);
}

export interface NowNext {
  /** The primary in-progress event (see byPrimaryNow), or undefined in a gap. */
  now?: TripEvent;
  /** The primary of the next upcoming (concurrent) start, or undefined at day's end. */
  next?: TripEvent;
  /** Every event in progress right now, primary-first — the board's "ועוד N" set. */
  nowAll: TripEvent[];
  /** Every event sharing the earliest upcoming start, primary-first. */
  nextAll: TripEvent[];
}

/** An event's end for now-window purposes: its own `endsAt`, or — since `EventForm`'s end
 *  time is optional — its category's typical duration past its start (`typicalMinutesFor`,
 *  the same fallback `lib/gaps.ts` gives a start-only block), so a start-only event gets a
 *  real window to read as "now" in rather than a permanently zero-length one. Ripple stays
 *  keyed on the event's actual `endsAt` (`computeRippleSuggestion`, backend
 *  `events.service.ts`) — a suggested shift is not a fact this derivation should invent. */
function nowEndOf(event: Pick<TripEvent, 'startsAt' | 'endsAt' | 'category'>): number {
  const start = Date.parse(event.startsAt!);
  return event.endsAt
    ? Date.parse(event.endsAt)
    : start + typicalMinutesFor(event.category) * MS_PER_MINUTE;
}

/**
 * **The one order for the members of a cluster** (ADR-0225 §1) — hard first (the anchor,
 * ADR-0011), then start, then the user's own `sortOrder`, then `createdAt`, then `id`.
 *
 * It exists because four consumers of ADR-0041's cluster each broke the tie their own way:
 * `buildTimeTree` by storage order, `buildDayStopSequence` alphabetically, `byPrimaryNow` by
 * storage order and `nextDestination` by first-in-array. Every new event carries
 * `sortOrder: 0`, so on a real day the TAIL was the whole decision — and the map numbered one
 * waterfall first while the day listed the other. `createdAt` is the tail because "the one you
 * added first" is an order a person can reconstruct; alphabetical over mixed Hebrew and Latin
 * names is not, and storage order is not promised to agree between two devices.
 */
export function byPeer(a: TripEvent, b: TripEvent): number {
  const hard = (e: TripEvent) => (e.kind === EVENT_KIND.HARD ? 0 : 1);
  if (hard(a) !== hard(b)) return hard(a) - hard(b);
  const startOf = (e: TripEvent) => (e.startsAt ? Date.parse(e.startsAt) : 0);
  if (startOf(a) !== startOf(b)) return startOf(a) - startOf(b);
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const created = (e: TripEvent) => e.createdAt ?? '';
  if (created(a) !== created(b)) return created(a) < created(b) ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** **The peer a stop is entered through** — the one that starts first, ties by `byPeer`
 *  (ADR-0225 §5). The day's journey row measures INTO it, the map's route arrives at it and
 *  the hero's leg is timed to it; it is the first card under the brace. */
export function peerEntry(peers: readonly TripEvent[]): TripEvent {
  return [...peers].sort(
    (a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!) || byPeer(a, b),
  )[0]!;
}

/** **The peer a stop is left from** — the one that ends last, ties by `byPeer` reversed, so
 *  that with equal spans the entry and the exit are two different peers and the brace reads
 *  top to bottom the way the route runs (ADR-0225 §5). */
export function peerExit(peers: readonly TripEvent[]): TripEvent {
  const endOf = (e: TripEvent) => Date.parse(e.endsAt ?? e.startsAt!);
  return [...peers].sort((a, b) => endOf(b) - endOf(a) || byPeer(b, a))[0]!;
}

/**
 * **Everything that shares a stop with `seed`** — the overlap-connected component around it,
 * over `pool`'s timed events, in `byPeer` order (ADR-0225 §7). The same overlap rule
 * `buildTimeTree` clusters with (`spansOverlap`: touching is not overlap), so the hero's
 * `nextAll` and the day's brace cannot disagree about who is in the stop.
 *
 * **A HELD SPAN IS NEVER A PEER** (ADR-0227 §A), and without that this claimed the opposite of
 * what ADR-0041 decided. `spansOverlap` is true of CONTAINMENT too, so a stay running
 * ⁦16:00⁩ → ⁦11:00⁩ the next morning pulled the supermarket run, the aurora and two of tomorrow's
 * stops into the check-in's stop — measured, five members — and the board printed
 * `בו-זמנית · ועוד 4` about four things that happen INSIDE the stay rather than beside it.
 * ADR-0041's forest has always said containment is a nest and partial overlap is a cluster;
 * `buildTimeTree` still says it, and `DayView` drops ambient stays before even asking, so the
 * paragraph above was false the day it was written.
 *
 * **The discriminator is `midSpan.kind`, not containment**, and that is a measurement rather
 * than a preference: `spanContains` needs only ONE strict edge, so excluding containment
 * breaks `08:30–10:00` beside `08:30–09:30` — two waterfalls that start together and ARE one
 * stop (`groups nextAll by the earliest upcoming start`, which went red when it was tried).
 * A held span is a resource you are holding, whose ends matter and whose middle is passive
 * (ADR-0063), so nothing that happens while you hold it is happening *with* it. It therefore
 * neither joins another stop nor drags anything into its own.
 */
export function clusterAround(seed: TripEvent, pool: readonly TripEvent[]): TripEvent[] {
  const held = (e: TripEvent) => eventMidSpan(e)?.kind === 'held';
  if (held(seed)) return [seed];
  const timed = pool.filter((e) => e.startsAt && !held(e));
  const members = new Set<TripEvent>([seed]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const e of timed) {
      if (members.has(e)) continue;
      if ([...members].some((m) => spansOverlap(spanOf(m), spanOf(e)))) {
        members.add(e);
        grew = true;
      }
    }
  }
  return [...members].sort(byPeer);
}

/** Orders concurrent events so the "loudest" is first: a hard commitment beats a
 *  soft plan; then the one ending soonest (most urgent to leave); then the
 *  earliest start; then `byPeer`'s tail (ADR-0225 §1). Drives which event owns the board hero. */
function byPrimaryNow(a: TripEvent, b: TripEvent): number {
  const hard = (e: TripEvent) => (e.kind === EVENT_KIND.HARD ? 0 : 1);
  if (hard(a) !== hard(b)) return hard(a) - hard(b);
  if (nowEndOf(a) !== nowEndOf(b)) return nowEndOf(a) - nowEndOf(b);
  const startOf = (e: TripEvent) => Date.parse(e.startsAt!);
  if (startOf(a) !== startOf(b)) return startOf(a) - startOf(b);
  return byPeer(a, b);
}

/** The events in progress (start ≤ now < end) and the next upcoming ones. Returns
 *  the full concurrent sets (nowAll/nextAll) plus their primaries (now/next) so
 *  the board can show one hero + its peers. Derived from the clock, never stored
 *  (ADR-0018).
 *
 *  **`nextAll` is the STOP, not the instant** (ADR-0225 §7). It used to be "everything sharing
 *  the earliest upcoming start", while ADR-0041's brace is "everything that overlaps" — so for
 *  `08:30–10:00` beside `09:00–10:30` the day braced the pair and the lifted hero printed the
 *  second as `אחר כך`. It is now the overlap-connected cluster around the earliest upcoming
 *  start (`clusterAround`, the tree's own rule), primary-first. */
export function deriveNow(events: TripEvent[], at: Date): NowNext {
  const t = at.getTime();
  const timed = events.filter((e) => e.startsAt && e.status === EVENT_STATUS.PLANNED);
  const nowAll = timed
    .filter((e) => {
      const start = Date.parse(e.startsAt!);
      return start <= t && t < nowEndOf(e);
    })
    .sort(byPrimaryNow);
  const future = timed
    .filter((e) => Date.parse(e.startsAt!) > t)
    .sort((a, b) => Date.parse(a.startsAt!) - Date.parse(b.startsAt!) || byPeer(a, b));
  const nextAll = future.length ? clusterAround(future[0]!, future).sort(byPrimaryNow) : [];
  return { now: nowAll[0], next: nextAll[0], nowAll, nextAll };
}

/** The day-view lifecycle phase of an event, derived from the clock (ADR-0027 /
 *  ADR-0043) — never stored. A human-set status wins (done/skipped); otherwise a
 *  planned event is placed against `at`: before its start (`upcoming`), within
 *  its span (`now`), or after its end (`passed`). An untimed planned event has no
 *  span to place, so it reads `upcoming` (neutral). Mirrors deriveNow's
 *  start ≤ at < end window, so the now-line and the board agree on "now". */
export type EventPhase = 'upcoming' | 'now' | 'passed' | 'done' | 'skipped';

export function eventPhase(event: TripEvent, at: Date): EventPhase {
  if (event.status === EVENT_STATUS.DONE) return 'done';
  if (event.status === EVENT_STATUS.SKIPPED) return 'skipped';
  if (!event.startsAt) return 'upcoming';
  const t = at.getTime();
  const start = Date.parse(event.startsAt);
  if (t < start) return 'upcoming';
  if (t < nowEndOf(event)) return 'now';
  return 'passed';
}

/** Whether an event's occupancy is behind you at `at`, in the trip timezone —
 *  the single trip-wide "is this past?" rule (ADR-0049), used to file bookings
 *  under the Index's past-bookings list. Resolves the shared, type-agnostic
 *  `eventEndBoundary`: an instant boundary crosses on the clock (a flight is past
 *  once it lands, a hotel once its check-out passes), a day boundary only once its
 *  day is strictly before today (an untimed booking lingers till midnight, a
 *  mid-stay hotel never drops early). Distinct from `eventPhase`'s `passed`, which
 *  is single-day-scoped (start ≤ at < end within one day) for the now-line; this
 *  one spans the whole trip and honours multi-day `endDate`. */
export function isEventPast(
  event: Pick<TripEvent, 'date' | 'endDate' | 'startsAt' | 'endsAt'>,
  at: Date,
  timeZone: string,
): boolean {
  const boundary = eventEndBoundary(event);
  return boundary.kind === 'instant'
    ? boundary.at < at.getTime()
    : boundary.date < todayInTz(timeZone, at);
}

/** Whole minutes until an instant (floored at 0). */
export function minutesUntil(iso: string, at: Date): number {
  return Math.max(0, Math.round((new Date(iso).getTime() - at.getTime()) / 60000));
}

export interface Countdown {
  value: string;
  unit: string;
}

/** Formats a minute count for the "time to next event" board widget — the
 *  next event isn't always today (deriveNow looks across the whole trip), so
 *  a raw minute count can run into the thousands. Steps up to H:MM hours past
 *  an hour, then a Hebrew day count (dayCount's dual/plural forms) past a day. */
export function formatCountdown(totalMinutes: number): Countdown {
  if (totalMinutes < MINUTES_PER_HOUR) {
    return { value: String(totalMinutes), unit: totalMinutes === 1 ? 'דקה' : 'דקות' };
  }
  if (totalMinutes < MINUTES_PER_DAY) {
    const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
    const minutes = totalMinutes % MINUTES_PER_HOUR;
    return { value: `${hours}:${String(minutes).padStart(2, '0')}`, unit: 'שעות' };
  }
  return dayCount(Math.floor(totalMinutes / MINUTES_PER_DAY));
}

/** Calendar-relative day phrasing (ADR-0085): a whole-day offset from today
 *  (target − today) as a standalone label — the Index booking rows read this so
 *  "when is this?" answers relative to now, not as a trip day-number. Near days
 *  get their own Hebrew words in both directions (מחר/מחרתיים, אתמול/שלשום);
 *  farther out counts up ("עוד N ימים" / "לפני N ימים", dual/plural via dayPhrase). */
export function relativeDay(delta: number): string {
  if (delta === 0) return 'היום';
  if (delta === 1) return 'מחר';
  if (delta === 2) return 'מחרתיים';
  if (delta === -1) return 'אתמול';
  if (delta === -2) return 'שלשום';
  return delta > 0 ? `עוד ${dayPhrase(delta)}` : `לפני ${dayPhrase(-delta)}`;
}

/**
 * **Whole calendar days between two `YYYY-MM-DD`**, UTC-anchored so DST never shifts a
 * count (a calendar date carries no zone).
 *
 * One line, and it had been written five times in four spellings — `dayDiff` in
 * `booking-timing` and again in `journey-legs`, `dayCount` in `glance`,
 * `calendarDaysBetween` in `mode`, and inline in `relativeDayLabel` just below. Named here
 * on the way past because the sixth caller was about to be a sixth copy (CLAUDE.md rule 8).
 */
export const calendarDaysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY);

/** {@link relativeDay} for a calendar date against today — the form every surface
 *  actually wants. Both are trip-local `YYYY-MM-DD`, so the diff is whole-day and
 *  DST-safe (a calendar date carries no zone). Read by the Index booking rows and
 *  the Map row's meta when its list spans more than one day. */
export function relativeDayLabel(date: string, today: string): string {
  return relativeDay(calendarDaysBetween(today, date));
}

/**
 * **Where a calendar day sits relative to today**, and the one comparison three surfaces were
 * making in two spellings (ADR-0213's eleventh amendment §7).
 *
 * `DayView` declared this union privately and computed it inline; `DayStrip`'s `pillClass`
 * computed the same thing again with `date === today ? … : date < today ? …`; the public
 * shared reader is the third host. Two half-built copies of one comparison is exactly what
 * root rule 8 / ADR-0096 is about, so it lives here beside {@link relativeDayLabel} — which
 * asks the same question and answers it in words.
 */
export const DAY_PHASE = {
  PAST: 'past',
  TODAY: 'today',
  FUTURE: 'future',
} as const;
export type DayPhase = (typeof DAY_PHASE)[keyof typeof DAY_PHASE];

/**
 * {@link DAY_PHASE} for a date against today. Both are trip-local `YYYY-MM-DD`, so this is a
 * string comparison and no zone re-reads the day — the caller owns which zone `today` came
 * from (`todayInTz`), which is the whole reason this takes it rather than reading a clock.
 *
 * `endDate` is for a row that covers MORE THAN ONE calendar day — the shared reader's card for
 * a journey that leaves at 02:00 and lands the next afternoon (`SharedDay.endDate`). Such a
 * card is **today while either of its days is today**, and past only once both are behind,
 * which is why the span is a parameter and not something a caller can approximate by
 * comparing ordinals.
 */
export function dayPhase(date: string, today: string, endDate?: string): DayPhase {
  if ((endDate ?? date) < today) return DAY_PHASE.PAST;
  return date <= today ? DAY_PHASE.TODAY : DAY_PHASE.FUTURE;
}

/** **Which day of the trip a date is** (1-based, `startDate` = day 1). Trip-local
 *  calendar arithmetic on UTC midnights, so no timezone re-reads the day. Five
 *  surfaces had hand-rolled this same line (the header anchor, Plan Home, the two
 *  day-view headings, the automatic-task checks); it is one function now, and
 *  {@link dayLabel} is its sixth reader.  */
export function tripDayNumber(date: string, startDate: string): number {
  return (
    Math.round(
      (Date.parse(`${date}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / MS_PER_DAY,
    ) + 1
  );
}

/** Everything naming a day needs: the trip's window, and the clock read against it.
 *  Shaped to take the `Trip` itself so a surface holding one passes `{ trip, today }`. */
export interface DayNaming {
  trip: { startDate: string; endDate: string };
  /** Trip-local today. Inside the trip's window the trip is live — the same window
   *  test as `tripPhase`, inlined because `lib/mode.ts` reads this file. */
  today: string;
  /** What "מחר" counts from while the trip is live; defaults to `today`. The day
   *  surfaces name days against the day ON SCREEN, so an idea's "tomorrow" is the
   *  day after the one being built, not the day after now (ADR-0151). Off-trip the
   *  anchor is irrelevant — a day number is not measured from anything. */
  anchor?: string;
}

/** **How a day is named on a row** — the one vocabulary every "when is this?" surface
 *  reads, replacing the bare {@link relativeDayLabel} at all six of its call sites.
 *
 *  ADR-0085 made this relative ("מחר", "עוד 3 ימים") because that is the question a
 *  traveller ON THE GROUND asks. Off the ground it is the wrong question, and provably
 *  so: before departure every date's distance from today is its trip-day number plus
 *  the days-until-departure, one constant the screen never states. So a pre-trip index
 *  read `עוד 13 ימים` / `עוד 14` / `עוד 15` down seven consecutive rows — the day
 *  numbers 2, 3, 4, re-encoded so you cannot use them (owner, 2026-08-29). Once the
 *  trip is live that constant is zero and relative wins again, exactly as 0085 says.
 *
 *  So: **inside the trip's window, relative; outside it, the day number.** A finished
 *  trip is named the same way for the same reason — "לפני 47 ימים" places a booking
 *  against a today that has nothing to do with the trip.
 *
 *  A date outside `[start, end]` has no day number and falls back to relative — a prep
 *  task due next week is genuinely "עוד 8 ימים", not a day of a trip it precedes. */
export function dayLabel(date: string, { trip, today, anchor }: DayNaming): string {
  const live = today >= trip.startDate && today <= trip.endDate;
  if (live || date < trip.startDate || date > trip.endDate) {
    return relativeDayLabel(date, anchor ?? today);
  }
  return `יום ${tripDayNumber(date, trip.startDate)}`;
}

/** Forward countdown to a future date, split for display (ADR-0085): the board
 *  hero's next-event countdown, the trip-list "בעוד" chip, the header
 *  "יוצאים בעוד", the join ticket, the Plan departure count all read this. The
 *  next calendar day is "מחר", the one after "מחרתיים" — standalone words that
 *  drop the "בעוד" connective (there is no "בעוד מחר"); from three days up it's a
 *  count with the connective, rounding to months past COUNTDOWN_MONTHS_THRESHOLD.
 *  `value`/`unit` keep the numeral separable for the surfaces that style it LTR;
 *  `prefix` is the connective to render before the count (empty for the words). */
export function countdownParts(days: number): { value: string; unit: string; prefix: string } {
  if (days <= 0) return { value: '', unit: 'היום', prefix: '' };
  if (days === 1) return { value: '', unit: 'מחר', prefix: '' };
  if (days === 2) return { value: '', unit: 'מחרתיים', prefix: '' };
  const months = days / DAYS_PER_MONTH;
  const count =
    months > COUNTDOWN_MONTHS_THRESHOLD ? monthCount(Math.round(months)) : dayCount(days);
  return { ...count, prefix: 'בעוד' };
}

/** The countdownParts split as one plain string ("בעוד 3 ימים" / "מחר") — for the
 *  text-only surfaces (trip-list chip, header) that don't style the numeral. */
export function countdownText(days: number): string {
  const { prefix, value, unit } = countdownParts(days);
  return [prefix, value, unit].filter(Boolean).join(' ');
}

/** 0..1 position of `at` across the active day's waking window, in the trip timezone. */
export function dayProgress(
  at: Date,
  timeZone: string,
  startHour = DAY_WINDOW.START_HOUR,
  endHour = DAY_WINDOW.END_HOUR,
): number {
  const { hour, minute } = tzParts(at, timeZone);
  const cur = hour * 60 + minute;
  const span = endHour * 60 - startHour * 60;
  return Math.min(1, Math.max(0, (cur - startHour * 60) / span));
}

/** Shift an ISO instant by whole minutes, preserving the instant semantics. */
export function shiftIso(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
}

/** A signed inter-zone shift for display (ADR-0107): how far one zone's clock is
 *  from another's, e.g. "+6 ש׳" (Tokyo vs Tel Aviv), "−3 ש׳" (Reykjavik vs Tel
 *  Aviv). A whole-hour shift carries the hours unit; a fractional-offset zone
 *  (India +5:30) reads as H:MM, where the colon already says "hours". Uses the
 *  minus sign (−), never a hyphen, and never an em dash.
 *
 *  The signed number is an LTR island and the unit sits outside it (ADR-0118):
 *  without the isolate the "−" is a neutral character in the RTL flow and lands on
 *  the wrong side of the digits, and without the unit outside it the pill would
 *  read "ש׳ 3−". */
export function formatZoneDelta(minutes: number): string {
  const sign = minutes < 0 ? '−' : '+';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0
    ? measure(`${sign}${h}`, 'ש׳')
    : ltrIsolate(`${sign}${h}:${String(m).padStart(2, '0')}`);
}

/** **Is this a real calendar day?** The precondition every helper here states in prose
 *  and none could check: `zonedIso('', …)` builds `new Date('T12:00:00Z')`, an Invalid
 *  Date whose offset probe throws `RangeError` — in a render path, which is how one
 *  empty date from a platform control blanked the app (field report #38). Callers that
 *  can be handed a date they did not author test it here rather than each inventing a
 *  regex. */
export function isCalendarDay(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`));
}

/** Inverse of the date/time split zonedIso() combines — HH:MM in the trip timezone,
 *  for prefilling a form's time input from an existing event. */
export function isoToTimeInput(iso: string, timeZone: string): string {
  const { hour, minute } = tzParts(new Date(iso), timeZone);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** End instant for a form's start/end HH:MM on `date`: the next calendar day
 *  when the end reads earlier than the start — an overnight event that still
 *  belongs to its start day (ADR-0037). The TimePicker only emits an earlier
 *  end for a valid overnight span, so this needs no cutoff check of its own. */
export function resolveEndIso(date: string, start: string, end: string, timeZone: string): string {
  return zonedIso(end < start ? addDays(date, 1) : date, end, timeZone);
}

/** True when the event's end lands on a later calendar day than its start, in
 *  the trip timezone — the signal for the "＋1 / next day" display marker. */
export function crossesMidnight(startsAt: string, endsAt: string, timeZone: string): boolean {
  return crossesMidnightZoned(startsAt, endsAt, timeZone, timeZone);
}

/** The zone-crossing generalization of {@link crossesMidnight} (ADR-0107 §8):
 *  the start day is read in `startZone` and the end day in `endZone`, so a
 *  TLV→Tokyo flight's "+1" reflects each end's own calendar day. Reduces to
 *  `crossesMidnight` when the two zones are equal. */
export function crossesMidnightZoned(
  startsAt: string,
  endsAt: string,
  startZone: string,
  endZone: string,
): boolean {
  return todayInTz(startZone, new Date(startsAt)) !== todayInTz(endZone, new Date(endsAt));
}

/** Same-day hard event(s) whose span overlaps this soft event's current span.
 *  Two soft events overlapping is expected/unguarded (ADR-0011) — only hard-vs-soft
 *  matters, since a hard event can never move to resolve it.
 *
 *  **A HELD SPAN IS NOT A COLLISION** (ADR-0227's 2026-09-14 amendment, reported against the
 *  deployed build): this is the THIRD implementation of "these two spans collide" and the one
 *  the ADR missed, so at ⁦18:47⁩ a supermarket run of ⁦18:30–20:00⁩ carried
 *  `⚠ חופף ל-The Garage (קשיח) · 16:00` — a warning about the hotel it is being done FROM,
 *  naming a check-in ⁦2h47m⁩ in the past. Same cause as §A: the test below is raw overlap, and
 *  a stay running ⁦16:00⁩ → ⁦11:00⁩ CONTAINS the evening rather than clashing with it.
 *
 *  Two reasons it can never clash, and they are the ADRs' own. ADR-0011 spends this warning on
 *  a double-booking you must fix **in reality** — "a hard event can never move to resolve it" —
 *  and there is nothing to resolve about the bed you are sleeping in. And ADR-0171 makes a held
 *  span's ends `not-before` / `not-after`, which are precisely the times that do NOT pin you:
 *  you check in any time after ⁦16:00⁩, so even the edge is not a clash. A JOURNEY still warns —
 *  its ends are `exact` and you genuinely cannot be at dinner and on the plane.
 *
 *  Note what the ADR's own scope note got wrong: it counted `clusterAround`'s CALLERS (one) and
 *  called the blast radius counted. The question that finds this one is how many functions
 *  implement the NOTION — three, of which `buildTimeTree` is correct by construction because it
 *  resolves containment into parentage before any sibling overlap test runs. */
export function hardConflicts(event: TripEvent, dayEvents: TripEvent[]): TripEvent[] {
  if (event.kind !== EVENT_KIND.SOFT || !event.startsAt || !event.endsAt) return [];
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  return dayEvents.filter((e) => {
    if (e.id === event.id || e.kind !== EVENT_KIND.HARD || !e.startsAt) return false;
    if (eventMidSpan(e)?.kind === 'held') return false;
    const eStart = Date.parse(e.startsAt);
    const eEnd = e.endsAt ? Date.parse(e.endsAt) : eStart;
    return eStart < end && eEnd > start;
  });
}

// ── Concurrency layout: containment forest + per-level clustering (ADR-0041) ──
// Overlapping events aren't a flat list. We build a containment forest — each
// event's parent is the *smallest* event that strictly contains it — then, among
// siblings at every level, group the ones that *partially* overlap into clusters.
// Nesting and clustering compose (a nest can hold a cluster; a cluster member can
// itself be a nest). Pure and clock-independent: the day view renders the tree,
// and callers can flatten it. `end === start` (back-to-back) is not overlap;
// equal spans are cluster peers, never nested under each other.

/** One event plus the laid-out groups of events nested inside it (empty = leaf). */
export interface TimeItem {
  event: TripEvent;
  children: TimeGroup[];
}

/** A sibling-level unit: a lone item, or a cluster of items that overlap in time. */
export type TimeGroup =
  | { kind: 'single'; item: TimeItem }
  | { kind: 'cluster'; startMs: number; endMs: number; items: TimeItem[] };

interface Span {
  start: number;
  end: number;
}

const spanOf = (e: TripEvent): Span => {
  const start = Date.parse(e.startsAt!);
  return { start, end: e.endsAt ? Date.parse(e.endsAt) : start };
};

/** `a` strictly contains `b` — one edge must differ, so equal spans do NOT
 *  contain each other (they become cluster peers instead). */
const spanContains = (a: Span, b: Span): boolean =>
  a.start <= b.start && a.end >= b.end && (a.start < b.start || a.end > b.end);

/** True time overlap; touching (one's end === the other's start) is not overlap. */
const spansOverlap = (a: Span, b: Span): boolean => a.start < b.end && b.start < a.end;

/** Groups the day's timed events into the concurrency forest the day view renders.
 *  Returns the top-level groups (roots), each carrying its nested subtree. */
export function buildTimeTree(
  events: TripEvent[],
  { keepSkipped = false }: { keepSkipped?: boolean } = {},
): TimeGroup[] {
  // Layout includes done events (they still occupy their slot) but not skipped
  // ones (parked on the shelf, ADR-0027) or untimed ones (no span to place).
  const timed = events.filter((e) => e.startsAt && e.status !== EVENT_STATUS.SKIPPED);
  const span = new Map(timed.map((e) => [e.id, spanOf(e)]));
  const duration = (id: string) => span.get(id)!.end - span.get(id)!.start;

  // parent = smallest strict container; ties break on earliest start, then sortOrder.
  const isSmaller = (candidate: TripEvent, best: TripEvent): boolean => {
    const c = span.get(candidate.id)!;
    const b = span.get(best.id)!;
    if (duration(candidate.id) !== duration(best.id))
      return duration(candidate.id) < duration(best.id);
    if (c.start !== b.start) return c.start < b.start;
    return candidate.sortOrder < best.sortOrder;
  };
  const parentId = new Map<string, string | null>();
  for (const e of timed) {
    let best: TripEvent | undefined;
    for (const c of timed) {
      if (c.id === e.id || !spanContains(span.get(c.id)!, span.get(e.id)!)) continue;
      if (!best || isSmaller(c, best)) best = c;
    }
    parentId.set(e.id, best?.id ?? null);
  }

  const childrenOf = new Map<string | null, TripEvent[]>();
  for (const e of timed) {
    const p = parentId.get(e.id) ?? null;
    const arr = childrenOf.get(p);
    if (arr) arr.push(e);
    else childrenOf.set(p, [e]);
  }

  // Lay out one sibling set: cluster the partial overlaps (union-find over the
  // overlap graph), then emit groups in start order. Recurses into each item.
  const layout = (siblings: TripEvent[]): TimeGroup[] => {
    // Start, then `byPeer` (ADR-0225 §1) — the same tail the map's sequence and the hero's
    // primary end in, so two peers with equal spans read in one order on every surface. This
    // ended in `sortOrder` alone, and two events both carrying the default `0` fell through to
    // the order the API happened to return them in.
    const ordered = [...siblings].sort(
      (a, b) => span.get(a.id)!.start - span.get(b.id)!.start || byPeer(a, b),
    );
    const root = ordered.map((_, i) => i);
    const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
    for (let i = 0; i < ordered.length; i++)
      for (let j = i + 1; j < ordered.length; j++)
        if (spansOverlap(span.get(ordered[i].id)!, span.get(ordered[j].id)!))
          root[find(i)] = find(j);

    const toItem = (e: TripEvent): TimeItem => ({
      event: e,
      children: layout(childrenOf.get(e.id) ?? []),
    });

    const groups: TimeGroup[] = [];
    const emitted = new Set<number>();
    for (let i = 0; i < ordered.length; i++) {
      const r = find(i);
      if (emitted.has(r)) continue;
      emitted.add(r);
      const members = ordered.filter((_, j) => find(j) === r);
      if (members.length === 1) {
        groups.push({ kind: 'single', item: toItem(members[0]) });
      } else {
        groups.push({
          kind: 'cluster',
          startMs: Math.min(...members.map((e) => span.get(e.id)!.start)),
          endMs: Math.max(...members.map((e) => span.get(e.id)!.end)),
          items: members.map(toItem),
        });
      }
    }
    return groups;
  };

  const roots = layout(childrenOf.get(null) ?? []);
  if (!keepSkipped) return roots;
  // `keepSkipped` is the finished trip's archive, where what was skipped is part of the record
  // (ADR-0044); without it the row PlanDay kept for exactly that reason was dropped here,
  // before layout (ADR-0240 §5). It sits where it was planned, as a single at the top level —
  // and it takes no part in the nesting or the overlap clusters above, because a thing that
  // did not happen cannot have overlapped anything that did.
  const skipped = events
    .filter((e) => e.startsAt && e.status === EVENT_STATUS.SKIPPED)
    .map((e): TimeGroup => ({ kind: 'single', item: { event: e, children: [] } }));
  const startOf = (g: TimeGroup) =>
    g.kind === 'cluster' ? g.startMs : Date.parse(g.item.event.startsAt!);
  return [...roots, ...skipped].sort((a, b) => startOf(a) - startOf(b));
}

/** An hour of the day as the app's own wall-clock string — `7` → `07:00`. */
export const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')}:00`;

/**
 * **The instants the day's window opens and closes**, on `date`, in `zone` (ADR-0045's
 * 07:00→23:00 window, ADR-0037's dawn boundary).
 *
 * Lifted out of `Home.tsx`, where it was two inline `Date.parse(zonedIso(...))` calls with
 * a private `hourLabel` beside them, when the Map's route needed the SAME dawn instant
 * (root rule 8 — generalise the one-off rather than write a second beside it). The two must
 * agree: the glance draws its rail from this boundary and the day's route decides what
 * belongs to the night before it, so a copy that drifted would put a stop on one side of
 * dawn in one surface and the other side in the other.
 *
 * A wall-clock hour needs a zone, which is why this takes one and the pure `map-pins`
 * derivations take the resolved INSTANT instead.
 */
export function dayWindowMs(date: string, zone: string): { startMs: number; endMs: number } {
  return {
    startMs: Date.parse(zonedIso(date, hourLabel(DAY_WINDOW.START_HOUR), zone)),
    endMs: Date.parse(zonedIso(date, hourLabel(DAY_WINDOW.END_HOUR), zone)),
  };
}
