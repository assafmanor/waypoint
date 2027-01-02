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
import { existingBooking, factsOf, isSameReading, type BookingFacts } from './facts';

/** More than one confirmation holds, and each can cost place lookups. */
const MAX_BOOKINGS = 20;
const MAX_PLACE_NAME_LENGTH = 200;

/**
 * Reads one confirmation into bookings for the person to check (ADR-0247). Saves nothing: the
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

  async read(tripId: string, userId: string, confirmation: AiPart): Promise<BookingImport> {
    const row = await this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
    const trip = await this.trips.load(toTripDto(row));
    const { kind, bookings } = await this.ai.run(userId, 'bookingImport', { trip, confirmation });
    if (kind !== 'booking') return { kind, bookings: [] };

    const facts = bookings
      .map(factsOf)
      .filter((one, i, all) => all.findIndex((other) => isSameReading(one, other)) === i)
      .slice(0, MAX_BOOKINGS);
    // One after another and remembered by name: a return flight names both airports twice.
    const looked = new Map<string, ProposedPlace>();
    const proposed: ProposedBooking[] = [];
    for (const one of facts) proposed.push(await this.propose(trip, userId, one, looked));
    return { kind: proposed.length > 0 ? 'booking' : 'not-a-booking', bookings: proposed };
  }

  private async propose(
    trip: WriteTrip,
    userId: string,
    { place, from, to, ...facts }: BookingFacts,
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
    const booking: ProposedBooking = {
      ...facts,
      ...(spot && { place: await find(spot) }),
      ...(from && { from: await find(counter(from)) }),
      ...(to && { to: await find(counter(to)) }),
    };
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
