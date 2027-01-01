import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { GeoBounds, PlacePrediction, PlaceResult, PlaceSearchKind } from '@waypoint/shared';
import { isSendableViewport } from '@waypoint/shared';
import { GOOGLE_MAPS_SERVER_KEY, requireEnv } from '../common/env';

const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const PLACE_DETAILS_BASE = 'https://places.googleapis.com/v1/places';

// The app is Hebrew-first (ADR-0009), so ask Google for Hebrew place names +
// Israel-biased ranking. Google returns the Hebrew name where it has one and
// falls back to the local/English name otherwise — the name is then cached on
// the Place row at pick time, so this affects new picks, not already-saved rows.
const PLACES_LANGUAGE_CODE = 'he';
const PLACES_REGION_CODE = 'IL';

/** Cap on the upstream error body we log — enough to carry Google's `error.status`
 *  + message (the diagnostic bit), bounded so a stray large body can't flood logs. */
const MAX_ERROR_BODY_LOG = 500;

/**
 * The Place Details field mask — the single lever that sets the SKU tier we're
 * billed at (ADR-0108 §3). Confirmed against Google's live field→tier list
 * (2026-07-23, ADR-0111): `id` is Essentials, `formattedAddress`/`location` are
 * Essentials, `displayName` is Pro — so this mask bills at the **Pro** tier
 * (~$17/1k, 5,000/mo free), the cheapest tier that still returns a human-readable
 * name. `rating`/`userRatingCount` are **Enterprise**-tier and deliberately left
 * out (ADR-0111): they'd bump every pick to Enterprise (~$20/1k, 1,000/mo free)
 * for a star we don't render until a later phase. Adding them later is a one-line
 * change here — the `Place.rating`/`userRatingsTotal` columns already exist.
 */
const PLACE_DETAILS_FIELD_MASK = ['id', 'displayName', 'formattedAddress', 'location'].join(',');

/**
 * The **Text Search** field mask (ADR-0132 §7). Same four fields as the Details mask
 * above, prefixed with `places.` as that endpoint requires — so it asks for exactly
 * what a result needs to be both a row and a ring, and nothing more.
 *
 * The SKU is Text Search's own, NOT Place Details', and its tier is set by this mask
 * the same way. **Per-1000 prices are deliberately not written down here**: ADR-0108
 * §3's rule is that the field→tier mapping is verified against Google's live list at
 * implementation rather than coded from a remembered mapping, and a stale number in a
 * comment is exactly how that rule gets quietly broken. What IS fixed, and is the
 * reason this endpoint exists: one call returns N results **with** coordinates, where
 * Autocomplete + Details-per-result is one call plus N.
 *
 * `rating`/`userRatingCount` stay out for the same reason as in the Details mask
 * (ADR-0111): they are a higher tier for a star nothing renders yet.
 */
const TEXT_SEARCH_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.location',
  // The same tier as `displayName` and `location` here (checked 2026-12-31), so the country is free.
  'places.addressComponents',
].join(',');

/**
 * **Which Google type each `PlaceSearchKind` restricts to** (field report #6).
 *
 * One entry, and one type per entry, because Text Search's `includedType` **takes exactly
 * one** — Google now distinguishes `airport` from `international_airport` as separate Table-A
 * types, and this endpoint cannot name both. Autocomplete's `includedPrimaryTypes` can (it
 * takes five, and that is what `DESTINATION_PRIMARY_TYPES` uses) — but an Autocomplete
 * prediction carries **no coordinates**, and the surface these results land on draws every
 * candidate as a ring on the canvas (ADR-0168), so covering both types there would cost a
 * Place Details call per rendered result. That is the "a Details call per rendered row"
 * shape ADR-0115 §2 and ADR-0166 §13 have each rejected once. One call with one type wins.
 *
 * The gap that leaves is handled at the caller, not here — see `PlacesService.searchPlacesText`.
 */
const PLACE_SEARCH_KIND_TYPE: Readonly<Record<PlaceSearchKind, string>> = {
  airport: 'airport',
  // **The two ground kinds** (ADR-0203 §8). The same one-type-per-entry constraint applies
  // and bites harder here: Google lists `train_station`, `subway_station`,
  // `light_rail_station`, `bus_station` and `ferry_terminal` as separate Table-A types, so
  // neither entry can name the whole family. `transit_station` is the generic that a station
  // of any mode also carries, which is why a bus or a ferry takes it rather than a list.
  //
  // The gap that leaves is already handled, and by the mechanism that was written for the
  // airport case: `PlacesService.searchPlacesText` re-asks unrestricted when a restricted
  // answer comes back EMPTY. So a rural halt Google does not tag as a station still resolves,
  // at the cost of one extra call on the path that already found nothing.
  train_station: 'train_station',
  transit_station: 'transit_station',
};

/** Cap on results asked for per Text Search call. N results cost ONE call, so this is
 *  not a cost lever — it is a legibility one: these land on the canvas as rings among
 *  the trip's own pins, and a screenful of them reads as noise rather than as an
 *  answer. Google's own default is 20. */
const TEXT_SEARCH_MAX_RESULTS = 8;

/** Geocode field mask for the destination resolve (ADR-0113): swaps
 *  `formattedAddress` for `addressComponents` (both Essentials tier, so this stays
 *  Pro alongside `displayName`) to read the ISO country code off the country
 *  component. */
const GEOCODE_FIELD_MASK = ['id', 'displayName', 'location', 'addressComponents'].join(',');

/** How large a destination is. Without `displayName` this bills at Essentials, the cheapest tier
 *  that has these fields (checked 2026-12-31). */
const EXTENT_FIELD_MASK = ['viewport', 'types'].join(',');

/** Destination autocomplete is restricted to geo place types (ADR-0113 §1) so a
 *  city, region, or whole country resolves — never a business/POI. Kept ≤5 per the
 *  Places API (New) cap on `includedPrimaryTypes`. */
export const DESTINATION_PRIMARY_TYPES = [
  'locality',
  'administrative_area_level_1',
  'administrative_area_level_2',
  'country',
];

/** The subset of the Place Details (New) response we cache on the row. */
export interface PlaceDetails {
  googlePlaceId: string;
  name: string;
  address?: string;
  lat?: number;
  lng?: number;
}

/** A geocoded destination (ADR-0113): the picked place's point + ISO country. */
export interface GeocodedPlace {
  googlePlaceId: string;
  name: string;
  countryCode?: string;
  lat?: number;
  lng?: number;
}

/** How far a destination reaches, which its point alone does not say. */
export interface PlaceExtent {
  bounds?: GeoBounds;
  isCountry: boolean;
}

interface AddressComponent {
  shortText?: string;
  longText?: string;
  types?: string[];
}
const countryCodeOf = (components?: AddressComponent[]): string | undefined =>
  components?.find((c) => c.types?.includes('country'))?.shortText;

// Shapes of the Google responses we read — only the fields the mask requests.
interface AutocompleteResponse {
  suggestions?: {
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } };
    };
  }[];
}
interface TextSearchResponse {
  places?: {
    id?: string;
    displayName?: { text?: string };
    formattedAddress?: string;
    location?: { latitude?: number; longitude?: number };
    addressComponents?: AddressComponent[];
  }[];
}
interface PlaceDetailsResponse {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  addressComponents?: AddressComponent[];
  types?: string[];
  viewport?: {
    low?: { latitude?: number; longitude?: number };
    high?: { latitude?: number; longitude?: number };
  };
}

/**
 * The thin outbound HTTP wrapper for Places API (New) — the only place the server
 * key is held (ADR-0108 §1). All Autocomplete/Text Search/Place Details spend goes through here
 * behind the trip-scoped, membership-guarded, rate-limited proxy routes. Dedup and
 * persistence live in `PlacesService`; this client just talks to Google.
 */
@Injectable()
export class GooglePlacesClient {
  private readonly logger = new Logger(GooglePlacesClient.name);

  private key(): string {
    return requireEnv(GOOGLE_MAPS_SERVER_KEY);
  }

  /** Autocomplete relay. The `sessionToken` groups these keystrokes with the
   *  terminating Place Details pick so Google bills them at $0 (ADR-0108 §1).
   *  `includedPrimaryTypes` restricts results to those place types (ADR-0113 §1
   *  passes the geo-type set for destination search); omitted = unrestricted. */
  async autocomplete(
    input: string,
    sessionToken: string,
    includedPrimaryTypes?: string[],
  ): Promise<PlacePrediction[]> {
    const body = await this.post<AutocompleteResponse>(AUTOCOMPLETE_URL, {
      headers: { 'X-Goog-Api-Key': this.key(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input,
        sessionToken,
        languageCode: PLACES_LANGUAGE_CODE,
        regionCode: PLACES_REGION_CODE,
        ...(includedPrimaryTypes && { includedPrimaryTypes }),
      }),
    });
    return (body.suggestions ?? [])
      .map((s) => s.placePrediction)
      .filter((p): p is NonNullable<typeof p> => Boolean(p?.placeId))
      .map((p) => ({
        googlePlaceId: p.placeId as string,
        primaryText: p.structuredFormat?.mainText?.text ?? p.text?.text ?? '',
        secondaryText: p.structuredFormat?.secondaryText?.text,
      }));
  }

  /** Text Search relay (ADR-0132 §7) — the half that can be drawn. Unlike
   *  `autocomplete` there is **no session token**: this SKU has no session, so each
   *  call is billed on its own, and what it buys is N results that already carry
   *  coordinates. `bias` is the caller's current viewport, which changes ranking and
   *  not price — and which is dropped, never clamped, when Google could not accept it
   *  as a rectangle (field report #34).
   *
   *  `kind` restricts the corpus to one type (field report #6). It is a request parameter,
   *  **not a field-mask entry**, so it moves neither the mask nor the SKU tier ADR-0108 §3
   *  says the mask is the single lever for — a restricted search costs exactly what an
   *  unrestricted one costs. */
  async textSearch(
    input: string,
    bias?: GeoBounds,
    kind?: PlaceSearchKind,
  ): Promise<PlaceResult[]> {
    // **The bias is checked HERE, at the boundary that owns Google's contract** (field report
    // #34): a world view reached this as a rectangle spanning 360°, Google answered
    // `400 INVALID_ARGUMENT`, and an optional ranking hint failed a perfectly valid query. Never
    // trust the client's rectangle enough to make a call already known to be invalid — and never
    // clamp it into a narrower one, for the reason `isSendableViewport` gives.
    const rectangleBias = bias && isSendableViewport(bias) ? bias : undefined;
    if (bias && !rectangleBias) {
      this.logger.debug(`Text Search viewport bias dropped as unsendable: ${JSON.stringify(bias)}`);
    }
    const body = await this.post<TextSearchResponse>(TEXT_SEARCH_URL, {
      headers: {
        'X-Goog-Api-Key': this.key(),
        'Content-Type': 'application/json',
        'X-Goog-FieldMask': TEXT_SEARCH_FIELD_MASK,
      },
      body: JSON.stringify({
        textQuery: input,
        languageCode: PLACES_LANGUAGE_CODE,
        regionCode: PLACES_REGION_CODE,
        maxResultCount: TEXT_SEARCH_MAX_RESULTS,
        // `strictTypeFiltering` is what makes the restriction mean anything: without it
        // `includedType` is a ranking preference, and a hotel next to the airport still
        // comes back — which is the answer field report #6 is against.
        ...(kind && {
          includedType: PLACE_SEARCH_KIND_TYPE[kind],
          strictTypeFiltering: true,
        }),
        ...(rectangleBias && {
          locationBias: {
            rectangle: {
              low: { latitude: rectangleBias.south, longitude: rectangleBias.west },
              high: { latitude: rectangleBias.north, longitude: rectangleBias.east },
            },
          },
        }),
      }),
    });
    return (body.places ?? [])
      .filter((p): p is NonNullable<typeof p> => Boolean(p?.id))
      .map((p) => ({
        googlePlaceId: p.id as string,
        primaryText: p.displayName?.text ?? '',
        secondaryText: p.formattedAddress,
        lat: p.location?.latitude,
        lng: p.location?.longitude,
        countryCode: countryCodeOf(p.addressComponents),
      }));
  }

  /** Terminating Place Details call (spends one Pro-tier SKU, ADR-0108 §3). The
   *  same `sessionToken` as the searches closes the session so those bill at $0. */
  async placeDetails(
    googlePlaceId: string,
    sessionToken?: string,
    languageCode = PLACES_LANGUAGE_CODE,
  ): Promise<PlaceDetails> {
    const url = new URL(`${PLACE_DETAILS_BASE}/${encodeURIComponent(googlePlaceId)}`);
    if (sessionToken) url.searchParams.set('sessionToken', sessionToken);
    url.searchParams.set('languageCode', languageCode);
    url.searchParams.set('regionCode', PLACES_REGION_CODE);
    const body = await this.get<PlaceDetailsResponse>(url.toString(), {
      headers: {
        'X-Goog-Api-Key': this.key(),
        'X-Goog-FieldMask': PLACE_DETAILS_FIELD_MASK,
      },
    });
    return {
      googlePlaceId: body.id ?? googlePlaceId,
      name: body.displayName?.text ?? '',
      address: body.formattedAddress,
      lat: body.location?.latitude,
      lng: body.location?.longitude,
    };
  }

  /** Geocode a picked destination (ADR-0113): its point + ISO country code, read
   *  off the `country` address component. Same Pro-tier billing as `placeDetails`
   *  (swaps `formattedAddress` for `addressComponents`, both Essentials). */
  async geocode(googlePlaceId: string, sessionToken?: string): Promise<GeocodedPlace> {
    const url = new URL(`${PLACE_DETAILS_BASE}/${encodeURIComponent(googlePlaceId)}`);
    if (sessionToken) url.searchParams.set('sessionToken', sessionToken);
    url.searchParams.set('languageCode', PLACES_LANGUAGE_CODE);
    url.searchParams.set('regionCode', PLACES_REGION_CODE);
    const body = await this.get<PlaceDetailsResponse>(url.toString(), {
      headers: { 'X-Goog-Api-Key': this.key(), 'X-Goog-FieldMask': GEOCODE_FIELD_MASK },
    });
    return {
      googlePlaceId: body.id ?? googlePlaceId,
      name: body.displayName?.text ?? '',
      countryCode: countryCodeOf(body.addressComponents),
      lat: body.location?.latitude,
      lng: body.location?.longitude,
    };
  }

  /** The area a destination covers, and whether it is a whole country. */
  async extent(googlePlaceId: string): Promise<PlaceExtent> {
    const url = `${PLACE_DETAILS_BASE}/${encodeURIComponent(googlePlaceId)}`;
    const { viewport, types } = await this.get<PlaceDetailsResponse>(url, {
      headers: { 'X-Goog-Api-Key': this.key(), 'X-Goog-FieldMask': EXTENT_FIELD_MASK },
    });
    // Google leaves out a coordinate that is exactly 0.
    const { low, high } = viewport ?? {};
    return {
      isCountry: types?.includes('country') ?? false,
      ...(low &&
        high && {
          bounds: {
            south: low.latitude ?? 0,
            west: low.longitude ?? 0,
            north: high.latitude ?? 0,
            east: high.longitude ?? 0,
          },
        }),
    };
  }

  private get<T>(url: string, init: RequestInit): Promise<T> {
    return this.fetchJson<T>(url, { ...init, method: 'GET' });
  }

  private post<T>(url: string, init: RequestInit): Promise<T> {
    return this.fetchJson<T>(url, { ...init, method: 'POST' });
  }

  private async fetchJson<T>(url: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err) {
      // A network/DNS fault reaching Google is a transient upstream outage, not a
      // client error — 503 so the client can degrade softly (ADR-0108 §5 / ADR-0070).
      this.logger.error(`Places API request failed: ${(err as Error).message}`);
      throw new ServiceUnavailableException('Places service unavailable');
    }
    if (!res.ok) {
      // Log Google's error body **server-side only** (never returned to the client):
      // it carries the actionable reason — PERMISSION_DENIED, "Places API (New) has
      // not been used…", a referrer/IP-restriction message, quota state — and NOT the
      // API key, so it's safe to log and is the fastest way to diagnose a 403/misconfig.
      const detail = (await res.text().catch(() => '')).slice(0, MAX_ERROR_BODY_LOG);
      this.logger.error(
        `Places API responded ${res.status} for ${new URL(url).pathname}` +
          (detail ? `: ${detail}` : ''),
      );
      // A 400/404 means the caller sent a bad input/googlePlaceId — a permanent client
      // error, so surface a 400 (retrying can't help). Everything else (a bad/over-quota
      // key = 401/403/429, or a 5xx) is an upstream fault the client should treat as
      // transient — 503, degrade softly (ADR-0108 §5).
      if (res.status === 400 || res.status === 404) {
        throw new BadRequestException('Invalid place request');
      }
      throw new ServiceUnavailableException('Places service unavailable');
    }
    return (await res.json()) as T;
  }
}
