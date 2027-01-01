// TEMPORARY, staging only: removed before merge.
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { photoNamedForPlace, tellingWords } from './commons-files';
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
  ['Skogafoss Bistro Bar', 63.52717, -19.51117],
  ['Osteria da Fortunata - Pantheon', 41.89929, 12.47645],
  ["All'Antico Vinaio", 41.89996, 12.47648],
  ['Polana Rozrywkowo', 49.28472, 19.89225],
  ['Alpaki Gubałówka mini zoo', 49.30574, 19.92949],
  ['Arctic Adventures Silfra Fissure', 64.25628, -21.11614],
  ['Jökulsárlón Glacier Lagoon Boat Tours and Cafe', 64.04855, -16.17927],
  ['Dworzec Autobusowy', 49.30084, 19.96259],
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
      const seen: string[] = [];
      const spy = {
        fetchJson: async (url: string) => {
          const body = await this.fetcher.fetchJson<{
            query?: { pages?: Record<string, { title?: string }> };
          }>(url);
          seen.push(...Object.values(body.query?.pages ?? {}).map((page) => page.title ?? '?'));
          return body;
        },
      } as unknown as EnrichmentFetcher;
      try {
        const found = await photoNamedForPlace(spy, { name, lat, lng });
        this.logger.log(
          `PROBE ${JSON.stringify({ name, words: tellingWords(name), pick: found?.filename ?? null, d: found && Math.round(found.distanceMeters), seen: seen.slice(0, 8) })}`,
        );
      } catch (err) {
        this.logger.log(`PROBE ${JSON.stringify({ name, error: (err as Error).message })}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
