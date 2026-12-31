import { matchesAnyTerm, normalizeSearchTerm } from '@waypoint/shared';
import { tripToday } from '../common/trip-day.util';
import type { PrismaService } from '../prisma/prisma.service';
import { toDateOnly } from '../trips/trips.mapper';
import type { AssistantCaller } from './assistant-tool';

/** The parts of a connection that decide which trips it reaches. */
export type AssistantTripScope = Pick<AssistantCaller, 'userId' | 'allTrips' | 'tripIds'>;

export interface AssistantTrip {
  id: string;
  name: string;
  destination: string;
  startDate: string;
  endDate: string;
  timezone: string;
}

/**
 * The trips this connection may see: the person is still a member, the trip's admin has not
 * turned assistants off, and the person did not leave it out when connecting. Read on every
 * request, so each of those takes effect at once.
 */
export async function assistantTrips(
  prisma: PrismaService,
  scope: AssistantTripScope,
): Promise<AssistantTrip[]> {
  const trips = await prisma.trip.findMany({
    where: {
      memberships: { some: { userId: scope.userId } },
      assistantsAllowed: true,
      ...(scope.allTrips ? {} : { id: { in: scope.tripIds } }),
    },
    orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      destination: true,
      startDate: true,
      endDate: true,
      timezone: true,
    },
  });
  return trips.map((trip) => ({
    ...trip,
    startDate: toDateOnly(trip.startDate),
    endDate: toDateOnly(trip.endDate),
  }));
}

export type TripChoice =
  | { kind: 'chosen'; trip: AssistantTrip }
  /** The assistant has to ask the person which of these they mean. */
  | { kind: 'ask'; reason: 'several' | 'no-match' | 'none-current'; trips: AssistantTrip[] }
  | { kind: 'no-trips' };

/**
 * Which trip a request is about (ADR-0245): the one named, else the one happening today where
 * the trip is, else the only upcoming one. Two that fit are a question, never a guess.
 *
 * A name that matches nothing is a question too. Falling through to the current trip would
 * answer about, or change, a trip the person did not mean.
 *
 * @param trips from `assistantTrips`, so a trip the connection may not see is never named here.
 * @param named the trip's id or what the person called it.
 */
export function chooseTrip(
  trips: AssistantTrip[],
  named: string | undefined,
  now: Date,
): TripChoice {
  if (trips.length === 0) return { kind: 'no-trips' };

  if (named?.trim()) {
    const name = normalizeSearchTerm(named);
    const byId = trips.filter((trip) => trip.id === named.trim());
    const byName = trips.filter((trip) => normalizeSearchTerm(trip.name) === name);
    const byWords = trips.filter(
      (trip) => name !== '' && matchesAnyTerm(named, [trip.name, trip.destination]),
    );
    const found = [byId, byName, byWords].find((matches) => matches.length > 0);
    return found ? oneOf(found) : { kind: 'ask', reason: 'no-match', trips };
  }

  const today = new Map(trips.map((trip) => [trip.id, tripToday(trip.timezone, now)]));
  const current = trips.filter(
    (trip) => trip.startDate <= today.get(trip.id)! && today.get(trip.id)! <= trip.endDate,
  );
  if (current.length > 0) return oneOf(current);
  const upcoming = trips.filter((trip) => trip.startDate > today.get(trip.id)!);
  if (upcoming.length > 0) return oneOf(upcoming);
  return { kind: 'ask', reason: 'none-current', trips };
}

const oneOf = (trips: AssistantTrip[]): TripChoice =>
  trips.length === 1
    ? { kind: 'chosen', trip: trips[0] }
    : { kind: 'ask', reason: 'several', trips };
