// What a confirmation was read into, on its way to becoming bookings (ADR-0247). Every booking
// found is the booking form's own draft from the start, so the list, the form that corrects one
// and the save all read the same fields.
import {
  BOOKING_IMPORT_MIME_TYPES,
  BOOKING_TYPE,
  BOOKING_TYPE_TO_CATEGORY,
  carriesRoute,
  hasSpanSchedule,
  titlesFromRoute,
  type BookingImport,
  type CreateBookingInput,
  type Place,
  type ProposedBooking,
  type ProposedPlace,
  type ReadDocument,
  type ResolvePlaceInput,
  type Trip,
} from '@waypoint/shared';
import { DOT_SEPARATOR } from '../constants';
import { t } from '../i18n/he';
import { bookingSheetDraft, type BookingSheetDraft, type LegTimes } from './booking-draft';
import {
  buildEventSeed,
  buildSpanSeed,
  dateOutOfTripRange,
  mergeBookingDetails,
} from './booking-edit';
import { plainTimingLabel, timingLabels } from './booking-timing';
import { generateId } from './id';
import { withResolvedDays } from './journey-legs';
import { effectiveTitle, placeDerivedTitle, placeName, placeTimezone } from './places';
import { routeTitle } from './route-title';
import { zonedIso } from './time';

export const isReadable = (type: string): boolean =>
  (BOOKING_IMPORT_MIME_TYPES as readonly string[]).includes(type);

export interface ImportedBooking {
  id: string;
  draft: BookingSheetDraft;
  /** What the confirmation calls each place, for one that is not pinned yet. */
  names: { from?: string; to?: string; place?: string };
  /** The booking of the trip that this one already is. */
  existingBookingId?: string;
}

export interface BookingImportState {
  items: ImportedBooking[];
  /** Places on the map that the trip does not have yet. They live here under ids of our own
   *  until the bookings are added, so looking at a result saves nothing. */
  found: Place[];
  /** The confirmations themselves. None for pasted text. */
  files: ImportedFile[];
  /** What is already added, by item, for a second try after one that stopped half way. */
  added: Record<string, string>;
  /** The item open in the form. */
  editing?: string;
}

export interface ImportedFile {
  id: string;
  file: File;
  kind: ReadDocument['kind'];
  /** The one person it names. */
  traveller?: string;
  /** The items it is saved with. With none it is not saved. */
  links: string[];
  /** Set once it is queued, so that a second try does not upload it again. */
  documentId?: string;
}

const FOUND = 'found:';
const join = (day = '', time = '') => (day && time ? `${day}T${time}` : day);
const timeOf = (value: string) => value.split('T')[1] ?? '';
const dayOf = (value: string) => value.split('T')[0] ?? '';

export function importedFrom(
  proposal: BookingImport,
  files: File[],
  trip: Pick<Trip, 'id' | 'timezone'>,
): BookingImportState {
  const found = new Map<string, Place>();
  const placeIdOf = (place: ProposedPlace | undefined): string | undefined => {
    if (!place?.found) return place?.placeId;
    const {
      googlePlaceId,
      primaryText: name,
      secondaryText: address,
      lat,
      lng,
      timezone,
    } = place.found;
    const id = FOUND + googlePlaceId;
    found.set(id, {
      id, tripId: trip.id, googlePlaceId, name, address, lat, lng, timezone,
      createdAt: '', updatedAt: '', updatedBy: '',
    }); // prettier-ignore
    return id;
  };

  const items = proposal.bookings.map((one): ImportedBooking => ({
    id: generateId(),
    draft: draftOf(one, placeIdOf, trip),
    names: { from: one.from?.name, to: one.to?.name, place: one.place?.name },
    existingBookingId: one.existingBookingId,
  }));
  return {
    items,
    found: [...found.values()],
    added: {},
    files: files.map((file, at) => ({
      id: generateId(),
      file,
      kind: proposal.documents[at]?.kind ?? 'unread',
      traveller: proposal.documents[at]?.traveller,
      links: items.filter((_, i) => proposal.bookings[i].documents.includes(at)).map((i) => i.id),
    })),
  };
}

function draftOf(
  one: ProposedBooking,
  placeIdOf: (place: ProposedPlace | undefined) => string | undefined,
  trip: Pick<Trip, 'timezone'>,
): BookingSheetDraft {
  const { type, startDate, startTime, endDate, endTime } = one;
  const span = hasSpanSchedule(type);
  const end = join(endDate ?? (titlesFromRoute(type) && endTime ? startDate : undefined), endTime);
  return {
    ...bookingSheetDraft({ seed: { type }, trip, events: [], places: [] }),
    title: one.title ?? '',
    titleTouched: !!one.title,
    code: one.confirmationCode ?? '',
    provider: one.provider ?? '',
    flightNumber: one.flightNumber ?? '',
    fromPlaceId: placeIdOf(one.from),
    toPlaceId: placeIdOf(one.to),
    placeId: placeIdOf(one.place),
    // Each leg of the way is a booking of its own here, so the question is answered.
    roundTrip: false,
    ...(span
      ? { legs: [{ start: join(startDate, startTime), end }], endTouched: end !== '' }
      : {
          date: startDate ?? '',
          start: startTime ?? '',
          end: (startTime && endTime) ?? '',
          endTouched: !!endTime,
        }),
  };
}

/** The draft as its one leg will be saved: a hire comes back to its own counter unless it says
 *  otherwise, and each end is read in the zone of its own place. */
function settled(draft: BookingSheetDraft, places: Place[], trip: Pick<Trip, 'timezone'>) {
  const routed = carriesRoute(draft.type);
  const journey = titlesFromRoute(draft.type);
  const toPlaceId = routed && !journey ? (draft.toPlaceId ?? draft.fromPlaceId) : draft.toPlaceId;
  const zone = (id: string | undefined, override: string | null) =>
    override ?? placeTimezone(places, id) ?? trip.timezone;
  const zones = routed
    ? { start: zone(draft.fromPlaceId, draft.startOverride), end: zone(toPlaceId, draft.endOverride) }
    : { start: zone(draft.placeId, draft.startOverride), end: zone(draft.placeId, draft.startOverride) }; // prettier-ignore
  const written: LegTimes = draft.legs[0] ?? { start: '', end: '' };
  const leg = journey ? withResolvedDays([written], (_, edge) => zones[edge])[0] : written;
  return { routed, journey, toPlaceId, zones, leg };
}

export interface ImportedWhen {
  date: string;
  time: string;
  endDate: string;
}

export function importedWhen(
  { draft }: ImportedBooking,
  places: Place[],
  trip: Pick<Trip, 'timezone'>,
): ImportedWhen {
  if (!hasSpanSchedule(draft.type)) {
    return { date: draft.date, time: draft.start, endDate: '' };
  }
  const { leg } = settled(draft, places, trip);
  return { date: dayOf(leg.start), time: timeOf(leg.start), endDate: dayOf(leg.end) };
}

export const importedRoute = ({ draft, names }: ImportedBooking, places: Place[]) => ({
  from: placeName(places, draft.fromPlaceId) ?? names.from,
  to: placeName(places, draft.toPlaceId) ?? names.to,
});

export function importedTitle(item: ImportedBooking, places: Place[]): string {
  const { draft, names } = item;
  const label = t.index.bookingType[draft.type];
  if (titlesFromRoute(draft.type)) {
    const { from, to } = importedRoute(item, places);
    return effectiveTitle(routeTitle(from ?? '', to ?? ''), label);
  }
  if (carriesRoute(draft.type)) return effectiveTitle(draft.provider, label);
  return effectiveTitle(
    draft.title, placeDerivedTitle(places, draft.placeId), names.place, label,
  ); // prettier-ignore
}

/** What to say under an imported booking, and whether it can be added as it is. `blocking` is for
 *  what the form would refuse, and for a day that would be lost: an event of a stay or a journey
 *  is saved only with its hour. */
export function importedProblems(
  item: ImportedBooking,
  places: Place[],
  trip: Pick<Trip, 'timezone' | 'startDate' | 'endDate'>,
): {
  blocking: string;
  note: string;
  inSchedule: boolean;
  /** The hours it cannot be added without, when nothing else is wrong with its schedule. */
  missing: { edge: 'start' | 'end'; label: string }[];
} {
  const { draft } = item;
  const words = t.index.bookingImport;
  const labels = timingLabels(draft.type);
  const { routed, journey, zones, leg } = settled(draft, places, trip);
  const blocking: string[] = [];
  const notes: string[] = [];
  const missing: { edge: 'start' | 'end'; label: string }[] = [];
  const noHour = (edge: 'start' | 'end') => {
    const label = words.noTime(plainTimingLabel(labels[edge]));
    missing.push({ edge, label });
    return label;
  };
  const outside = (value: string) => dateOutOfTripRange(value, trip.startDate, trip.endDate);

  if (hasSpanSchedule(draft.type)) {
    const [start, end] = [leg.start, leg.end];
    if (outside(start) || (!journey && outside(end))) blocking.push(t.index.form.dateOutOfRange);
    if (!start) (end ? blocking : notes).push(words.noDate);
    else if (!timeOf(start)) noHour('start');
    if (start && !timeOf(end)) {
      if (dayOf(end) && !journey) noHour('end');
      else notes.push(words.noTime(plainTimingLabel(labels.end)));
    }
    if (timeOf(start) && timeOf(end)) {
      const at = (value: string, zone: string) =>
        Date.parse(zonedIso(dayOf(value), timeOf(value), zone));
      if (at(end, zones.end) <= at(start, zones.start)) {
        blocking.push(t.index.form.endBeforeStart);
      }
    }
  } else {
    if (outside(draft.date)) blocking.push(t.index.form.dateOutOfRange);
    if (!draft.date) notes.push(words.noDate);
    else if (!draft.start) notes.push(words.noStartTime);
  }

  // What the schedule's own step of the form is the place to fix.
  const inSchedule = blocking.length > 0 || missing.length > 0;

  if (journey) {
    if (!draft.fromPlaceId && !draft.toPlaceId) blocking.push(t.index.form.routeRequired);
    else if (!draft.fromPlaceId) notes.push(words.noOrigin);
    else if (!draft.toPlaceId) notes.push(words.noDestination);
  } else if (routed ? !draft.fromPlaceId : !draft.placeId) {
    notes.push(words.noPlace);
  }

  const said = (list: string[]) => [...new Set(list)].join(` ${DOT_SEPARATOR} `);
  return {
    inSchedule,
    missing,
    blocking: said(blocking),
    note: said(notes),
  };
}

/** The write the booking form would make for this draft. `booking-import.test.tsx` holds the two
 *  to each other. `placeId` turns an id of ours into the one the trip gave the place. */
export function importedInput(
  item: ImportedBooking,
  places: Place[],
  trip: Pick<Trip, 'timezone'>,
  placeId: (id: string | undefined) => string | undefined,
): CreateBookingInput {
  const { draft } = item;
  const { type, kind, icon } = draft;
  const category = BOOKING_TYPE_TO_CATEGORY[type];
  const { routed, toPlaceId, zones, leg } = settled(draft, places, trip);
  const seed = hasSpanSchedule(type)
    ? buildSpanSeed(
        {
          startAt: leg.start,
          endAt: leg.end,
          kind,
          icon,
          category,
          ...(!routed && { startWindow: draft.startWindow, endWindow: draft.endWindow }),
        },
        zones.start,
        zones.end,
      )
    : buildEventSeed(
        { date: draft.date, start: draft.start, end: draft.end, kind, icon, category },
        zones.start,
      );
  const hotel = type === BOOKING_TYPE.HOTEL;
  return {
    type,
    title: importedTitle(item, places),
    confirmationCode: draft.code.trim(),
    provider: draft.provider.trim(),
    flightNumber: draft.flightNumber.trim(),
    gate: draft.gate.trim(),
    details: mergeBookingDetails(undefined, {
      room: hotel ? draft.room : undefined,
      wifiNetwork: hotel ? draft.wifiNetwork : undefined,
      wifiPassword: hotel ? draft.wifiPassword : undefined,
    }),
    ...(routed
      ? { fromPlaceId: placeId(draft.fromPlaceId), toPlaceId: placeId(toPlaceId) }
      : { placeId: placeId(draft.placeId) }),
    ...(draft.startOverride && { startDisplayTimezone: draft.startOverride }),
    ...(routed && draft.endOverride && { endDisplayTimezone: draft.endOverride }),
    event: seed && { ...seed, id: generateId() },
  };
}

/** The places these bookings use that the trip must be given first. */
export function placesToSave(items: ImportedBooking[], found: Place[]): Place[] {
  const used = new Set(
    items.flatMap(({ draft }) => [draft.fromPlaceId, draft.toPlaceId, draft.placeId]),
  );
  return found.filter((place) => used.has(place.id));
}

export const foundPlaceInput = ({
  googlePlaceId,
  name,
  address,
  lat,
  lng,
}: Place): ResolvePlaceInput => ({
  googlePlaceId: googlePlaceId!,
  details: { name, address, lat, lng },
});

/** The same list without one booking, also on the files that were linked to it. */
export const withoutItem = (state: BookingImportState, id: string): BookingImportState => ({
  ...state,
  items: state.items.filter((item) => item.id !== id),
  files: state.files.map((file) => ({ ...file, links: file.links.filter((one) => one !== id) })),
});

/** An hour the confirmation left out, filled in on the list. */
export const withTime = (
  item: ImportedBooking,
  edge: 'start' | 'end',
  time: string,
): ImportedBooking => {
  const leg = item.draft.legs[0];
  return {
    ...item,
    draft: {
      ...item.draft,
      legs: [{ ...leg, [edge]: join(dayOf(leg[edge]), time) }],
      ...(edge === 'end' && { endTouched: true }),
    },
  };
};
