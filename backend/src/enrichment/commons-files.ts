// **A photograph OF the place, found with no Wikidata item** (ADR-0166 §24).
//
// Commons holds geotagged photographs of plenty of places nobody wrote an item for. A file's
// coordinate is where the photographer stood and a file's title is whatever the uploader typed,
// so neither is a claim about the subject by itself. Both together are: the title says the
// place's name AND the camera was beside it.
import type { PlaceIdentity } from './enrichment.provider';
import { nameWords } from './match';
import { fetchMediaWiki } from './mediawiki';
import type { EnrichmentFetcher } from './outbound-fetch';

const API = 'https://commons.wikimedia.org/w/api.php';

/** Camera to pin. A canyon or a waterfall is photographed from across it. */
const SEARCH_RADIUS_M = 1000;
/** The API's ceiling. In a city centre this many photos end a street or two away. */
const SEARCH_LIMIT = 500;
/** Under the 0.9 the day's large photo and the trip book ask for, so these fill a row's badge and
 *  the place's own card and never speak for a whole day. */
export const COMMONS_FILE_CONFIDENCE = 0.7;
/** One short word is usually a common noun somewhere (`Marsz`, `Oratio`, `The Garage`). */
const MIN_LONE_WORD_LENGTH = 7;

/** What Google appends to a landform's own name, which a photo's title rarely repeats. Landforms
 *  only: dropping `bistro` or `hotel` would hand a business the sight it is named after. */
const LANDFORM_WORDS = new Set(
  (
    'the of and waterfall waterfalls crater canyon gorge lake river beach cave valley glacier ' +
    'geyser volcano mountain hot spring springs thermal viewpoint over lava field'
  ).split(' '),
);

/** Titles that name a place because the picture is of something else. */
const ELSEWHERE_WORDS = new Set(
  'from near towards toward road way map plan sign logo parking z od widok mapa'.split(' '),
);

interface FileGeoSearchResponse {
  query?: { geosearch?: { title?: string; dist?: number }[] };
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

  // Everything geotagged nearby, named here rather than by Commons' text search: that one matches
  // the spelling it is given, and the saved `Sigoldugljufur` is the uploader's `Sigöldugljúfur`.
  const url = new URL(API);
  url.searchParams.set('action', 'query');
  url.searchParams.set('format', 'json');
  url.searchParams.set('list', 'geosearch');
  url.searchParams.set('gsnamespace', '6');
  url.searchParams.set('gscoord', `${lat}|${lng}`);
  url.searchParams.set('gsradius', String(SEARCH_RADIUS_M));
  url.searchParams.set('gslimit', String(SEARCH_LIMIT));

  const body = await fetchMediaWiki<FileGeoSearchResponse>(fetcher, url.toString());
  const photos = (body.query?.geosearch ?? []).flatMap(({ title, dist }): CommonsPhoto[] => {
    // A JPEG is a photograph; logos, maps and diagrams are PNG, GIF and SVG.
    if (!title || dist == null || !/\.jpe?g$/i.test(title)) return [];
    if (!titleNamesPlace(title, telling)) return [];
    return [{ filename: title.replace(/^File:/, ''), distanceMeters: dist }];
  });
  return photos.sort((a, b) => a.distanceMeters - b.distanceMeters)[0] ?? null;
}
