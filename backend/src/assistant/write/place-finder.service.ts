import { Inject, Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import {
  haversineMeters,
  normalizeSearchTerm,
  type GeoBounds,
  type LatLng,
  type Place,
  type PlaceResult,
} from '@waypoint/shared';
import { z } from 'zod';
import {
  ASSISTANT_PLACE_LOOKUPS_PER_DAY,
  DEFAULT_ASSISTANT_PLACE_LOOKUPS_PER_DAY,
  envInt,
} from '../../common/env';
import { DAY_TTL_MS } from '../../places/places-throttler.guard';
import { PlacesService } from '../../places/places.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ToolProblem } from './tool-problem';
import type { WriteTrip } from './write-trip.service';

export const placeInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe('The place as people write it, with its area or city: "Ichiran, Shibuya".'),
  choice: z
    .string()
    .max(300)
    .optional()
    .describe('The choice value of the option the person picked from an earlier placeOptions.'),
  withoutPin: z
    .boolean()
    .optional()
    .describe('Save the name with no map pin. Only when the person says none of the options fits.'),
});
export type PlaceInput = z.infer<typeof placeInputSchema>;

export interface FoundPlace {
  place: Place;
  /** Why there is no pin, when there is none. */
  withoutPin?: string;
}

/** What a name turned out to be, before anything is saved. */
export type PlaceMatch =
  | { kind: 'in-trip'; place: Place }
  | { kind: 'found'; result: LocatedResult }
  | { kind: 'name-only'; withoutPin: string };

/** Day trips from a base are normal; the same name in another country is not. */
const NEAR_TRIP_METERS = 100_000;
/** Half the side of the box a search leans towards, in degrees: about 50 km. */
const BIAS_DEGREES = 0.5;
const MAX_OPTIONS = 3;
const MAX_REMEMBERED_OPTIONS = 1000;

const NO_MATCH = 'No matching place was found, so it has no map pin.';
const LIMIT_REACHED =
  "Today's limit for place lookups was reached, so it has no map pin. It can be pinned in Travelive.";
const LOOKUP_FAILED = 'The place could not be looked up just now, so it has no map pin.';
const NOT_ASKED = 'Saved without a map pin, as asked.';

export type LocatedResult = PlaceResult & LatLng;
const isLocated = (result: PlaceResult): result is LocatedResult =>
  result.lat !== undefined && result.lng !== undefined;

/**
 * Turns the words an assistant has for a place into a place in the trip, with a map pin
 * (ADR-0245). It pins one clear match, asks when several fit, and otherwise saves the name
 * alone. It never picks between places itself: a wrong pin sends the group to the wrong door.
 */
@Injectable()
export class PlaceFinderService {
  private readonly logger = new Logger(PlaceFinderService.name);
  /** Options already paid for, so picking one costs nothing more. Lost on restart, and then
   *  the assistant is told to look again. */
  private readonly offered = new Map<string, LocatedResult>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly places: PlacesService,
    @Inject(ThrottlerStorage) private readonly hits: ThrottlerStorage,
  ) {}

  /** The place to attach to a new or changed item. Adds it to `trip`, because the zone of the
   *  item's times comes from there. */
  async find(trip: WriteTrip, userId: string, input: PlaceInput): Promise<FoundPlace> {
    const found = await this.locate(trip, userId, input);
    const known = trip.evidence.places.filter((place) => place.id !== found.place.id);
    trip.evidence.places = [...known, found.place];
    return found;
  }

  /** Gives a place that is already in the trip its pin. */
  async pin(trip: WriteTrip, userId: string, place: Place, input: PlaceInput): Promise<Place> {
    const match = input.choice
      ? this.chosen(userId, input.choice)
      : await this.search(trip, userId, input.name);
    if (typeof match === 'string') throw new ToolProblem(match);
    return this.save(trip, userId, match, place.id);
  }

  private async locate(trip: WriteTrip, userId: string, input: PlaceInput): Promise<FoundPlace> {
    const match = await this.match(trip, userId, input);
    if (match.kind === 'in-trip') return { place: match.place };
    if (match.kind === 'found') return { place: await this.save(trip, userId, match.result) };
    return {
      place: await this.places.create(trip.id, userId, { name: input.name }),
      withoutPin: match.withoutPin,
    };
  }

  /** `find` without saving, for a change that still waits for the person (ADR-0245).
   *  @param anywhere for the ends of a journey: the airport at home is far from every trip. */
  async match(
    trip: WriteTrip,
    userId: string,
    input: PlaceInput,
    anywhere = false,
  ): Promise<PlaceMatch> {
    const inTrip = trip.evidence.places;
    if (input.choice) {
      const existing = inTrip.find((place) => place.id === input.choice);
      if (existing) return { kind: 'in-trip', place: existing };
      return { kind: 'found', result: this.chosen(userId, input.choice) };
    }

    const name = normalizeSearchTerm(input.name);
    const same = inTrip.filter((place) =>
      [place.name, place.nickname].some((label) => label && normalizeSearchTerm(label) === name),
    );
    if (same.length === 1) return { kind: 'in-trip', place: same[0] };
    if (same.length > 1) {
      throw ask(
        same.map((place) => ({
          choice: place.id,
          name: trip.redact(place.name),
          address: place.address && trip.redact(place.address),
        })),
      );
    }

    const match = input.withoutPin
      ? NOT_ASKED
      : await this.search(trip, userId, input.name, anywhere);
    return typeof match === 'string'
      ? { kind: 'name-only', withoutPin: match }
      : { kind: 'found', result: match };
  }

  /** The one clear match, or why there is none to pin. Throws the question when it is the
   *  person who has to choose. */
  private async search(
    trip: WriteTrip,
    userId: string,
    name: string,
    anywhere = false,
  ): Promise<LocatedResult | string> {
    const { destinationPoint: center } = trip;
    if (!(await this.takeLookup(userId))) return LIMIT_REACHED;
    let results: LocatedResult[];
    try {
      const found = await this.places.searchPlacesText({
        // With no point to lean towards, the destination's name is the only hint there is.
        input: (center ? name : `${name}, ${trip.destination}`).slice(0, 200),
        ...(center && { bias: boxAround(center) }),
      });
      results = found.filter(isLocated);
    } catch (err) {
      this.logger.warn(`Place lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      return LOOKUP_FAILED;
    }
    if (results.length === 0) return NO_MATCH;

    const anchors = await this.anchors(trip);
    const near = results.filter((result) =>
      anchors.some((anchor) => haversineMeters(anchor, result) <= NEAR_TRIP_METERS),
    );
    const clear = clearMatch(near, name) ?? (anywhere ? clearMatch(results, name) : undefined);
    if (clear) return clear;

    const options = (near.length > 0 ? near : results).slice(0, MAX_OPTIONS);
    options.forEach((option) => this.remember(userId, option));
    throw ask(
      options.map((option) => ({
        choice: option.googlePlaceId,
        name: option.primaryText,
        address: option.secondaryText,
        ...(near.length === 0 && { farFromTrip: true }),
      })),
    );
  }

  /** The option a person picked. Only one this server offered: an id from anywhere else
   *  would let an assistant put any pin under any name. */
  private chosen(userId: string, choice: string): LocatedResult {
    const option = this.offered.get(`${userId}:${choice}`);
    if (option) return option;
    throw new ToolProblem(
      'That choice is no longer available. Call again with only the name to get new options.',
    );
  }

  /** Adds a found place to the trip, or gives the one already there. */
  save(
    trip: WriteTrip,
    userId: string,
    match: LocatedResult,
    enrichPlaceId?: string,
  ): Promise<Place> {
    return this.places.resolvePlace(trip.id, userId, {
      googlePlaceId: match.googlePlaceId,
      enrichPlaceId,
      details: {
        name: match.primaryText,
        address: match.secondaryText,
        lat: match.lat,
        lng: match.lng,
      },
    });
  }

  /** Where this trip is: its destination and what it already has on the map. Not the two ends
   *  of a flight, or a café at home would count as near. */
  private async anchors(trip: WriteTrip): Promise<LatLng[]> {
    const pinned = await this.prisma.place.findMany({
      where: {
        tripId: trip.id,
        lat: { not: null },
        lng: { not: null },
        bookingsFrom: { none: {} },
        bookingsTo: { none: {} },
      },
      select: { lat: true, lng: true },
    });
    return [
      ...(trip.destinationPoint ? [trip.destinationPoint] : []),
      ...pinned.map(({ lat, lng }) => ({ lat: lat!, lng: lng! })),
    ];
  }

  /** Counts one paid lookup, and says whether it is within the person's day. The storage is
   *  the one the Places routes use, so a restart starts the count again. */
  private async takeLookup(userId: string): Promise<boolean> {
    const limit = envInt(ASSISTANT_PLACE_LOOKUPS_PER_DAY, DEFAULT_ASSISTANT_PLACE_LOOKUPS_PER_DAY);
    // The name carries the person as well as the key: when one block ends, this storage
    // cancels the pending countdowns of everyone who shares the name.
    const name = `assistant-place-lookup:${userId}`;
    const { isBlocked } = await this.hits.increment(name, DAY_TTL_MS, limit, DAY_TTL_MS, name);
    return !isBlocked;
  }

  private remember(userId: string, option: LocatedResult): void {
    const key = `${userId}:${option.googlePlaceId}`;
    this.offered.delete(key);
    this.offered.set(key, option);
    if (this.offered.size > MAX_REMEMBERED_OPTIONS) {
      this.offered.delete(this.offered.keys().next().value!);
    }
  }
}

const ask = (placeOptions: Record<string, unknown>[]): ToolProblem =>
  new ToolProblem(
    placeOptions.length === 1
      ? 'Not saved yet. Ask the person if this is the place, then call again with its choice value.'
      : 'Not saved yet. Several places fit. Ask the person which one, then call again with its choice value.',
    { placeOptions },
  );

const boxAround = ({ lat, lng }: LatLng): GeoBounds => ({
  south: lat - BIAS_DEGREES,
  north: lat + BIAS_DEGREES,
  west: lng - BIAS_DEGREES,
  east: lng + BIAS_DEGREES,
});

/**
 * One result is clear when it is the only one near the trip and nothing says it is another
 * place. Among several, only when a single one carries exactly the name asked for and no other
 * contains it, since "Ichiran" beside "Ichiran Shinjuku" is still a choice of branch.
 */
export function clearMatch(near: LocatedResult[], asked: string): LocatedResult | undefined {
  if (near.length === 1) return couldBe(near[0], asked) ? near[0] : undefined;
  const name = words(asked).join(' ');
  const nameOf = (result: LocatedResult) => words(result.primaryText).join(' ');
  const named = near.filter((result) => nameOf(result).includes(name));
  return named.length === 1 && nameOf(named[0]) === name ? named[0] : undefined;
}

const words = (text: string): string[] =>
  normalizeSearchTerm(text)
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter(Boolean);

const LATIN = /\p{Script=Latin}/u;
const HEBREW = /\p{Script=Hebrew}/u;

/** False when the names can be compared and share no telling word. Google answers in Hebrew
 *  where it can, and a name in another alphabet proves nothing either way. The area does not
 *  count: any café in Shibuya shares "Shibuya" with the one that was asked for. */
function couldBe(result: LocatedResult, asked: string): boolean {
  const name = asked.split(',')[0];
  const found = result.primaryText;
  const comparable = [LATIN, HEBREW].some((script) => script.test(name) && script.test(found));
  if (!comparable) return true;
  const area = new Set(words(result.secondaryText ?? ''));
  const telling = words(name).filter((word) => !area.has(word));
  const foundWords = new Set(words(found));
  return (telling.length > 0 ? telling : words(name)).some((word) => foundWords.has(word));
}
