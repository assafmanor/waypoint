import { Injectable } from '@nestjs/common';
import {
  BOOKING_TYPE,
  placeSearchKindFor,
  titlesFromRoute,
  type BookingImport,
  type PlaceSearchKind,
  type ProposedBooking,
  type ProposedPlace,
} from '@waypoint/shared';
import type { AiPart } from '../ai/ai-provider';
import { AiService } from '../ai/ai.service';
import { PlaceFinderService } from '../assistant/write/place-finder.service';
import { ToolProblem } from '../assistant/write/tool-problem';
import { WriteTripService, type WriteTrip } from '../assistant/write/write-trip.service';
import { zoneAt } from '../common/geo-zone';
import { PrismaService } from '../prisma/prisma.service';
import { toTripDto } from '../trips/trips.mapper';
import {
  clean,
  existingBooking,
  factsOf,
  joined,
  asPossibleFlight,
  type DocumentedFacts,
  type ZonedPoint,
} from './facts';
import type { Reading } from './read-confirmation';

/** More than one confirmation holds, and each can cost place lookups. */
const MAX_BOOKINGS = 20;
const MAX_PLACE_NAME_LENGTH = 200;
/** A phone's upload should not wait on eight readings in a row, nor Google see them as a burst. */
const READ_AT_ONCE = 3;

function pointOf(place: ProposedPlace | undefined, trip: WriteTrip): ZonedPoint | undefined {
  const at = place?.found ?? trip.evidence.places.find(({ id }) => id === place?.placeId);
  if (at?.lat === undefined || at.lng === undefined) return undefined;
  const timezone = at.timezone ?? zoneAt(at.lat, at.lng);
  return timezone ? { lat: at.lat, lng: at.lng, timezone } : undefined;
}

/**
 * Reads confirmations into bookings for the person to check (ADR-0247). Saves nothing: the
 * client adds what they keep through the ordinary writes. The places go through the finder the
 * assistants' tools use, so both pin only a clear match.
 */
@Injectable()
export class BookingImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
    private readonly trips: WriteTripService,
    private readonly finder: PlaceFinderService,
  ) {}

  /** The documents are functions so that only the ones being read are held encoded. Each is read
   *  on its own: that is what was measured, and it says which document holds which booking. */
  async read(tripId: string, userId: string, documents: (() => AiPart)[]): Promise<BookingImport> {
    const row = await this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    const trip = await this.trips.load(toTripDto(row));
    const readings = await this.readAll(userId, trip, documents);
    const failure = readings.find((one) => one.status === 'rejected')?.reason;
    const read = readings.map((one) => (one.status === 'fulfilled' ? one.value : undefined));

    const all = joined(
      read.map((one) => (one?.kind === 'booking' ? one.bookings.map(factsOf) : [])),
    ).slice(0, MAX_BOOKINGS);
    if (all.length === 0 && failure) throw failure;
    // One after another and remembered by name: a return flight names both airports twice.
    const looked = new Map<string, ProposedPlace>();
    const bookings: ProposedBooking[] = [];
    for (const one of all) bookings.push(await this.propose(trip, userId, one, looked));
    const cancelled = read.some((one) => one?.kind === 'cancellation');
    return {
      kind: bookings.length > 0 ? 'booking' : cancelled ? 'cancellation' : 'not-a-booking',
      documents: read.map((one) => {
        const traveller = clean(one?.traveller ?? null);
        return { kind: one?.kind ?? 'unread', ...(traveller && { traveller }) };
      }),
      bookings,
    };
  }

  private async readAll(
    userId: string,
    trip: WriteTrip,
    documents: (() => AiPart)[],
  ): Promise<PromiseSettledResult<Reading>[]> {
    const readings: PromiseSettledResult<Reading>[] = [];
    for (let at = 0; at < documents.length; at += READ_AT_ONCE) {
      const group = documents.slice(at, at + READ_AT_ONCE);
      readings.push(
        ...(await Promise.allSettled(
          group.map((confirmation) =>
            this.ai.run(userId, 'bookingImport', { trip, confirmation: confirmation() }),
          ),
        )),
      );
    }
    return readings;
  }

  private async propose(
    trip: WriteTrip,
    userId: string,
    { facts: { place, from, to, ...facts }, documents }: DocumentedFacts,
    looked: Map<string, ProposedPlace>,
  ): Promise<ProposedBooking> {
    const journey = titlesFromRoute(facts.type);
    const kind = placeSearchKindFor(facts.type);
    const find = (name: string | undefined) =>
      name ? this.place(trip, userId, name, { anywhere: journey, kind }, looked) : undefined;
    // The finder reads what comes after a comma as the area.
    const spot = [facts.title, place].filter(Boolean).join(', ');
    // A company's counter is not findable by a town's name alone.
    const counter = (name: string | undefined) =>
      name && facts.type === BOOKING_TYPE.CAR && facts.provider
        ? `${facts.provider} ${name}`
        : name;
    const read: ProposedBooking = {
      ...facts,
      documents,
      ...(spot && { place: await find(spot) }),
      ...(from && { from: await find(counter(from)) }),
      ...(to && { to: await find(counter(to)) }),
    };
    const booking = asPossibleFlight(read, pointOf(read.from, trip), pointOf(read.to, trip));
    const existingBookingId = existingBooking(booking, trip.evidence);
    return { ...booking, ...(existingBookingId && { existingBookingId }) };
  }

  private async place(
    trip: WriteTrip,
    userId: string,
    fullName: string,
    options: { anywhere: boolean; kind?: PlaceSearchKind },
    looked: Map<string, ProposedPlace>,
  ): Promise<ProposedPlace> {
    const name = fullName.slice(0, MAX_PLACE_NAME_LENGTH);
    const key = `${options.kind ?? ''}:${name}`;
    const known = looked.get(key);
    if (known) return known;
    const place = await this.look(trip, userId, name, options);
    looked.set(key, place);
    return place;
  }

  private async look(
    trip: WriteTrip,
    userId: string,
    name: string,
    options: { anywhere: boolean; kind?: PlaceSearchKind },
  ): Promise<ProposedPlace> {
    try {
      const match = await this.finder.match(trip, userId, { name }, options);
      if (match.kind === 'in-trip') return { name, placeId: match.place.id };
      if (match.kind === 'name-only') return { name };
      const { result } = match;
      const saved = trip.evidence.places.find(
        (place) => place.googlePlaceId === result.googlePlaceId,
      );
      if (saved) return { name, placeId: saved.id };
      return { name, found: { ...result, timezone: zoneAt(result.lat, result.lng) } };
    } catch (err) {
      // Several places fit, and only the person can tell which. They pick it in the form.
      if (err instanceof ToolProblem) return { name };
      throw err;
    }
  }
}
