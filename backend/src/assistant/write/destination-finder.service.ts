import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  normalizeSearchTerm,
  type DestinationResult,
  type PlacePrediction,
} from '@waypoint/shared';
import { DestinationsService } from '../../places/destinations.service';
import { PlaceFinderService } from './place-finder.service';
import { ToolProblem } from './tool-problem';

const MAX_OPTIONS = 5;

export interface DestinationInput {
  destination: string;
  country: string;
  choice?: string;
}

export type FoundDestination = DestinationResult & { timezone: string };

/**
 * Turns the words an assistant has for a destination into the city, region or country the app's
 * own create form would have picked (ADR-0113). A trip never starts without one: its time zone
 * comes from here, and every time in the trip is read against that.
 */
@Injectable()
export class DestinationFinderService {
  private readonly logger = new Logger(DestinationFinderService.name);

  constructor(
    private readonly destinations: DestinationsService,
    private readonly places: PlaceFinderService,
  ) {}

  async find(userId: string, input: DestinationInput): Promise<FoundDestination> {
    if (!(await this.places.takeLookup(userId))) {
      throw new ToolProblem(
        "Today's limit for place lookups was reached, so the trip was not created. The person can create it in Travelive.",
      );
    }
    const sessionToken = randomUUID();
    // The id came from Google, and so does the name saved with it, so a made-up choice can only
    // fail. Unlike a place's, it needs no memory of what was offered.
    if (input.choice) return this.resolve(input.choice, sessionToken);

    const options = await this.attempt(() =>
      this.destinations.search({ input: input.destination, sessionToken }),
    );
    const [first] = options;
    if (!first) {
      throw new ToolProblem(
        'No such city, region or country was found. Ask the person for a larger place nearby.',
      );
    }
    if (options.some((option) => option !== first && looksTheSame(option, first))) {
      throw ask(options);
    }
    const found = await this.resolve(first.googlePlaceId, sessionToken);
    if (found.countryCode !== input.country) throw ask(options);
    // Google gives a whole country no second line. The middle of a wide one says little about
    // the time zone the trip starts in.
    if (found.candidateZones && !first.secondaryText) {
      throw new ToolProblem(
        'The trip was not created yet, because this country has several time zones. Ask the person which city they start in, then call again with that city as the destination.',
      );
    }
    return found;
  }

  private async resolve(googlePlaceId: string, sessionToken: string): Promise<FoundDestination> {
    const found = await this.attempt(() =>
      this.destinations.resolve({ googlePlaceId, sessionToken }),
    );
    const { timezone } = found;
    if (!timezone) throw lookupFailed();
    return { ...found, timezone };
  }

  private async attempt<T>(lookup: () => Promise<T>): Promise<T> {
    try {
      return await lookup();
    } catch (err) {
      this.logger.warn(
        `Destination lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw lookupFailed();
    }
  }
}

const lookupFailed = (): ToolProblem =>
  new ToolProblem(
    'The destination could not be looked up just now, so the trip was not created. Try again with only its name.',
  );

const ask = (options: PlacePrediction[]): ToolProblem =>
  new ToolProblem(
    'The trip was not created yet. Ask the person which destination they mean, then call again with its choice value.',
    {
      destinationOptions: options.slice(0, MAX_OPTIONS).map((option) => ({
        choice: option.googlePlaceId,
        name: option.primaryText,
        area: option.secondaryText,
      })),
    },
  );

/** Two Springfields in one country. Paris in France and Paris in Texas are told apart by the
 *  country instead, which stands last in Google's second line. */
function looksTheSame(a: PlacePrediction, b: PlacePrediction): boolean {
  const country = ({ secondaryText }: PlacePrediction) =>
    normalizeSearchTerm(secondaryText?.split(',').at(-1) ?? '');
  return (
    normalizeSearchTerm(a.primaryText) === normalizeSearchTerm(b.primaryText) &&
    country(a) === country(b)
  );
}
