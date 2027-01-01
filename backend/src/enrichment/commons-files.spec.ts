import { describe, expect, it } from 'vitest';
import { photoNamedForPlace, tellingWords, titleNamesPlace } from './commons-files';
import type { EnrichmentFetcher } from './outbound-fetch';
import { FixtureFetcher } from './providers/fixtures';

const AT = { lat: 64.1627, lng: -19.1409 };
const file = (title: string, over: { lat?: number; mime?: string; width?: number } = {}) => ({
  title: `File:${title}`,
  coordinates: [{ lat: over.lat ?? AT.lat, lon: AT.lng }],
  imageinfo: [{ width: over.width ?? 4000, mime: over.mime ?? 'image/jpeg' }],
});
const search = (name: string, ...files: ReturnType<typeof file>[]) => {
  const fetcher = new FixtureFetcher({
    'commons.wikimedia.org': { query: { pages: { ...files } } },
  });
  const found = photoNamedForPlace(fetcher as unknown as EnrichmentFetcher, { name, ...AT });
  return { found, fetcher };
};

describe('a Commons photograph found by name and location', () => {
  it('takes the nearest photo whose title names the place', async () => {
    const { found, fetcher } = search(
      'Sigöldugljúfur',
      file('Sigoldugljufur canyon 1.jpg', { lat: AT.lat + 0.004 }),
      file('Sigöldugljúfur 2.jpg', { lat: AT.lat + 0.001 }),
    );
    expect((await found)?.filename).toBe('Sigöldugljúfur 2.jpg');
    expect(decodeURIComponent(fetcher.requested[0])).toContain('nearcoord:1000m,64.1627,-19.1409');
  });

  it('refuses a nearby photo of something else, a diagram, a thumbnail and a far one', async () => {
    const { found } = search(
      'Sigöldugljúfur',
      file('Frostastaðavatn.jpg'),
      file('Sigöldugljúfur.png', { mime: 'image/png' }),
      file('Sigöldugljúfur small.jpg', { width: 200 }),
      file('Sigöldugljúfur far.jpg', { lat: AT.lat + 0.02 }),
    );
    expect(await found).toBeNull();
  });

  it('asks nothing for an address or a name made of one short word', async () => {
    for (const name of ['Austurvegur 20', 'Hvolstun 33a', 'The Garage', 'Marsz', 'Nettó']) {
      const { found, fetcher } = search(name);
      expect(await found).toBeNull();
      expect(fetcher.requested).toEqual([]);
    }
  });

  it('drops a landform word and keeps a business one', () => {
    expect(tellingWords('Mulagljufur Canyon')).toEqual(['mulagljufur']);
    // Otherwise the bar would wear the waterfall's photograph.
    expect(titleNamesPlace('File:Skógafoss 2019.jpg', tellingWords('Skogafoss Bistro Bar'))).toBe(
      false,
    );
  });

  it('refuses a picture taken from the place', () => {
    expect(titleNamesPlace('File:View from Gubałówka.jpg', ['gubałowka'])).toBe(false);
  });
});
