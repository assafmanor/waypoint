import { Injectable } from '@nestjs/common';
import {
  MULTI_ZONE_COUNTRIES,
  type DestinationResult,
  type PlacePrediction,
  type ResolveDestinationInput,
  type SearchPlacesInput,
} from '@waypoint/shared';
import { zoneAt } from '../common/geo-zone';
import {
  DESTINATION_PRIMARY_TYPES,
  GooglePlacesClient,
  type PlaceExtent,
} from './google-places.client';

const MAX_REMEMBERED_EXTENTS = 500;

/**
 * Trip-agnostic destination resolution (ADR-0113): the creation-time counterpart
 * to the trip-scoped `PlacesService`. No trip exists yet, so there is nothing to
 * persist and no `(tripId, googlePlaceId)` dedup — it is a pure relay to Google +
 * a `geo-tz` zone derivation. Rate-limiting is per-user (the throttler guard keys
 * on the actor when there's no `tripId`).
 */
@Injectable()
export class DestinationsService {
  /** A country does not move, so one lookup lasts until the server restarts. */
  private readonly extents = new Map<string, PlaceExtent>();

  constructor(private readonly google: GooglePlacesClient) {}

  /** How far a destination reaches: its point alone does not tell a city from a country. */
  async extent(googlePlaceId: string): Promise<PlaceExtent> {
    const known = this.extents.get(googlePlaceId);
    if (known) return known;
    const extent = await this.google.extent(googlePlaceId);
    this.extents.set(googlePlaceId, extent);
    if (this.extents.size > MAX_REMEMBERED_EXTENTS) {
      this.extents.delete(this.extents.keys().next().value!);
    }
    return extent;
  }

  /** Geo-type-restricted autocomplete (cities / regions / countries, ADR-0113 §1). */
  search(input: SearchPlacesInput): Promise<PlacePrediction[]> {
    return this.google.autocomplete(input.input, input.sessionToken, DESTINATION_PRIMARY_TYPES);
  }

  /** Geocode the pick into its point + country + derived zone (ADR-0113 §2/§4). */
  async resolve(input: ResolveDestinationInput): Promise<DestinationResult> {
    const geo = await this.google.geocode(input.googlePlaceId, input.sessionToken);
    const timezone = zoneAt(geo.lat, geo.lng);
    const candidateZones = geo.countryCode ? MULTI_ZONE_COUNTRIES[geo.countryCode] : undefined;
    return {
      googlePlaceId: geo.googlePlaceId,
      name: geo.name,
      countryCode: geo.countryCode,
      lat: geo.lat,
      lng: geo.lng,
      timezone,
      candidateZones,
    };
  }
}
