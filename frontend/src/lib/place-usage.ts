// The per-Place usage index (ADR-0106 §4, ADR-0110 §2): one derivation over the
// snapshot that feeds BOTH the Map filter chips and the pin/badge colour, so
// filter-by-type and colour-by-type stay one vocabulary. It builds on the
// existing linked/unlinked authority in `lib/places.ts` (eventPlaceId) rather
// than re-deriving which place a reference points at.
//
// Union semantics + colour-by-most-committed (ADR-0109 §4): a place appears under
// every facet it matches; each reference carries a commitment weight
// (hard event > soft event > idea), and the most-committed reference wins the
// pin's category + its hard/soft grammar. Written in the same idiom as
// `lib/index-bookings.ts` (a per-category count + a `matches` predicate) over a
// different entity (Place) + enum (EventCategory) + a `maybes` facet — new
// map-specific logic, deliberately not a generalization of the booking helpers
// (ADR-0110 §2, CLAUDE.md rule 8).
import {
  carriesRoute,
  categoryForBookingType,
  EVENT_KIND,
  EVENT_STATUS,
  eventCategorySchema,
  edgeStatusOf,
  isAmbient,
  isExactEdge,
  isMultiDay,
  type Booking,
  type EventCategory,
  type MaybeItem,
  type Place,
  type TripEvent,
} from '@waypoint/shared';
import { eventPlaceId } from './places';
// ADR-0236 §4's hosting rule, read rather than restated: which day of the TRIP a span's end
// is drawn on when its own day is outside the window. The day list already draws the arrival
// there, and a pin on a different day would be the two surfaces disagreeing about one landing.
import { endHostDay, type TransitionRange } from './glance';
import { calendarDaysBetween } from './time';
import { MS_PER_DAY } from '../constants';
import type { TripPhase } from './mode';

/** Commitment weight for the colour-by-most-committed tiebreak (ADR-0109 §4). */
export type PinCommitment = 'hard' | 'soft' | 'idea';
const COMMITMENT_WEIGHT: Record<PinCommitment, number> = { hard: 3, soft: 2, idea: 1 };

/** A day a place is anchored to, with its prominence (ADR-0109 §5 / 0054/0064):
 *  `edge` = arrival/departure day (loud pin/row); `ambient` = a strictly-middle
 *  day of an ambient multi-day stay (a quiet "your base" row, no amber core). */
export interface DayUsage {
  date: string;
  prominence: 'edge' | 'ambient';
  /** The moment this place is due on this day, as an absolute instant — the
   *  earliest of its references' moments here. Absent when nothing anchored to
   *  this day carries a clock (an untimed event, or a strictly-middle stay night).
   *  Absolute, not wall-clock, so a zone-crossing day still orders by the sequence
   *  you actually live it (ADR-0107). */
  at?: number;
  /** When this place stops being current — the LATEST end among its references
   *  here, so a place stays live while anything there still is. Mirrors
   *  `eventPhase`'s boundary (`endsAt ?? startsAt`), which is why a 13:00-18:00
   *  event is not "behind you" at 14:00 and a stay is not behind you mid-stay. */
  until?: number;
  /** The day's manual order, for the tie the clock can't break — the same
   *  `sortOrder` fallback `buildTimeTree` uses (ADR-0043). */
  sortOrder?: number;
  /** The event whose moment this is — the one that owns `at` when several land on
   *  the same date. The screen resolves what to say about it (and which zone to say
   *  it in); this only points, so the derivation stays clock- and zone-free. */
  eventId?: string;
  /** Which end of that event this day sits at: a departure/check-in (`start`) or an
   *  arrival/check-out (`end`). Undefined mid-span, where neither happens. */
  edge?: 'start' | 'end';
  /** What a human said happened here, across ALL of this day's references
   *  (ADR-0117 §1): `done` if any of them is marked done — you were there — else
   *  `skipped` if any is skipped, else absent (nobody settled it). A stored fact,
   *  not a clock read, so the derivation stays clock-free. */
  outcome?: 'done' | 'skipped';
  /** Every reference here is settled (done or skipped), so the day is handled
   *  whatever the clock says (ADR-0117 §2). Distinct from `outcome`: a day with one
   *  done and one still-planned event has an outcome but is not settled. */
  settled?: boolean;
  /** **EVERY reference on this day, earliest first** — the list the merge used to throw
   *  away (2026-08-06).
   *
   *  `at`/`eventId`/`edge` above point at the EARLIEST and `until` at the LATEST, which is
   *  right for each question they answer and wrong together: a place whose landing was at
   *  02:00 and whose car is due back at 18:00 is genuinely still ahead of you at 15:11, and
   *  the row said so while its clock named the landing. The place could not say why it was
   *  ahead, because the pointer was spent on something behind you.
   *
   *  Keeping the moments is what lets the READ side — which has the clock, where this
   *  derivation deliberately does not — name the one that is actually relevant
   *  ({@link relevantMoment}). The single pointers stay exactly as they were, so ordering
   *  and block placement are untouched. */
  moments?: DayMoment[];
}

/** One reference's moment on a day: what it is, when, and whether a human has closed it. */
export interface DayMoment {
  at?: number;
  eventId?: string;
  edge?: 'start' | 'end';
  settled?: boolean;
}

/**
 * **The reference a row should NAME on this day** (owner, 2026-08-06: _"i want the timings to
 * display only the ones relevant for the day"_).
 *
 * The next thing that has not happened yet; once they all have, the last one that did. So the
 * airport reads `החזרת הרכב · 18:00` while that is still ahead, and goes on reading it once it
 * is behind — never `נחיתה · 02:00` under `מה שלפנינו`, which is the contradiction it fixes.
 *
 * **A settled reference is never "next"**, the same rule `until` follows one field up: what a
 * human has closed cannot be the thing you are heading for.
 *
 * **What is happening now outranks what is next.** Its start has passed, so the rule above
 * alone skipped it and put the row's `עכשיו` beside a later visit's time. The caller says which
 * event that is (`currentDestination`), because this must not become a second answer to "now".
 *
 * Falls back to the day's first moment with no clock to reason with — this is the one place in
 * the file that reads one, and it stays optional so the pure derivations above cannot.
 */
export function relevantMoment(
  day: DayUsage,
  nowMs?: number,
  nowEventId?: string,
): DayMoment | undefined {
  const moments = day.moments ?? [];
  if (moments.length <= 1 || nowMs == null) return moments[0];
  const clocked = moments.filter((m) => m.at != null);
  if (clocked.length === 0) return moments[0];
  // The last of its moments: a loop ride has both ends here, and mid-ride you are heading back.
  const current = nowEventId ? clocked.filter((m) => m.eventId === nowEventId).pop() : undefined;
  if (current) return current;
  return clocked.find((m) => !m.settled && m.at! > nowMs) ?? clocked[clocked.length - 1];
}

export interface PlaceUsage {
  placeId: string;
  days: DayUsage[];
  /** Every referencing category (union), for the type facet + counts — **plus the place's
   *  own** (ADR-0165), or a place a human called `food` would drop out of the `food` chip the
   *  moment they said so. A union, so it never removes a facet the references earned. */
  categories: EventCategory[];
  isMaybe: boolean; // referenced by an unconsumed MaybeItem
  /** Referenced by a **skipped event** — parked on the shelf and restorable in
   *  place (ADR-0027 §2), which is the other half of what the shelf renders.
   *  Distinct from `isMaybe`: the event still owns its date and slot. */
  isParked: boolean;
  isScheduled: boolean; // referenced by a scheduled event
  coordless: boolean; // lat/lng absent → not pinnable/measurable (listed-only)
  /** The most-committed reference: drives the pin/badge hue + hard/soft grammar.
   *  `category` is null when every reference is uncategorised (→ leisure hue at
   *  the call site, ADR-0110 §2).
   *
   *  **`Place.category` wins it outright when a human set one** (ADR-0165) — the place's own
   *  answer to *what is this* outranks one derived from what happens to be scheduled there,
   *  which is the same precedence `placeGlyph` already gives `Place.icon` over the derived
   *  glyph. Only the category: `commitment` stays the references' to say, because it is about
   *  the plan (hard/soft), not about the place. */
  pin: { category: EventCategory | null; commitment: PinCommitment };
}

const isTransport = (booking: Booking): boolean => carriesRoute(booking.type);

/**
 * **WHICH DAY A ROUTE ENDPOINT OWNS, and at which end** — the one rule two derivations
 * both need, so they cannot disagree about it (CLAUDE.md rule 8).
 *
 * A span has two ends. When those ends are two DIFFERENT places — a flight's origin and
 * destination — each place owns only its own end: you are at Frankfurt on the day you take
 * off and at Ben Gurion on the day you land, and neither is at the other's day. When the
 * span's ends are one place — a hotel, or a hire collected and returned at the same counter
 * — that place owns them both.
 *
 * `endpoint` undefined means "this place owns the whole span" and this returns `null`, which
 * is the caller's signal to keep its own multi-day handling.
 *
 * **Both derivations got this wrong in the same way and were found on the same day**
 * (2026-08-06): each resolved the edge from the DATE rather than from the endpoint that
 * asked, so an overnight FRA → TLV flight put Frankfurt on the arrival day under the
 * arrival's word — `נחיתה 02:00` at the airport you took off from. `place-usage` had it in
 * `spanDays`; `place-refs` had it in `edgeOnDate` on the day-scoped path. Naming the rule
 * once is what stops the third copy.
 *
 * **With a `range`, the end is HOSTED the way the day list hosts it** (ADR-0236 §4, extended
 * to the map 2026-09-20). The flight home lands on a day the trip does not have, and that day
 * is one no surface can ask for: the strip stops at `endDate`, so the destination fell out of
 * every day scope and the map drew the departure airport alone. `endHostDay` is the same
 * answer the arrival ROW already reads, so a pin and a row cannot put one landing on two days
 * — and `null` (the whole leg shrunk out of the trip) means no day at all, which is §6's
 * reading of a booking the trip no longer covers. `dayOffset` is how far past the host day
 * the moment really lands, so a row drawn there can say `למחרת` beside the clock.
 *
 * Without a `range` nothing is hosted, which is what every caller that is not day-scoped wants.
 */
export function routeEndpointDay(
  event: Pick<TripEvent, 'date' | 'endDate' | 'startsAt' | 'endsAt'>,
  endpoint: 'start' | 'end' | undefined,
  range?: TransitionRange,
): { date: string; edge: 'start' | 'end'; iso?: string; dayOffset?: number } | null {
  if (!endpoint) return null;
  if (endpoint === 'start')
    return { date: event.date, edge: 'start', iso: event.startsAt ?? undefined };
  const own = event.endDate ?? event.date;
  const host = endHostDay(event, range);
  if (host == null) return null;
  return {
    date: host,
    edge: 'end',
    iso: event.endsAt ?? event.startsAt ?? undefined,
    ...(host === own ? {} : { dayOffset: calendarDaysBetween(host, own) }),
  };
}

/** Calendar dates spanned by an event, inclusive. Parsed/stepped in UTC so the
 *  whole-day step is DST-safe (calendar dates carry no zone).
 *
 *  `edge` is where the clock lives: a span's first day is due at its start and its
 *  last day at its end (a hotel's check-in and check-out — the same two moments the
 *  day view draws as transitions), while a strictly-middle night has no moment at
 *  all. `endsAt` overrides for a transport DESTINATION, whose moment is the arrival,
 *  not the departure — so a flight's two endpoints list in travel order.
 *
 *  **`endpoint` says WHICH END OF A ROUTE this place is, and `undefined` means it owns the
 *  whole span** (2026-08-06). A stay is one place across every night it touches, so it keeps
 *  all of them; a route is two DIFFERENT places, and each owns only its own end. Passing the
 *  edge and then ignoring it for a multi-day event gave both endpoints the whole span, so an
 *  overnight FRA → TLV flight put **Frankfurt on the arrival day, at the arrival's clock and
 *  under the arrival's word** — `נחיתה 02:00` on the airport you took off from — and Tel Aviv
 *  on the departure day as a departure. Same mistake as `placeRefs` had (an edge resolved from
 *  the date rather than from the endpoint that asked), in the second of the two derivations.
 *
 *  A route whose two ends are the SAME place is not a special case and must not become one:
 *  it is two calls, each keeping its own end, which is exactly a car hire collected on one day
 *  and returned on another. */
function spanDays(
  event: TripEvent,
  endpoint?: 'start' | 'end',
  range?: TransitionRange,
): DayUsage[] {
  /** **Asked of an END, because that is what a day of a span is** (ADR-0224 §1, 2026-09-16).
   *  A span's answer used to be read once off `status` and stamped on every day it touched, so
   *  a hotel's check-out day inherited the check-in's tick: the pin went green the morning you
   *  arrived and `מה נשאר` stopped counting a departure nobody had made. `edgeStatusOf` reads
   *  the field that edge actually writes. A strictly-middle night has no edge and therefore no
   *  answer of its own — it keeps the opening one, which is what it always had and is the only
   *  thing on offer: nothing happens on it to settle. */
  const outcomeAt = (edge?: 'start' | 'end') => {
    const status = edgeStatusOf(event, edge ?? 'start');
    return status === EVENT_STATUS.DONE
      ? ('done' as const)
      : status === EVENT_STATUS.SKIPPED
        ? ('skipped' as const)
        : undefined;
  };
  const startAt = event.startsAt ? Date.parse(event.startsAt) : undefined;
  const endAt = event.endsAt ? Date.parse(event.endsAt) : undefined;
  const { sortOrder } = event;
  // The span's own end is what makes it current, on every day it touches: an event
  // running 13:00-18:00 is not behind you at 14:00, and a stay is not behind you
  // until its check-out — the same boundary `eventPhase` uses.
  //
  // **A SETTLED reference holds nothing open** (2026-08-06). `isDayUsagePast` honours ADR-0117
  // §2's "a human outranks the clock" only when EVERY reference on the day is settled, so a day
  // holding one passed-and-unsettled thing plus one the traveller had already ticked off read as
  // still ahead — on the strength of the tick. Reported as an airport whose 02:00 landing sat
  // under `מה שלפנינו` at 15:11, kept there by an 18:00 car return already marked `היינו`.
  // Per-reference is where the rule belongs: what a human has closed cannot be what makes a
  // place still ahead of you — and since ADR-0224 the answer is per-EDGE, so the day asks about
  // its own end rather than about the span.
  const until = (settled: boolean) => (settled ? undefined : (endAt ?? startAt));
  const eventId = event.id;
  const edge = endpoint ?? 'start';
  if (!isMultiDay(event)) {
    const at = edge === 'end' ? (endAt ?? startAt) : startAt;
    const outcome = outcomeAt(edge);
    const settled = outcome != null;
    return [
      {
        date: event.date,
        prominence: 'edge',
        at,
        until: until(settled),
        sortOrder,
        eventId,
        edge,
        outcome,
        settled,
        moments: [{ at, eventId, edge, settled }],
      },
    ];
  }
  // **A ROUTE ENDPOINT OWNS ONE END OF THE SPAN, NOT ALL OF IT** — `routeEndpointDay`'s rule,
  // shared with `placeRefs` so the row's way-in block and the row's own day cannot disagree.
  const own = routeEndpointDay(event, endpoint, range);
  // A route endpoint whose end the trip hosts nowhere anchors nothing (ADR-0236 §6): the leg
  // is shrunk entirely out of the window, so hosting it would put a pin on a day that does
  // not exist either.
  if (endpoint && !own) return [];
  if (own) {
    const outcome = outcomeAt(own.edge);
    const settled = outcome != null;
    return [
      {
        date: own.date,
        prominence: 'edge',
        at: own.edge === 'start' ? startAt : (endAt ?? startAt),
        until: until(settled),
        sortOrder,
        eventId,
        edge: own.edge,
        outcome,
        settled,
        moments: [
          {
            at: own.edge === 'start' ? startAt : (endAt ?? startAt),
            eventId,
            edge: own.edge,
            settled,
          },
        ],
      },
    ];
  }
  const dates: string[] = [];
  const endT = Date.parse(event.endDate!);
  for (let t = Date.parse(event.date); t <= endT; t += MS_PER_DAY) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  // An ambient stay (a hotel) reads edge on arrival/departure, ambient in the
  // strictly-middle nights; a non-ambient multi-day event stays loud throughout.
  const ambient = isAmbient(event);
  return dates.map((date, i) => {
    const isFirst = i === 0;
    const isLast = i === dates.length - 1;
    const dayEdge = isFirst ? ('start' as const) : isLast ? ('end' as const) : undefined;
    const outcome = outcomeAt(dayEdge);
    const settled = outcome != null;
    return {
      date,
      prominence: ambient && !isFirst && !isLast ? ('ambient' as const) : ('edge' as const),
      // A span's own ends are its two moments, whatever `edge` the caller asked for:
      // the first day departs/checks in, the last arrives/checks out, the middle
      // nights have neither.
      at: isFirst ? startAt : isLast ? endAt : undefined,
      until: until(settled),
      sortOrder,
      eventId,
      edge: dayEdge,
      outcome,
      settled,
      moments: [
        {
          at: isFirst ? startAt : isLast ? endAt : undefined,
          eventId,
          edge: dayEdge,
          settled,
        },
      ],
    };
  });
}

interface Accum {
  days: Map<string, DayUsage>;
  categories: Set<EventCategory>;
  isMaybe: boolean;
  isParked: boolean;
  isScheduled: boolean;
  best: { category: EventCategory | null; commitment: PinCommitment } | null;
}

/** An idea's pencilled-in day (ADR-0116 §1): a day facet with **no** clock — no
 *  moment, no end, no `sortOrder`, no event to point at. That is what keeps a
 *  target day a pencil mark rather than a schedule: it puts the place on the day's
 *  map without claiming anything happens at a time. */
const pencilledDays = (targetDate: string | null | undefined): DayUsage[] =>
  targetDate ? [{ date: targetDate, prominence: 'edge' }] : [];

/** Which of two references on one date owns the day's moment (and therefore the
 *  `eventId` the row reads its wording from): the earliest that HAS a clock. A
 *  clockless reference never displaces a clocked one, and between two clockless
 *  ones a real event outranks a pencil mark — otherwise an idea aimed at the same
 *  day as an untimed event would take over the row's meta line. */
const primaryRef = (a: DayUsage, b: DayUsage): DayUsage => {
  if (a.at != null && b.at != null) return a.at <= b.at ? a : b;
  if (a.at != null) return a;
  if (b.at != null) return b;
  return a.eventId ? a : b;
};

/** Build the `placeId → PlaceUsage` index. Reference gathering runs through the
 *  existing resolver: a transport event contributes BOTH endpoints (origin +
 *  destination), every other linked/unlinked event its single place; an unlinked
 *  booking contributes its place with no day facet (a Booking carries no time);
 *  an unconsumed MaybeItem contributes `isMaybe` + its category. (ADR-0110 §2.)
 *
 *  `range` is the trip's window, and passing it is what makes the index DAY-SCOPED-honest:
 *  a span whose end the trip has no day for is hosted on the last day it still covers, the
 *  same one the day list draws its arrival row on ({@link routeEndpointDay}). The Map passes
 *  it; a caller asking about places rather than about days leaves it out. */
export function buildPlaceUsageIndex(
  events: TripEvent[],
  bookings: Booking[],
  maybeItems: MaybeItem[],
  places: Place[],
  range?: TransitionRange,
): Map<string, PlaceUsage> {
  const acc = new Map<string, Accum>();
  const ensure = (placeId: string): Accum => {
    let a = acc.get(placeId);
    if (!a) {
      a = {
        days: new Map(),
        categories: new Set(),
        isMaybe: false,
        isParked: false,
        isScheduled: false,
        best: null,
      };
      acc.set(placeId, a);
    }
    return a;
  };
  const addRef = (
    placeId: string | undefined | null,
    ref: {
      category: EventCategory | null;
      commitment: PinCommitment;
      days: DayUsage[];
      isEvent: boolean;
      isMaybe: boolean;
      isParked?: boolean;
    },
  ) => {
    if (!placeId) return;
    const a = ensure(placeId);
    if (ref.category) a.categories.add(ref.category);
    if (ref.isEvent) a.isScheduled = true;
    if (ref.isMaybe) a.isMaybe = true;
    if (ref.isParked) a.isParked = true;
    for (const d of ref.days) {
      const seen = a.days.get(d.date);
      if (!seen) {
        a.days.set(d.date, d);
        continue;
      }
      // Two references on one date merge to the loudest prominence and the
      // EARLIEST moment — the place is due when the first thing there is due — and
      // the pointer follows whichever reference won that moment, so what the row
      // says about the day matches the time it shows.
      const earliest = primaryRef(seen, d);
      // **AND EVERY MOMENT IS KEPT**, earliest first (2026-08-06). The pointers below answer
      // "when is this place due" and "when does it stop being current"; neither can answer
      // "what should the row SAY", which is a third question and the one that had no data
      // behind it. Clock-free here: the list is just ordered, and `relevantMoment` picks.
      const moments = [...(seen.moments ?? []), ...(d.moments ?? [])].sort(
        (m, n) => (m.at ?? Infinity) - (n.at ?? Infinity),
      );
      a.days.set(d.date, {
        date: d.date,
        moments,
        prominence: seen.prominence === 'edge' || d.prominence === 'edge' ? 'edge' : 'ambient',
        at: earliest.at,
        eventId: earliest.eventId,
        edge: earliest.edge,
        // …but the LATEST end: the place is behind you only once everything there is.
        until:
          seen.until == null
            ? d.until
            : d.until == null
              ? seen.until
              : Math.max(seen.until, d.until),
        sortOrder:
          seen.sortOrder == null
            ? d.sortOrder
            : d.sortOrder == null
              ? seen.sortOrder
              : Math.min(seen.sortOrder, d.sortOrder),
        // A visit wins over a skip (you were there), and the day is settled only
        // once EVERY reference on it is (ADR-0117 §1/§2).
        outcome:
          seen.outcome === 'done' || d.outcome === 'done' ? 'done' : (seen.outcome ?? d.outcome),
        settled: (seen.settled ?? false) && (d.settled ?? false),
      });
    }
    if (!a.best || COMMITMENT_WEIGHT[ref.commitment] > COMMITMENT_WEIGHT[a.best.commitment]) {
      a.best = { category: ref.category, commitment: ref.commitment };
    }
  };

  for (const event of events) {
    const booking = event.bookingId ? bookings.find((b) => b.id === event.bookingId) : undefined;
    const category = event.category ?? (booking ? categoryForBookingType(booking.type) : null);
    const commitment: PinCommitment = event.kind === EVENT_KIND.HARD ? 'hard' : 'soft';
    // What the shelf parks and offers to restore (ADR-0027 §2 / ADR-0116 §3), whatever its
    // kind — this mirrors `shelfGroups`, and it dropped its `=== SOFT` the day the shelf did
    // (ADR-0228's 2026-09-16 amendment): a cancelled booking is parked there too.
    const isParked = event.status === EVENT_STATUS.SKIPPED;
    // Transport contributes both endpoints, each at its OWN moment — the origin
    // when you depart, the destination when you land — so the two ends of a flight
    // never tie and list in travel order. Everything else: its resolved place.
    const endpoints: { placeId?: string | null; edge?: 'start' | 'end' }[] =
      booking && isTransport(booking)
        ? [
            { placeId: booking.fromPlaceId, edge: 'start' },
            { placeId: booking.toPlaceId, edge: 'end' },
          ]
        : // No route, so no endpoint: this place owns the whole span, which is what keeps a
          // hotel on every night it touches (see `spanDays`).
          [{ placeId: eventPlaceId(event, booking), edge: undefined }];
    for (const { placeId, edge } of endpoints) {
      addRef(placeId, {
        category,
        commitment,
        days: spanDays(event, edge, range),
        isEvent: true,
        isMaybe: false,
        isParked,
      });
    }
  }

  // Unlinked bookings (no scheduled event) contribute their place under
  // all/type/maybes but never a day facet — a Booking carries no time.
  const linkedBookingIds = new Set(events.map((e) => e.bookingId).filter(Boolean));
  for (const booking of bookings) {
    if (linkedBookingIds.has(booking.id)) continue;
    const category = categoryForBookingType(booking.type);
    const placeIds = isTransport(booking)
      ? [booking.fromPlaceId, booking.toPlaceId]
      : [booking.placeId];
    for (const pid of placeIds) {
      addRef(pid, { category, commitment: 'soft', days: [], isEvent: false, isMaybe: false });
    }
  }

  for (const m of maybeItems) {
    if (m.consumed) continue;
    addRef(m.placeId, {
      category: m.category ?? null,
      commitment: 'idea',
      // An idea pencilled in for a day IS on that day's map (ADR-0116's consequence,
      // unbuilt until now): a dateless "someday" idea still has no day facet, so it
      // stays all-days-only, but "we were thinking of this for today" showed nowhere
      // in the day scope Trip mode opens on.
      days: pencilledDays(m.targetDate),
      isEvent: false,
      isMaybe: true,
    });
  }

  const byId = new Map(places.map((p) => [p.id, p]));
  const out = new Map<string, PlaceUsage>();
  for (const [placeId, a] of acc) {
    const place = byId.get(placeId);
    // The place's own word about itself, over the references' (ADR-0165) — the hue, the glyph
    // and the facet all read this one resolution, so they cannot disagree about one place.
    const own = place?.category;
    if (own) a.categories.add(own);
    const best = a.best ?? { category: null, commitment: 'idea' as PinCommitment };
    out.set(placeId, {
      placeId,
      days: [...a.days.values()].sort((x, y) => x.date.localeCompare(y.date)),
      categories: [...a.categories],
      isMaybe: a.isMaybe,
      isParked: a.isParked,
      isScheduled: a.isScheduled,
      coordless: place?.lat == null || place?.lng == null,
      pin: own ? { ...best, category: own } : best,
    });
  }
  return out;
}

// ── Facet filtering (type single-select + maybes toggle, ADR-0110 §2) ────────

/** The Map type filter: every `EventCategory` plus "all" (mirrors the Index's
 *  `CATEGORY_ALL`). Kept beside the type it filters, not a bare string literal. */
export const PLACE_CATEGORY_ALL = 'all';
export type PlaceCategoryFilter = EventCategory | typeof PLACE_CATEGORY_ALL;

/** The three facets, plus the scope + clock `מה נשאר` is answered against. It carries
 *  a clock because "what's left" is a question about **now**, which is the correction
 *  ADR-0124 makes to ADR-0121 §9 — see {@link isPlaceLeft}. */
export interface PlaceFilter extends PlaceDayContext {
  category: PlaceCategoryFilter;
  /** The independent maybes toggle (ADR-0110 §2) — narrows to what's on the shelf. */
  maybesOnly: boolean;
  /** `מה נשאר`: keep only what you can still go to. */
  leftOnly?: boolean;
}

/** On the shelf: ADR-0027 §2's union, which is what the shelf actually renders —
 *  an unconsumed idea **or** a skipped event parked for restoring. The `אולי`
 *  facet reads this rather than `isMaybe` alone, so an idea that was scheduled and
 *  then skipped stops falling out of the one filter that should still find it. */
export const isOnShelf = (usage: PlaceUsage): boolean => usage.isMaybe || usage.isParked;

/** Type-chip match on its own: "all" passes, otherwise the category union. Split
 *  out so a count can narrow by one facet without re-stating the other. */
export const matchesPlaceCategory = (usage: PlaceUsage, category: PlaceCategoryFilter): boolean =>
  category === PLACE_CATEGORY_ALL || usage.categories.includes(category);

/** `מה נשאר` — **somewhere you can still go** (ADR-0124, correcting ADR-0121 §9).
 *
 *  Stated once, so the tab can be explained in a sentence: **it hides exactly what the
 *  list files under `מה שמאחורינו`.** Same derivation, so a filter and a block header
 *  can never disagree about the same place.
 *
 *  ADR-0121 §9 defined it as "hide everything `settled`", and on a real trip that
 *  filtered almost nothing. Settling is a manual tap (ADR-0027 §1 — status is only
 *  ever human-written, and nothing auto-settles), so most of a trip is never settled
 *  at all, and "what's left" kept returning three days of stops nobody could go to
 *  any more. Two things close a place, not one: a human closing it **or the clock**.
 *  `isDayUsagePast` is already both — `settled` outranks the clock inside it, so
 *  marking tonight's dinner done at 11:00 still removes it early.
 *
 *  What that leaves in, deliberately:
 *
 *  - **No day at all → always left.** An unconsumed "someday" idea and an unscheduled
 *    booking are precisely what remains. They sit in the `ללא יום` block, which is not
 *    the behind block — that is the same rule, not an exception to it.
 *  - **All its days, not any.** A café visited Tuesday and booked again Thursday is
 *    still ahead of you. Day-scoped it is that one day's answer, which is the question
 *    you ask standing in it.
 *  - **A place with nothing in scope falls back to all its days**, which is what
 *    applies the filter to the canvas's ghost tier: Tuesday's café must not sit there
 *    while you ask what is left, and a ghost by definition has no day in the scope
 *    being asked about. In the list this branch is unreachable — an out-of-scope row
 *    is already hidden by the day predicate.
 *
 *  Passed-but-unsettled stops (ADR-0117 §1's third state) are not lost: they are on the
 *  tab with the toggle off, still tagged, still under `מה שמאחורינו`. Resolving them is
 *  the settle strip's job (ADR-0043), not a map filter's. */
export function isPlaceLeft(usage: PlaceUsage, ctx: PlaceDayContext): boolean {
  const inScope = !ctx.onDate || usage.days.some((d) => d.date === ctx.onDate);
  const scope = inScope ? ctx : { nowMs: ctx.nowMs, today: ctx.today, phase: ctx.phase };
  return placeBlock(usage, scope) !== PLACE_BLOCK.behind;
}

/** Filter match: the maybes toggle (if on) requires the place to be on the shelf;
 *  `מה נשאר` (if on) drops what is behind you; the type chip passes "all" or any
 *  place whose category union includes it. Independent facets, so each count can
 *  narrow by the others without re-stating this (ADR-0119's coupling rule). */
export function matchesPlaceFilter(usage: PlaceUsage, filter: PlaceFilter): boolean {
  if (filter.maybesOnly && !isOnShelf(usage)) return false;
  if (filter.leftOnly && !isPlaceLeft(usage, filter)) return false;
  return matchesPlaceCategory(usage, filter.category);
}

// ── List order (ADR-0109 §1 amendment) ───────────────────────────────────────

/**
 * The list's order. With a clock (`nowMs`) it is two blocks, and the split comes
 * first — before the date:
 *
 * 1. **Ahead of you** — next and coming up, earliest first, whatever day it falls on.
 *    Within a day this reuses the day view's own vocabulary (start instant, then
 *    `sortOrder`, untimed after the clocked ones exactly as `DayView` renders them),
 *    so the map and the timeline can never disagree about a day. A strictly-middle
 *    **ambient** stay night trails both, being backdrop rather than schedule (ADR-0054).
 * 2. **No day at all** — an unlinked booking or a "someday" idea (a Booking carries no
 *    time, and a dateless idea was never aimed at a day). It sits BETWEEN the two:
 *    nothing about it has passed, so it is not behind you, and it makes no claim on
 *    the near future either. Alphabetical among themselves.
 * 3. **Behind you** — newest first: the stop you just left is the one you might still
 *    want, and the trip's opening day is the least interesting row on screen. No
 *    within-day hierarchy applies here; everything in this block is equally done.
 *
 * Place name is the final tiebreak, so the order is total and stable. Without a clock
 * nothing is behind you, so the undated group is simply last, as it was before.
 *
 * `onDate` scopes the comparison to one day when the list is day-scoped; without it
 * each place is ranked by its earliest day (the all-days view). Omitting `nowMs`
 * yields pure sequence, with no ahead/behind split at all.
 */
export interface PlaceOrderContext {
  /** Display name, for the final tiebreak that makes the order total. */
  nameOf: (usage: PlaceUsage) => string;
  /** Scope the comparison to one day; omit to rank each place by its earliest day. */
  onDate?: string;
  /**
   * The live clock. When given, the list splits **ahead of you / behind you** before
   * anything else (ADR-0109 session-110 amendment) — what's next and coming up leads,
   * whatever day it falls on, and what's done follows most-recent-first. Omit only to
   * get pure sequence with no clock at all.
   */
  nowMs?: number;
  /** Today's trip-local date (`YYYY-MM-DD`). Lets a whole day count as behind you, so
   *  an **untimed** event on a day that has passed sinks with the rest of it rather
   *  than floating at the top for want of a clock. */
  today?: string;
  /** The moment's event, so the order can ask what its time MEANS rather than merely
   *  whether it has one (ADR-0171 §10b, ADR-0182 §3). Absent on surfaces that cannot
   *  resolve events, which then rank every clocked moment as known — the behaviour this
   *  had before the two questions were told apart. */
  eventById?: (id: string) => TripEvent | undefined;
  /** The event in progress (`currentDestination`), so a place visited more than once today
   *  names the visit you are on. See {@link relevantMoment}. */
  nowEventId?: string;
  /** `useMode().phase`. A finished trip (`'past'`) orders as if there were no clock:
   *  see {@link listClock}. */
  phase?: TripPhase;
}

/** The clock the list is split and ordered by. **A finished trip has none** (ADR-0239 §2):
 *  every day is behind it, so the ahead/behind split would leave one block read
 *  newest-first, which is the trip told backwards. Without a clock the list is the trip's
 *  own sequence, day 1 first, and nothing is behind you, so `מה נשאר` withdraws itself. */
const listClock = (ctx: PlaceDayContext): number | undefined =>
  ctx.phase === 'past' ? undefined : ctx.nowMs;

/** Whether a place's day is behind you: everything anchored there has ended.
 *  In progress counts as current — an event running now is maximally relevant. */
export function isDayUsagePast(day: DayUsage, nowMs: number, today?: string): boolean {
  // A human who settled the day outranks the clock (ADR-0117 §2): marking the
  // 20:00 dinner done at 11:00 means it is handled, not still ahead of you.
  if (day.settled) return true;
  // A whole calendar day that has passed takes everything on it, clocked or not —
  // otherwise an untimed event on a finished day reads as still to come.
  if (today && day.date !== today) return day.date < today;
  const ends = day.until ?? day.at;
  return ends != null && nowMs >= ends;
}

/** What resolving a place's day needs: the scope, plus the clock where the caller
 *  already holds one. Omitting the clock is a real choice, not a shortcut — see
 *  {@link placeDay}. */
export type PlaceDayContext = Pick<
  PlaceOrderContext,
  'onDate' | 'nowMs' | 'today' | 'phase' | 'nowEventId'
>;

/** The `DayUsage` a place is read as in this context. `undefined` when it has no day
 *  at all — day-scoped, that is a place not in this day (the map's ghost tier).
 *
 *  All-days it is the day the place is **live** on: the earliest that isn't behind
 *  you, and its LATEST once they all are (what's behind you reads newest-first, so
 *  the day that sinks it is the last one, not the first). Its earliest day was the
 *  bug: a place is not behind you because it *has* a past. Ranked by `days[0]`, the
 *  hotel you sleep in tonight sat under `מה שמאחורינו` with a desaturated pin from
 *  its second night on, and a café visited Tuesday and booked again Thursday read as
 *  done — while `מה נשאר`, which asks about **all** a place's days, correctly kept
 *  both. Two answers to one question on one screen.
 *
 *  **Without a clock nothing is behind you**, so this is `days[0]` exactly as before.
 *  That is what keeps the pin's NUMBER clock-free (ADR-0121 §6): `buildPinOrderIndex`
 *  passes no `nowMs`, and so a tick can never renumber a pin. */
export function placeDay(usage: PlaceUsage, ctx: PlaceDayContext = {}): DayUsage | undefined {
  const { onDate, today } = ctx;
  const nowMs = listClock(ctx);
  if (onDate) return usage.days.find((d) => d.date === onDate);
  if (nowMs == null) return usage.days[0];
  return (
    usage.days.find((d) => !isDayUsagePast(d, nowMs, today)) ?? usage.days[usage.days.length - 1]
  );
}

/** The day a row's `<time> · <what happens here>` line and its outcome describe.
 *  {@link placeDay} answers "which day is this place", this answers "which day has
 *  something to say about it" — the same day in every case but one.
 *
 *  **Day-scoped, an ambient stay night still says nothing**, and that is now the whole
 *  ambient distinction: it carries no number and no clock, which is what session 137
 *  left marking it once the desaturation came off (ADR-0109's 2026-07-27 amendment).
 *
 *  **All-days, the row describes the place across the trip**, not one night of it, so a
 *  stay in progress names its next **edge** — the check-out you are heading for. Its
 *  two wrong answers: naming the check-in it already passed (which read as a stay that
 *  had finished, and was the same defect as ranking by `days[0]`), then saying nothing
 *  at all once the live day was resolved correctly. */
export function placeMetaDay(usage: PlaceUsage, ctx: PlaceDayContext): DayUsage | undefined {
  const found = placeDay(usage, ctx);
  const day =
    found && !ctx.onDate && found.prominence === 'ambient'
      ? (usage.days.find((d) => d.date >= found.date && d.prominence === 'edge') ?? found)
      : found;
  if (!day) return day;
  // **AND WITHIN THAT DAY, THE REFERENCE THAT IS ACTUALLY RELEVANT** (owner, 2026-08-06). The
  // day's own `at`/`edge` point at its EARLIEST reference while `until` decides the block from
  // its LATEST, so an airport whose landing was at 02:00 and whose car is due back at 18:00 read
  // `נחיתה · 02:00` under `מה שלפנינו` — true about the place, and naming the wrong half of it.
  // The pointers themselves are untouched: ordering and block placement still read the earliest,
  // and only what the row SAYS moves.
  const moment = relevantMoment(day, ctx.nowMs, ctx.nowEventId);
  return moment && moment !== day.moments?.[0]
    ? { ...day, at: moment.at, eventId: moment.eventId, edge: moment.edge }
    : day;
}

/**
 * **DOES THE APP KNOW WHEN THIS MOMENT IS?** (ADR-0171 §10b.)
 *
 * Not "does it carry a clock" — that is a weaker question and the two come apart on the
 * cases that matter most. A hotel check-in has a time and it is a **floor**: "from 15:00"
 * is any hour after. A check-out has one and it is a **ceiling**. Both have an `at`, and
 * neither is a moment you can say you were at.
 *
 * It lived inside `buildDayStopSequence` as a local `knows`, with the numbering as its one
 * reader. It has two now (root rule 8: generalise the one-off rather than write a second
 * beside it), and that is the point — **the order and the number must ask one question**,
 * or a stop sorts as timed while carrying no number, which is exactly the drift this was
 * extracted to end.
 *
 * `eventById` absent means every clocked moment counts as known, which is how every surface
 * that cannot resolve events behaves — unchanged, and the same "absent on surfaces that
 * cannot resolve journeys" shape the rest of this file already uses.
 */
export function knowsMoment(
  moment: { at?: number; eventId?: string; edge?: 'start' | 'end' },
  eventById?: (id: string) => TripEvent | undefined,
): boolean {
  if (moment.at == null) return false;
  const event = moment.eventId ? eventById?.(moment.eventId) : undefined;
  return event ? isExactEdge(event, moment.edge ?? 'start') : true;
}

/**
 * **WHAT BROUGHT YOU IN THROUGH THE NIGHT** (ADR-0054's 2026-08-26 amendment) — a moment
 * before dawn that the app does not KNOW is an arrival from the night before, not something
 * you left the bed for.
 *
 * Two questions, and one alone gets the other case wrong. Before dawn ({@link dayWindowMs}'s
 * own 07:00, resolved by the caller because a wall-clock hour needs a zone): after it you are
 * up and out, whatever it is. And not a moment the app knows ({@link knowsMoment}): a 06:30
 * flight is an exact commitment you got up for, so the bed still leads it, while a car
 * "available from 00:00" is a floor claiming no hour at all — and a floor in the small hours
 * is the shape of a night arrival.
 *
 * **It had one reader and now has two**, which is why it is here rather than inside the map's
 * `buildDayStopSequence` where it was written (root rule 8). The map has sorted a midnight car
 * hire ahead of the hotel since 2026-08-25; the day list went on drawing the hotel first and a
 * ⁦25km⁩ drive out to the counter beneath it, which is the same fact answered two ways on two
 * surfaces (ADR-0159 §1) — and the owner reported the list's version.
 *
 * Its known cost, stated rather than buried: a pre-dawn stop with an EXACT time that you
 * genuinely went out for after checking in (a 01:00 table) keeps the bed ahead of it. That is
 * the safer of the two wrong answers and it is what buys the early-flight morning.
 */
export function broughtInOvernight(
  moment: { at?: number; eventId?: string; edge?: 'start' | 'end' },
  ctx: { dawnMs?: number; eventById?: (id: string) => TripEvent | undefined },
): boolean {
  return (
    ctx.dawnMs != null &&
    moment.at != null &&
    moment.at < ctx.dawnMs &&
    !knowsMoment(moment, ctx.eventById)
  );
}

/** The list's three blocks, in reading order (ADR-0109 session-110 + its session-127
 *  amendment). Named because the list both **orders** by them and **labels** them:
 *  the group a row lands in is the one the header above it claims. */
export const PLACE_BLOCK = { ahead: 'ahead', dayless: 'dayless', behind: 'behind' } as const;
export type PlaceBlock = (typeof PLACE_BLOCK)[keyof typeof PLACE_BLOCK];

/** Which block a place belongs to. A place with **no day** is its own block: nothing
 *  about it has passed, so calling it "behind you" is the one thing it is not — and it
 *  makes no claim on the near future either, so it can't lead. Without a clock nothing
 *  is behind you, which leaves it last exactly as before.
 *
 *  All-days, `behind` therefore means **every** one of its days is behind you — the
 *  same "all its days" rule `isPlaceSettled` asks, so a place's block and `מה נשאר`
 *  can no longer disagree about it ({@link placeDay}). */
export function placeBlock(usage: PlaceUsage, ctx: PlaceDayContext): PlaceBlock {
  const day = placeDay(usage, ctx);
  if (!day) return PLACE_BLOCK.dayless;
  const nowMs = listClock(ctx);
  return nowMs != null && isDayUsagePast(day, nowMs, ctx.today)
    ? PLACE_BLOCK.behind
    : PLACE_BLOCK.ahead;
}

const BLOCK_RANK: Record<PlaceBlock, number> = { ahead: 0, dayless: 1, behind: 2 };

export function comparePlacesBySchedule(
  a: PlaceUsage,
  b: PlaceUsage,
  ctx: PlaceOrderContext,
): number {
  const { nameOf, today } = ctx;
  const nowMs = listClock(ctx);
  const da = placeDay(a, ctx);
  const db = placeDay(b, ctx);
  // The block comes first, BEFORE the date is even considered. Ordering by date first
  // was the bug: across several days it put last Tuesday above the stop you're heading
  // to this evening, because the sink only ever applied within a day. An undated row
  // has its own block between the two, so it never sinks under what's behind you.
  const blockOf = (u: PlaceUsage) => BLOCK_RANK[placeBlock(u, ctx)];
  if (blockOf(a) !== blockOf(b)) return blockOf(a) - blockOf(b);
  // Same block, and only the undated one has no day to compare on.
  if (!da || !db) return nameOf(a).localeCompare(nameOf(b));

  const behind = (d: DayUsage) => nowMs != null && isDayUsagePast(d, nowMs, today);

  // What's done reads newest-first: the thing you just left is the one you might
  // still want, and the trip's opening day is the least interesting row on screen.
  const dir = behind(da) ? -1 : 1;
  if (da.date !== db.date) return dir * da.date.localeCompare(db.date);
  // Within a day, ahead of you: **known moment → unknown → ambient backdrop**. The sunk
  // block has no such hierarchy — everything there is equally done — so it goes by clock.
  //
  // AMENDED (ADR-0182 §3's reversal, owner: _"unnumbered events should be at the end"_):
  // this ranked on `d.at == null`, which is a WEAKER question than the one the number asks
  // and the two came apart on the case the owner named. A hotel check-in carries a time and
  // is a floor, a check-out carries one and is a ceiling — so both were unnumbered and yet
  // sorted among the numbered stops by a clock that cannot be defended. `knowsMoment` is
  // the numbering's own predicate, so the order and the mark can no longer disagree.
  if (!behind(da)) {
    const rank = (d: DayUsage) =>
      d.prominence === 'ambient' ? 2 : knowsMoment(d, ctx.eventById) ? 0 : 1;
    if (rank(da) !== rank(db)) return rank(da) - rank(db);
  }
  // A row with no clock can't claim recency, so it trails the timed ones either way.
  if (da.at == null || db.at == null) {
    if (da.at !== db.at) return da.at == null ? 1 : -1;
  } else if (da.at !== db.at) {
    return dir * (da.at - db.at);
  }
  const sa = da.sortOrder ?? 0;
  const sb = db.sortOrder ?? 0;
  if (sa !== sb) return sa - sb;
  return nameOf(a).localeCompare(nameOf(b));
}

/** Per-category place counts for the chip row (each chip carries its own count,
 *  ADR-0100 idiom). Every `EventCategory` starts at 0 so an empty type still
 *  renders a chip; a place counts once per category it references (union). */
export function countPlacesByCategory(usages: PlaceUsage[]): Record<EventCategory, number> {
  const counts = Object.fromEntries(eventCategorySchema.options.map((c) => [c, 0])) as Record<
    EventCategory,
    number
  >;
  for (const usage of usages) for (const category of usage.categories) counts[category]++;
  return counts;
}
