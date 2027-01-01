// TEMPORARY, staging only: removed before merge.
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { haversineMeters } from '@waypoint/shared';
import { EnrichmentFetcher } from './outbound-fetch';

const CASES: [string, number, number][] = [
  ['Chochołowskie Termy', 49.35183, 19.82312],
  ['Mulagljufur Canyon', 63.98906, -16.46389],
  ['Gufu waterfall', 65.2399, -14.05758],
  ['Hvalnes Lighthouse', 64.40235, -14.54023],
  ['Viewpoint over Jökulsárlón', 64.04936, -16.1806],
  ['Reykjadalur Hot Spring Thermal River', 64.02189, -21.21117],
  ['Kolgrafarfjördur Viewpoint', 64.95165, -23.15898],
  ['Krossdalur', 66.07612, -16.72491],
  ['Baugur Bjólfs', 65.26137, -14.0412],
  ['Vök Baths', 65.30306, -14.44699],
  ['Klifbrekku Waterfalls', 65.17946, -14.0813],
  ['Viking Village (Film Set)', 64.26052, -14.9852],
  ['Bláhylur', 64.05183, -19.03127],
  ['Rauðaskál crater', 64.0369, -19.57633],
  ['Stútur crater', 64.01304, -19.04078],
  ['Sigöldugljúfur', 64.1627, -19.14087],
  ['Eldhraun Lava Field', 63.74587, -18.16104],
  ["All'Antico Vinaio", 41.89996, 12.47648],
  ['Polana Rozrywkowo', 49.28472, 19.89225],
  ['Alpaki Gubałówka mini zoo', 49.30574, 19.92949],
  // Places that have an item too, so the picks can be judged against a known subject.
  ['Gullfoss', 64.3271, -20.1199],
  ['Kirkjufell', 64.9416, -23.3069],
  ['Wielka Krokiew', 49.2794, 19.9637],
  ['Morskie Oko', 49.1975, 20.0703],
  ['Giolitti', 41.9009, 12.4772],
];

@Injectable()
export class StagingProbe implements OnModuleInit {
  private readonly logger = new Logger('CommonsProbe');
  constructor(private readonly fetcher: EnrichmentFetcher) {}

  onModuleInit(): void {
    if (process.env.RAILWAY_ENVIRONMENT_NAME === 'staging') void this.run();
  }

  private async run(): Promise<void> {
    for (const [name, lat, lng] of CASES) {
      const bare = name.replace(/\(.*?\)|[-–'"]/g, ' ').trim();
      const short = bare.split(/\s+/)[0];
      const searches: Record<string, Record<string, string>> = {
        // Everything geotagged beside the pin, whatever it is called.
        near: {
          generator: 'geosearch',
          ggsnamespace: '6',
          ggscoord: `${lat}|${lng}`,
          ggsradius: '1000',
          ggslimit: '50',
        },
        name5km: {
          generator: 'search',
          gsrnamespace: '6',
          gsrlimit: '20',
          gsrsearch: `nearcoord:5km,${lat},${lng} ${bare}`,
        },
        first5km: {
          generator: 'search',
          gsrnamespace: '6',
          gsrlimit: '20',
          gsrsearch: `nearcoord:5km,${lat},${lng} ${short}`,
        },
        anywhere: {
          generator: 'search',
          gsrnamespace: '6',
          gsrlimit: '20',
          gsrsearch: bare,
        },
      };
      for (const [kind, params] of Object.entries(searches)) {
        const url = new URL('https://commons.wikimedia.org/w/api.php');
        const all = { action: 'query', format: 'json', prop: 'coordinates', colimit: 'max' };
        for (const [k, v] of Object.entries({ ...all, ...params })) url.searchParams.set(k, v);
        try {
          const body = await this.fetcher.fetchJson<{
            query?: {
              pages?: Record<
                string,
                { title: string; coordinates?: { lat: number; lon: number }[] }
              >;
            };
          }>(url.toString());
          const files = Object.values(body.query?.pages ?? {}).map((page) => {
            const at = page.coordinates?.[0];
            const d = at
              ? Math.round(haversineMeters({ lat, lng }, { lat: at.lat, lng: at.lon }))
              : '-';
            return `${page.title.slice(5, 65)}@${d}`;
          });
          this.logger.log(
            `PROBE2 ${JSON.stringify({ name, kind, n: files.length, files: files.slice(0, kind === 'near' ? 14 : 8) })}`,
          );
        } catch (err) {
          this.logger.log(
            `PROBE2 ${JSON.stringify({ name, kind, error: (err as Error).message })}`,
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  }
}
