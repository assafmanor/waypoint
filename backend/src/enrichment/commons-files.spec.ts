import { describe, expect, it } from 'vitest';
import { photoNamedForPlace, tellingWords, titleNamesPlace } from './commons-files';
import type { EnrichmentFetcher } from './outbound-fetch';
import { FixtureFetcher } from './providers/fixtures';

const AT = { lat: 64.1627, lng: -19.1409 };
const file = (title: string, dist = 50) => ({ title: `File:${title}`, dist });
const search = (name: string, ...files: ReturnType<typeof file>[]) => {
  const fetcher = new FixtureFetcher({
    'commons.wikimedia.org': { query: { geosearch: files } },
  });
  const found = photoNamedForPlace(fetcher as unknown as EnrichmentFetcher, { name, ...AT });
  return { found, fetcher };
};

describe('a Commons photograph found by name and location', () => {
  it('takes the nearest photo whose title names the place', async () => {
    const { found, fetcher } = search(
      'Sigöldugljúfur',
      file('Sigoldugljufur canyon 1.jpg', 400),
      file('Sigöldugljúfur 2.jpg', 100),
    );
    expect((await found)?.filename).toBe('Sigöldugljúfur 2.jpg');
    expect(decodeURIComponent(fetcher.requested[0])).toContain('gscoord=64.1627|-19.1409');
  });

  it('refuses a nearby photo of something else, and a diagram', async () => {
    const { found } = search(
      'Sigöldugljúfur',
      file('Frostastaðavatn.jpg'),
      file('Sigöldugljúfur.png'),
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

  it('reports a refusal Commons sends with a 200 instead of finding no photo', async () => {
    const fetcher = new FixtureFetcher({
      'commons.wikimedia.org': { error: { code: 'ratelimited', info: 'slow down' } },
    });
    await expect(
      photoNamedForPlace(fetcher as unknown as EnrichmentFetcher, { name: 'Gullfoss', ...AT }),
    ).rejects.toThrow('ratelimited');
  });
});
