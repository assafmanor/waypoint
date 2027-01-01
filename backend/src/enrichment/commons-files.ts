// **A photograph OF the place, found with no Wikidata item** (ADR-0166 §24).
//
// Commons holds geotagged photographs of plenty of places nobody wrote an item for. A file's
// coordinate is where the photographer stood and a file's title is whatever the uploader typed,
// so neither is a claim about the subject by itself. Both together are: the title says the
// place's name AND the camera was beside it.
import { haversineMeters } from '@waypoint/shared';
import type { PlaceIdentity } from './enrichment.provider';
import { nameWords } from './match';
import type { EnrichmentFetcher } from './outbound-fetch';

const API = 'https://commons.wikimedia.org/w/api.php';

/** Camera to pin. A canyon or a waterfall is photographed from across it. */
const SEARCH_RADIUS_M = 1000;
const SEARCH_LIMIT = 20;
/** Under the 0.9 the day's large photo and the trip book ask for, so these fill a row's badge and
 *  the place's own card and never speak for a whole day. */
export const COMMONS_FILE_CONFIDENCE = 0.7;
const MIN_WIDTH_PX = 600;
/** One short word is usually a common noun somewhere (`Marsz`, `Oratio`, `The Garage`). */
const MIN_LONE_WORD_LENGTH = 7;

/** What Google appends to a landform's own name, which a photo's title rarely repeats. Landforms
 *  only: dropping `bistro` or `hotel` would hand a business the sight it is named after. */
const LANDFORM_WORDS = new Set(
  (
    'the of and waterfall waterfalls crater canyon gorge lake river beach cave valley glacier ' +
    'geyser volcano mountain hot spring springs thermal viewpoint lava field'
  ).split(' '),
);

/** Titles that name a place because the picture is of something else. */
const ELSEWHERE_WORDS = new Set(
  'from near towards toward road way map plan sign logo parking z od widok mapa'.split(' '),
);

interface FileSearchResponse {
  query?: {
    pages?: Record<
      string,
      {
        title?: string;
        coordinates?: { lat?: number; lon?: number }[];
        imageinfo?: { width?: number; mime?: string }[];
      }
    >;
  };
}

export interface CommonsPhoto {
  filename: string;
  distanceMeters: number;
}

/** The words a title must carry, or none when the name is too thin to look for. */
export function tellingWords(name: string): string[] {
  const words = nameWords(name).filter((word) => !LANDFORM_WORDS.has(word));
  // A house number makes it an address, and a photo of the street is not a photo of the door.
  if (words.some((word) => /^\d+\p{L}?$/u.test(word))) return [];
  if (words.length === 1 && words[0].length < MIN_LONE_WORD_LENGTH) return [];
  return words;
}

export function titleNamesPlace(title: string, telling: readonly string[]): boolean {
  const words = nameWords(title.replace(/^File:/, '').replace(/\.[a-z]+$/i, ''));
  const wanted = new Set(telling);
  if (words.some((word) => ELSEWHERE_WORDS.has(word) && !wanted.has(word))) return false;
  return telling.every((word) => words.includes(word));
}

export async function photoNamedForPlace(
  fetcher: EnrichmentFetcher,
  { name, lat, lng }: PlaceIdentity,
): Promise<CommonsPhoto | null> {
  if (lat == null || lng == null) return null;
  const telling = tellingWords(name);
  if (telling.length === 0) return null;

  const url = new URL(API);
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('generator', 'search');
  url.searchParams.set('gsrnamespace', '6');
  url.searchParams.set('gsrlimit', String(SEARCH_LIMIT));
  url.searchParams.set(
    'gsrsearch',
    `filetype:bitmap nearcoord:${SEARCH_RADIUS_M}m,${lat},${lng} ${telling.join(' ')}`,
  );
  url.searchParams.set('prop', 'imageinfo|coordinates');
  url.searchParams.set('iiprop', 'size|mime');
  url.searchParams.set('colimit', 'max');

  const body = await fetcher.fetchJson<FileSearchResponse>(url.toString());
  const photos = Object.values(body.query?.pages ?? {}).flatMap((page): CommonsPhoto[] => {
    const at = page.coordinates?.[0];
    const info = page.imageinfo?.[0];
    if (!page.title || at?.lat == null || at.lon == null) return [];
    // A JPEG is a photograph; logos, maps and diagrams are PNG, GIF and SVG.
    if (info?.mime !== 'image/jpeg' || (info.width ?? 0) < MIN_WIDTH_PX) return [];
    if (!titleNamesPlace(page.title, telling)) return [];
    const distanceMeters = haversineMeters({ lat, lng }, { lat: at.lat, lng: at.lon });
    if (distanceMeters > SEARCH_RADIUS_M) return [];
    return [{ filename: page.title.replace(/^File:/, ''), distanceMeters }];
  });
  return photos.sort((a, b) => a.distanceMeters - b.distanceMeters)[0] ?? null;
}
