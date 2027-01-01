import { PbfWriter } from 'pbf';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drawGround, frameFor, MAP_VIEW, numbersLabel, pinsFor, placeOn } from './map-picture';

const getZxy = vi.hoisted(() => vi.fn());
vi.mock('pmtiles', () => ({
  PMTiles: class {
    getZxy = getZxy;
  },
}));
vi.mock('../../map/planet', () => ({
  livePlanetBuild: () => '20310101',
  resolveLivePlanetBuild: async () => '20310101',
  readPlanetRange: vi.fn(),
}));

type Feature = [type: 1 | 2 | 3, points: [number, number][], tags: Record<string, string>];

/** A vector tile with the named layers, each on a grid of 4096. */
function tile(layers: Record<string, Feature[]>): ArrayBuffer {
  const pbf = new PbfWriter();
  const zigzag = (n: number) => (n << 1) ^ (n >> 31);
  for (const [name, features] of Object.entries(layers)) {
    const keys: string[] = [];
    const values: string[] = [];
    const index = (list: string[], value: string) => {
      if (!list.includes(value)) list.push(value);
      return list.indexOf(value);
    };
    pbf.writeMessage(
      3,
      (_, out) => {
        out.writeStringField(1, name);
        for (const [type, points, tags] of features) {
          const pairs = Object.entries(tags).flatMap(([k, v]) => [
            index(keys, k),
            index(values, v),
          ]);
          const steps = points.map(([x, y], i) => {
            const [px, py] = i ? points[i - 1] : [0, 0];
            return [zigzag(x - px), zigzag(y - py)];
          });
          const rest = steps.slice(1).flat();
          const geometry = [
            9,
            ...steps[0],
            ...(rest.length ? [((points.length - 1) << 3) | 2, ...rest] : []),
            ...(type === 3 ? [15] : []),
          ];
          out.writeMessage(
            2,
            (__, feature) => {
              feature.writePackedVarint(2, pairs);
              feature.writeVarintField(3, type);
              feature.writePackedVarint(4, geometry);
            },
            undefined,
          );
        }
        keys.forEach((key) => out.writeStringField(3, key));
        values.forEach((value) =>
          out.writeMessage(4, (__, v) => v.writeStringField(1, value), undefined),
        );
        out.writeVarintField(5, 4096);
        out.writeVarintField(15, 2);
      },
      undefined,
    );
  }
  return new Uint8Array(pbf.finish()).buffer;
}

const ROME = { lat: 41.9, lng: 12.5 };
const TOKYO = { lat: 35.7, lng: 139.7 };

describe('where the map card looks', () => {
  it('holds every place in the part a phone shows', () => {
    for (const points of [
      [ROME],
      [ROME, { lat: 41.95, lng: 12.45 }],
      [ROME, TOKYO],
      [ROME, { lat: -33.9, lng: 18.4 }],
    ]) {
      const frame = frameFor(points);
      for (const point of points) {
        const [x, y] = placeOn(frame, point)!;
        expect(Math.abs(x - MAP_VIEW.width / 2)).toBeLessThan(MAP_VIEW.phone / 2 - 20);
        expect(Math.abs(y - MAP_VIEW.height / 2)).toBeLessThan(MAP_VIEW.height / 2 - 20);
      }
    }
    expect(placeOn(frameFor([ROME]), TOKYO)).toBeUndefined();
  });

  it('says which numbers a pin stands for', () => {
    expect(numbersLabel([3])).toBe('3');
    expect(numbersLabel([2, 1, 2, 3, 5])).toBe('1-3,5');
    expect(numbersLabel([1, 3, 5, 7, 9])).toBe('1…9');
  });

  it('joins pins that would cover each other, and no others', () => {
    const pins = pinsFor([
      { at: [100, 100], numbers: [1] },
      { at: [200, 100], numbers: [2] },
      { at: [110, 104], numbers: [3] },
    ]);
    expect(pins).toMatchObject([
      { label: '1,3', members: [0, 2], x: 105, y: 102 },
      { label: '2', members: [1] },
    ]);
  });
});

describe('the ground under the pins', () => {
  const frame = frameFor([ROME]);
  const square: [number, number][] = [
    [0, 0],
    [4096, 0],
    [4096, 4096],
    [0, 4096],
  ];
  const street: [number, number][] = [
    [0, 0],
    [4096, 4096],
    [4096, 0],
    [0, 4096],
  ];
  beforeEach(() => getZxy.mockReset());

  it('draws shapes, roads and names by what the map calls them', async () => {
    getZxy.mockResolvedValue({
      data: tile({
        water: [[3, square, { kind: 'lake' }]],
        landuse: [
          [3, square, { kind: 'park' }],
          [3, square, { kind: 'industrial' }],
        ],
        roads: [
          [2, street, { kind: 'major_road' }],
          [2, street, { kind: 'minor_road', kind_detail: 'service' }],
          [2, street, { kind: 'path' }],
        ],
        // Wherever the frame falls on the tile, one of these is in it.
        places: [500, 1500, 2500, 3500]
          .flatMap((x) => [500, 1500, 2500, 3500].map((y): [number, number] => [x, y]))
          .flatMap((at): Feature[] => [
            [1, [at], { kind: 'locality', name: 'Roma', 'name:he': 'רומא' }],
            [1, [at], { kind: 'locality', name: 'Under it' }],
          ]),
      }),
    });
    const { ground, names } = (await drawGround(frame, []))!;
    expect(ground.map(([kind]) => kind)).toEqual(['green', 'water', 'major']);
    for (const [, path] of ground) expect(path).toMatch(/^[Mlz\d -]+$/);
    expect(new Set(names.map(([, , text]) => text))).toEqual(new Set(['רומא']));
  });

  it('leaves the pins on plain ground when the map data fails or is too much', async () => {
    getZxy.mockRejectedValue(new Error('down'));
    expect(await drawGround(frame, [])).toBeUndefined();

    const scribble = Array.from({ length: 12_000 }, (_, i): [number, number] => [
      (i * 1777) % 4096,
      (i * 2503) % 4096,
    ]);
    getZxy.mockResolvedValue({
      data: tile({
        water: [[3, square, { kind: 'lake' }]],
        roads: [[2, scribble, { kind: 'minor_road' }]],
      }),
    });
    expect((await drawGround(frame, []))!.ground.map(([kind]) => kind)).toEqual(['water']);
  });
});
