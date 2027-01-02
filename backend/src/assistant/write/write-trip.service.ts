import { Injectable } from '@nestjs/common';
import {
  redactForAssistant,
  tripZoneCrossings,
  type LatLng,
  type ZoneEvidence,
} from '@waypoint/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { toBookingDto, toEventDto, toPlaceDto } from '../../trips/trips.mapper';
import { currentAssistant } from '../assistant-context';
import type { AssistantCaller } from '../assistant-tool';
import { assistantTrips, chooseTrip, type AssistantTrip } from '../trip-choice';
import { cleanerForTrips, secretValues } from '../read/clean-text';
import { problemOf, ToolProblem } from './tool-problem';

/** The trip a tool call works on, with what its times and places are read against. */
export interface WriteTrip extends AssistantTrip {
  destinationPoint?: LatLng;
  destinationGooglePlaceId?: string;
  destinationCountryCode?: string;
  evidence: ZoneEvidence;
  /** For any words that came from the trip and go back to the assistant. */
  redact(text: string): string;
}

@Injectable()
export class WriteTripService {
  constructor(private readonly prisma: PrismaService) {}

  /** Finds the trip, runs `work` on it, and turns every failure into words. Every answer
   *  names its trip, so the person can see that the right one changed. */
  async withTrip(
    caller: AssistantCaller,
    named: string | undefined,
    work: (trip: WriteTrip) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const choice = chooseTrip(await assistantTrips(this.prisma, caller), named, new Date());
    if (choice.kind === 'no-trips') {
      return {
        problem: 'This connection has no trips it can change. create_trip makes a new one.',
      };
    }
    if (choice.kind === 'ask') {
      const clean = await cleanerForTrips(
        this.prisma,
        choice.trips.map(({ id }) => id),
      );
      return {
        problem: 'Ask the person which trip they mean, then call again with its id.',
        trips: choice.trips.map(({ id, name, startDate, endDate }) => ({
          id,
          name: clean(name),
          startDate,
          endDate,
        })),
      };
    }
    const trip = await this.load(choice.trip);
    const identity = { trip: { id: trip.id, name: trip.redact(trip.name) } };
    try {
      return { ...identity, ...(await work(trip)) };
    } catch (err) {
      return { ...identity, ...problemOf(err) };
    }
  }

  /** One call, one request to undo. An item that fails leaves the others in place and is
   *  reported beside them. `work` gets the id a new item must have, when one was promised. */
  async forEach<T>(
    items: T[],
    label: (item: T) => Record<string, unknown>,
    work: (item: T, id: string | undefined) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const saved: Record<string, unknown>[] = [];
    const notSaved: Record<string, unknown>[] = [];
    const ids = currentAssistant()?.itemIds;
    for (const [i, item] of items.entries()) {
      try {
        saved.push(await work(item, ids?.[i]));
      } catch (err) {
        notSaved.push({ ...label(item), ...problemOf(err) });
      }
    }
    return { saved, notSaved, ...(saved.length > 0 && requestId()) };
  }

  /** Also for the booking import (ADR-0247), which has no assistant behind it. */
  async load(trip: AssistantTrip): Promise<WriteTrip> {
    const [row, evidence] = await Promise.all([
      this.prisma.trip.findUniqueOrThrow({
        where: { id: trip.id },
        select: {
          destinationLat: true,
          destinationLng: true,
          destinationGooglePlaceId: true,
          destinationCountryCode: true,
        },
      }),
      tripEvidence(this.prisma, trip),
    ]);
    const secrets = secretValues(evidence.bookings);
    return {
      ...trip,
      ...(row.destinationLat !== null &&
        row.destinationLng !== null && {
          destinationPoint: { lat: row.destinationLat, lng: row.destinationLng },
        }),
      destinationGooglePlaceId: row.destinationGooglePlaceId ?? undefined,
      destinationCountryCode: row.destinationCountryCode ?? undefined,
      evidence,
      redact: (text) => redactForAssistant(text, secrets),
    };
  }
}

/** A trip's rows as its times and places are read against. */
export async function tripEvidence(
  prisma: PrismaService,
  trip: { id: string; timezone: string },
): Promise<ZoneEvidence> {
  const where = { tripId: trip.id };
  const [eventRows, bookingRows, placeRows] = await Promise.all([
    prisma.event.findMany({ where }),
    prisma.booking.findMany({ where }),
    prisma.place.findMany({ where }),
  ]);
  const events = eventRows.map(toEventDto);
  const bookings = bookingRows.map(toBookingDto);
  const places = placeRows.map(toPlaceDto);
  return {
    events,
    bookings,
    places,
    crossings: tripZoneCrossings(events, bookings, places),
    primaryZone: trip.timezone,
  };
}

/** What undoing this call takes. */
export const requestId = (): { requestId?: string } => ({
  requestId: currentAssistant()?.requestId,
});

/**
 * Refuses to overwrite words the assistant could not see in full. It reads a note with the
 * door code taken out, so writing the note back would delete the code for the whole group.
 */
export function assertNothingHidden(
  trip: WriteTrip,
  current: string | null | undefined,
  next: string | null | undefined,
): void {
  if (next === undefined || !current || trip.redact(current) === current) return;
  throw new ToolProblem(
    'This text holds something hidden from assistants, such as a code, and replacing it would delete it. The person can edit it in Travelive.',
  );
}
