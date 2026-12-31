// Straight-line distance, shared. This was `frontend/src/lib/distance.ts`, built
// for the Map's near-me sort (ADR-0109 §7); ADR-0151 §3's `near-the-day` strategy
// is the same arithmetic on the same data one surface over, so the pure half moves
// here rather than being written a second time (root rule 8). `lib/distance.ts`
// re-exports it, so the Map's call site is unchanged.
//
// What did NOT move: `formatDistance`. It renders Hebrew, and UI copy stays on the
// frontend (this package supplies values, consumers supply words).
//
// Also here, for the same reason: the viewport geometry both layers ask about
// (`isSendableViewport`) — the backend to decide what it may send Google, the frontend to
// decide what it may bother sending the backend.
import { z } from 'zod';

/** Mean Earth radius, for the haversine below. */
export const EARTH_RADIUS_M = 6_371_000;

export const latLngSchema = z.object({ lat: z.number(), lng: z.number() });
export type LatLng = z.infer<typeof latLngSchema>;

/** A viewport / extent in degrees — the same shape as the frontend's `MapBounds`, and what
 *  `searchPlacesTextSchema.bias` is. **Four bare numbers, deliberately**: see
 *  {@link isSendableViewport} for why the wire shape must not police the geometry. */
export const geoBoundsSchema = z.object({
  south: z.number(),
  west: z.number(),
  north: z.number(),
  east: z.number(),
});
export type GeoBounds = z.infer<typeof geoBoundsSchema>;

/** **Google's hard cap on the east-west span of a `locationBias.rectangle`, in degrees.**
 *  Not a knob: it is quoted from the contract by the production 400 field report #34 caught —
 *  `Invalid rectangle viewport. The rectangle viewport cannot be wider than 180.` */
export const MAX_VIEWPORT_SPAN_DEG = 180;

const LAT_LIMIT_DEG = 90;
const LNG_LIMIT_DEG = 180;

/**
 * **Can these bounds be sent to Google as a `locationBias.rectangle` at all?** (field report #34)
 *
 * A viewport bias is optional ranking context, so the answer to "no" is to **drop** it — never to
 * clamp it into something sendable. A clamped rectangle ranks results toward a region the user is
 * not looking at, which is a silent wrong answer; a dropped one is merely unranked. For the same
 * reason every "no" here is a reason to omit rather than to refuse: `searchPlacesTextSchema` stays
 * permissive on purpose, because 400-ing a world-wide viewport at our own edge is the identical
 * failure wearing our name.
 *
 * `west > east` is a viewport crossing the antimeridian, which Google reads as an inverted
 * longitude range and not as an error — so it is sendable as-is, but its true span is
 * `east - west + 360`, and the cap applies to that.
 */
export function isSendableViewport(bounds: GeoBounds): boolean {
  const { north, south, east, west } = bounds;
  if (![north, south, east, west].every((n) => Number.isFinite(n))) return false;
  if (south > north) return false;
  if (Math.abs(north) > LAT_LIMIT_DEG || Math.abs(south) > LAT_LIMIT_DEG) return false;
  if (Math.abs(east) > LNG_LIMIT_DEG || Math.abs(west) > LNG_LIMIT_DEG) return false;
  const span = west > east ? east - west + 360 : east - west;
  return span <= MAX_VIEWPORT_SPAN_DEG;
}

/** Is the point inside? `west > east` crosses the antimeridian, as in {@link isSendableViewport}. */
export function boundsIncludePoint(bounds: GeoBounds, { lat, lng }: LatLng): boolean {
  const { north, south, east, west } = bounds;
  if (lat < south || lat > north) return false;
  return west > east ? lng >= west || lng <= east : lng >= west && lng <= east;
}

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** Great-circle distance in metres (haversine). */
export function haversineMeters(from: LatLng, to: LatLng): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/* ── OFFLINE MAP AREAS (ADR-0186 §4) ────────────────────────────────────────────
 *
 * **The download unit is neither the trip nor the country.** The owner is who
 * killed the obvious model, by asking the question it could not answer: _"what if
 * the trip consists of a cross country trip? What about the layovers? Places
 * outside of the trip countries?"_ One bounding box around a trip's places is
 * tolerable for Tokyo→Kyoto→Osaka, is mostly ocean for Iceland's ring road, and
 * is the northern hemisphere for Paris **and** Tokyo.
 *
 * So the unit is a **cluster of the coordinates the trip actually contains**, and
 * that answers all three parts of the question at once: a layover airport is a
 * `Place` like any other (its row already exists — ADR-0166 §18 is built on it),
 * a stop outside the trip's countries is just another cluster, and the empty
 * space between clusters is never downloaded because no coordinate is in it.
 * Nothing here knows what a country is.
 */

/** Two coordinates belong to the same download area when they are within this of
 *  each other — single-link, so a chain of stops along a coast stays ONE area
 *  rather than becoming a string of overlapping boxes.
 *
 *  40km is chosen to sit between the two cases that matter: greater Tokyo's
 *  spread (Shibuya→Narita is ~60km, so the airport is correctly its own area)
 *  and a city's own sprawl (Shibuya→Shinjuku is ~3km). It is a number to
 *  re-measure against real trips, not a constant anything else depends on. */
/**
 * **The two archives' zoom ceilings** (ADR-0186 §4, both measured rather than chosen).
 *
 * Shared because both sides need the same number and for opposite reasons: the backend passes it
 * to `pmtiles extract --maxzoom`, and the frontend's style declares it as the source's `maxzoom`
 * so MapLibre knows when to overzoom instead of asking the archive. Two copies of this number
 * would mean a style that silently stops requesting tiles one level early.
 */
export const MAP_WORLD_MAXZOOM = 6;
/** z0-14 is the detail floor that makes the map worth having on the ground: street names and
 *  building footprints, enough to walk a neighbourhood (§4). z15+ is refused as a storage lever. */
export const MAP_TRIP_MAXZOOM = 14;

/**
 * **The upstream planet build the live source reads** (ADR-0187 §1, corrected 2026-08-21).
 *
 * The build id stays in the URL, and that part is load-bearing: upstream publishes a DAILY
 * build, so the same URL naming a different build would move byte offsets underneath directory
 * pages a client has already cached — corruption that presents as garbage tiles with no error
 * anywhere. A new build is a new URL, so it busts every cache by existing.
 *
 * **What is no longer here is the id itself, and that is this fix.** It was a constant pinned in
 * the bundle (`'20260813'`), and upstream keeps only the last handful of dailies — measured
 * 2026-08-21, `build.protomaps.com` served 0815–0821 and answered 404 for 0814 and older. So the
 * pin expired a week after it was written, every live range read 404'd, and the online map lost
 * every label, road and border while the coarse world layer's fills kept drawing — a map with no
 * places on it and nothing on screen saying why (the bug this replaces).
 *
 * A date cannot be a constant. The server resolves the newest build it can actually read and
 * states it on `/me` (`Me['map'].liveBuild`); the client builds this path from that answer, so
 * the two agree at RUNTIME instead of at the moment someone typed a date.
 */
export const MAP_PLANET_BUILD_PATTERN = /^\d{8}$/;

/** Is this the shape of a daily build id? The route matches the same test, so a client can
 *  still never name an arbitrary upstream object (ADR-0187 §1's open-proxy rule). */
export function isMapPlanetBuild(value: unknown): value is string {
  return typeof value === 'string' && MAP_PLANET_BUILD_PATTERN.test(value);
}

/** **The one definition of the live archive's path**, built by the frontend and matched by the
 *  backend route — two spellings of this is how a client asks for bytes nobody serves. */
export function mapPlanetArchivePath(build: string): string {
  return `/map/planet-${build}.pmtiles`;
}

/**
 * **How long an OFFLINE archive stays current** (ADR-0186 §6 amendment, 2026-08-21).
 *
 * An extract and the world layer are cut from the same daily upstream the live source reads — so
 * once the build rotates, a downloaded archive is a snapshot of yesterday's OSM. Preferring fresh
 * data is the owner's call; **matching the upstream cadence is not an option**, because that is a
 * 42.7 MB world layer plus a city extract per device per DAY, which is a data plan rather than a
 * map (§5's whole subject).
 *
 * So offline artefacts run on a slow clock of their own: one **vintage** per 30 days. The server
 * cuts a new artefact when the vintage rolls; a device replaces what it holds when its copy is
 * both a vintage behind AND older than the window (so a download late in one window is never
 * chased two days later by the next).
 */
export const MAP_ARCHIVE_VINTAGE_DAYS = 30;

/** Windows counted from this instant, which is arbitrary and only has to be stable: moving it
 *  would re-label every stored archive and cost every device one re-download. */
const MAP_ARCHIVE_VINTAGE_EPOCH_MS = Date.UTC(2026, 0, 1);
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * **The vintage an archive cut now, from `build`, belongs to.**
 *
 * Shared because the backend puts it in a storage key and the client compares it with what it
 * holds — two spellings would mean a device re-downloading 42.7 MB it already has.
 *
 * Taken from the BUILD's own date when there is one, because that is what the bytes actually
 * contain. A mirror's name (`MAP_TILES_SOURCE_URL`) says nothing about its data, so an undated
 * source falls back to when the cut happens — which still rolls every 30 days.
 */
export function mapArchiveVintage(build: string | null | undefined, nowMs: number): string {
  const dated = build && MAP_PLANET_BUILD_PATTERN.test(build);
  const at = dated
    ? Date.UTC(Number(build.slice(0, 4)), Number(build.slice(4, 6)) - 1, Number(build.slice(6, 8)))
    : nowMs;
  const windows = Math.floor(
    (at - MAP_ARCHIVE_VINTAGE_EPOCH_MS) / (MAP_ARCHIVE_VINTAGE_DAYS * DAY_MS),
  );
  return `v${windows}`;
}

export const MAP_AREA_LINK_RADIUS_M = 40_000;

/** How much ground each area keeps around its own stops. You walk off the edge of
 *  a box you sized to your pins, so the box is not sized to your pins. */
export const MAP_AREA_PADDING_M = 5_000;

const METRES_PER_DEG_LAT = 111_320;

/** Longitude difference, taking the SHORT way round — so a pair either side of the
 *  antimeridian reads as adjacent rather than as most of the planet apart. */
function lngDelta(a: number, b: number): number {
  const raw = ((b - a + 540) % 360) - 180;
  return raw;
}

/**
 * **The trip's coordinates, grouped into the areas we would download.**
 *
 * Single-link agglomerative: a point joins an area if it is within `radiusM` of
 * ANY point already in it. That is deliberate rather than incidental — a road
 * trip is a chain, and centroid-based clustering would either split it or pull an
 * area's box over ground nobody visits.
 *
 * ponytail: O(n²) over a trip's places, which is dozens. If this ever runs over
 * something with thousands of points, it wants a grid index — not before.
 */
export function clusterLatLngs(
  points: readonly LatLng[],
  radiusM: number = MAP_AREA_LINK_RADIUS_M,
): LatLng[][] {
  const remaining = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
  const clusters: LatLng[][] = [];
  const taken = new Set<number>();

  for (let i = 0; i < remaining.length; i++) {
    if (taken.has(i)) continue;
    const cluster: LatLng[] = [];
    // Breadth-first over the "within radius of something already in" relation,
    // which is what makes the link single rather than centroid-based.
    const queue = [i];
    taken.add(i);
    while (queue.length > 0) {
      const current = remaining[queue.shift()!]!;
      cluster.push(current);
      for (let j = 0; j < remaining.length; j++) {
        if (taken.has(j)) continue;
        if (haversineMeters(current, remaining[j]!) <= radiusM) {
          taken.add(j);
          queue.push(j);
        }
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}

/**
 * The padded box around one area's points.
 *
 * **Longitudes are accumulated as offsets from the first point**, not as raw
 * values, so an area straddling the antimeridian produces the narrow box it
 * should rather than one spanning the globe. Without that a trip to Fiji would
 * ask to download the whole world at street zoom — a pathological case that is
 * cheap to prevent and expensive to discover.
 */
export function boundsAroundLatLngs(
  points: readonly LatLng[],
  paddingM: number = MAP_AREA_PADDING_M,
): GeoBounds {
  const anchor = points[0]!;
  let minLat = anchor.lat;
  let maxLat = anchor.lat;
  let minOffset = 0;
  let maxOffset = 0;
  for (const p of points) {
    minLat = Math.min(minLat, p.lat);
    maxLat = Math.max(maxLat, p.lat);
    const offset = lngDelta(anchor.lng, p.lng);
    minOffset = Math.min(minOffset, offset);
    maxOffset = Math.max(maxOffset, offset);
  }

  const padLat = paddingM / METRES_PER_DEG_LAT;
  // Longitude degrees shrink with latitude, so the padding is widened by the
  // same cosine — a 5km pad at 60°N is twice the degrees it is at the equator.
  const widest = Math.max(Math.abs(minLat), Math.abs(maxLat));
  const cosine = Math.max(Math.cos(toRadians(widest)), 0.01);
  const padLng = paddingM / (METRES_PER_DEG_LAT * cosine);

  const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
  return {
    south: Math.max(-LAT_LIMIT_DEG, minLat - padLat),
    north: Math.min(LAT_LIMIT_DEG, maxLat + padLat),
    west: wrap(anchor.lng + minOffset - padLng),
    east: wrap(anchor.lng + maxOffset + padLng),
  };
}

/** **What a trip would download**, in the order the clusters were found. Pass every
 *  coordinate the trip holds — its places AND its bookings' endpoints — and the
 *  layovers take care of themselves (see the block comment above). */
export function mapDownloadAreas(
  points: readonly LatLng[],
  options: { radiusM?: number; paddingM?: number } = {},
): GeoBounds[] {
  return clusterLatLngs(points, options.radiusM ?? MAP_AREA_LINK_RADIUS_M).map((cluster) =>
    boundsAroundLatLngs(cluster, options.paddingM ?? MAP_AREA_PADDING_M),
  );
}
