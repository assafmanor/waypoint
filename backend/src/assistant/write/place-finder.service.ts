import { Inject, Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import {
  boundsIncludePoint,
  haversineMeters,
  normalizeSearchTerm,
  PLACE_SEARCH_KIND,
  type GeoBounds,
  type LatLng,
  type Place,
  type PlaceResult,
  type PlaceSearchKind,
} from '@waypoint/shared';
import { z } from 'zod';
import {
  ASSISTANT_PLACE_LOOKUPS_PER_DAY,
  DEFAULT_ASSISTANT_PLACE_LOOKUPS_PER_DAY,
  envInt,
} from '../../common/env';
import { DAY_TTL_MS } from '../../places/places-throttler.guard';
import { DestinationsService } from '../../places/destinations.service';
import type { PlaceExtent } from '../../places/google-places.client';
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

interface SearchOptions {
  anywhere?: boolean;
  kind?: PlaceSearchKind;
}

const AIRPORT_CODE = /(^|[^\p{L}])[A-Z]{3}($|[^\p{L}])/u;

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
    private readonly destinations: DestinationsService,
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
   *  @param options.anywhere for the ends of a journey: the airport at home is far from every trip.
   *  @param options.kind what the place has to be, when the booking says so. */
  async match(
    trip: WriteTrip,
    userId: string,
    input: PlaceInput,
    options: SearchOptions = {},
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
      : await this.search(trip, userId, input.name, options);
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
    { anywhere = false, kind }: SearchOptions = {},
  ): Promise<LocatedResult | string> {
    const { destinationPoint: center } = trip;
    if (!(await this.takeLookup(userId))) return LIMIT_REACHED;
    const extent = await this.extent(trip);
    const wide = center !== undefined && extent !== undefined && isWide(center, extent);
    let results: LocatedResult[];
    try {
      const found = await this.places.searchPlacesText({
        // With no point to lean towards, the destination's name is the only hint there is.
        input: (center ? name : `${name}, ${trip.destination}`).slice(0, 200),
        ...(center && { bias: wide ? extent.bounds : boxAround(center) }),
        ...(kind && { kind }),
      });
      results = found.filter(isLocated);
    } catch (err) {
      this.logger.warn(`Place lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      return LOOKUP_FAILED;
    }
    if (results.length === 0) return NO_MATCH;
    // An airport's code names one airport in the world, and is rarely part of what Google calls it.
    if (kind === PLACE_SEARCH_KIND.AIRPORT && AIRPORT_CODE.test(name) && results.length === 1) {
      return results[0];
    }

    const anchors = await this.anchors(trip, wide);
    const near = results.filter(
      (result) =>
        anchors.some((anchor) => haversineMeters(anchor, result) <= NEAR_TRIP_METERS) ||
        (wide && isInside(result, extent, trip.destinationCountryCode)),
    );
    // Across a whole country an exact name proves little: the one called just "Khinkali House"
    // is no likelier than its namesakes, so only a lone result is clear, and only when it carries
    // the whole name: "Narikala Hill" is not the fortress. With the size unknown, nothing is.
    const sizeKnown = center === undefined || extent !== undefined;
    const clearNear = sizeKnown ? await this.clearMatch(near, name, wide) : undefined;
    const clear = clearNear ?? (anywhere ? await this.clearMatch(results, name) : undefined);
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

  /** A lone result is clear when its name fits what was asked. Across a wide destination
   *  nothing else is. */
  private async clearMatch(
    near: LocatedResult[],
    asked: string,
    wide = false,
  ): Promise<LocatedResult | undefined> {
    if (near.length !== 1) return wide ? undefined : exactMatch(near, asked);
    return (await this.isNamed(near[0], asked, wide)) ? near[0] : undefined;
  }

  /** Google answers in Hebrew where it can, so a name asked for in Latin letters is compared
   *  with the English one. That costs a Place Details call, and only then. What still cannot be
   *  compared is for the person to confirm. */
  private async isNamed(
    { googlePlaceId, primaryText, secondaryText }: LocatedResult,
    asked: string,
    wholeName: boolean,
  ): Promise<boolean> {
    const fits = nameFits(primaryText, secondaryText, asked, wholeName);
    if (fits !== undefined || !LATIN.test(asked.split(',')[0])) return fits ?? false;
    try {
      const { name, address } = await this.places.englishDetails(googlePlaceId);
      return nameFits(name, address, asked, wholeName) ?? false;
    } catch (err) {
      this.logger.warn(
        `English name lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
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

  /** Undefined when it cannot be told, and then the person is asked instead. */
  private async extent(trip: WriteTrip): Promise<PlaceExtent | undefined> {
    if (!trip.destinationGooglePlaceId) return undefined;
    try {
      return await this.destinations.extent(trip.destinationGooglePlaceId);
    } catch (err) {
      this.logger.warn(
        `Destination size lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }

  /** Where this trip is: its destination and what it already has on the map. Not the two ends
   *  of a flight, or a café at home would count as near. Nor the point of a wide destination,
   *  which is only the middle of the country. */
  private async anchors(trip: WriteTrip, wide: boolean): Promise<LatLng[]> {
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
      ...(trip.destinationPoint && !wide ? [trip.destinationPoint] : []),
      ...pinned.map(({ lat, lng }) => ({ lat: lat!, lng: lng! })),
    ];
  }

  /** Counts one paid lookup, and says whether it is within the person's day. The storage is
   *  the one the Places routes use, so a restart starts the count again. */
  async takeLookup(userId: string): Promise<boolean> {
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

/** A country or region that reaches further than a day trip from its middle. */
function isWide(center: LatLng, { bounds, isCountry }: PlaceExtent): boolean {
  if (!bounds) return isCountry;
  const { south, north, west, east } = bounds;
  return [south, north].some((lat) =>
    [west, east].some((lng) => haversineMeters(center, { lat, lng }) > NEAR_TRIP_METERS),
  );
}

/** A country's box also covers parts of its neighbours, so there the country code decides. */
function isInside(result: LocatedResult, extent: PlaceExtent, countryCode?: string): boolean {
  if (extent.isCountry && countryCode && result.countryCode) {
    return result.countryCode === countryCode;
  }
  return extent.bounds !== undefined && boundsIncludePoint(extent.bounds, result);
}

/** Among several, a single one that carries exactly the name asked for and that no other
 *  contains, since "Ichiran" beside "Ichiran Shinjuku" is still a choice of branch. */
function exactMatch(near: LocatedResult[], asked: string): LocatedResult | undefined {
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

/** Whether a found name is the one asked for, or undefined when they are in different alphabets
 *  and cannot be compared. The area does not count: any café in Shibuya shares "Shibuya" with the
 *  one that was asked for.
 *  @param wholeName when one shared word is too little and every telling word must be there. */
function nameFits(
  found: string,
  address: string | undefined,
  asked: string,
  wholeName: boolean,
): boolean | undefined {
  const name = asked.split(',')[0];
  const area = new Set(words(address ?? ''));
  const telling = words(name).filter((word) => !area.has(word));
  const foundWords = new Set(words(found));
  const needed = telling.length > 0 ? telling : words(name);
  const isFound = (word: string) => foundWords.has(word);
  if (wholeName ? needed.every(isFound) : needed.some(isFound)) return true;
  const comparable = [LATIN, HEBREW].some((script) => script.test(name) && script.test(found));
  return comparable ? false : undefined;
}
