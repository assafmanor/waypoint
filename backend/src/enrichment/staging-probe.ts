// TEMPORARY, staging only: removed before merge.
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { photoNamedForPlace } from './commons-files';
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
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const found = await photoNamedForPlace(this.fetcher, { name, lat, lng });
          this.logger.log(`PROBE3 ${JSON.stringify({ name, attempt, found })}`);
          break;
        } catch (err) {
          this.logger.log(`PROBE3 ${JSON.stringify({ name, attempt, error: String(err) })}`);
          await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
}
