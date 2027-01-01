import { VectorTile, type VectorTileFeature } from '@mapbox/vector-tile';
import { Logger } from '@nestjs/common';
import type { LatLng } from '@waypoint/shared';
import { PbfReader } from 'pbf';
import { PMTiles, type Source } from 'pmtiles';
import { livePlanetBuild, readPlanetRange, resolveLivePlanetBuild } from '../../map/planet';

/**
 * The map under the map card, as lines and shapes (ADR-0245).
 *
 * **Drawn here instead of in the card**, which may load nothing: apps block every address a card
 * did not declare, and a declared one would be fetched from each person's phone. It reads the same
 * free map data as the app's own map (ADR-0187), through the same cache, so it costs nothing and
 * uses no Google quota.
 */

/** `width` is a wide chat's. A narrower card shows the middle, and pins keep to the middle
 *  `phone`. Shapes are whole numbers of `unit` pixels, which keeps them short. */
export const MAP_VIEW = { width: 720, height: 280, phone: 310, unit: 0.5 } as const;
const PIN_MARGIN = 34;
const PIN_HEIGHT = 26;

const TILE = 512;
/** A single place is shown with the streets around it. */
const CLOSEST_ZOOM = 14.5;
const DEEPEST_TILE = 14;
/** Claude stops handing a card answers of about 150,000 characters. */
const MAX_GROUND = 70_000;
/** The card does without the ground rather than keep the person waiting. */
const PATIENCE_MS = 6_000;
const MAX_NAMES = 7;
/** How far from the middle a phone's card may end. A name across that would be cut. */
const PHONE_EDGE = { from: 150, to: 205 };

const logger = new Logger('MapPicture');

type XY = [x: number, y: number];

export interface MapPin {
  x: number;
  y: number;
  label: string;
  width: number;
}
export interface MapGround {
  /** Kind and path, in drawing order. */
  ground: [kind: string, path: string][];
  names: [x: number, y: number, text: string][];
}
export type MapPicture = MapGround & { pins: MapPin[] };

/** Where the picture looks: world pixels at `zoom` of its top left corner. */
export interface MapFrame {
  zoom: number;
  left: number;
  top: number;
}

const project = ({ lat, lng }: LatLng, zoom: number): XY => {
  const size = TILE * 2 ** zoom;
  const sin = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [
    ((lng + 180) / 360) * size,
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  ];
};

/** The closest view that holds every point. */
export function frameFor(points: LatLng[]): MapFrame {
  const flat = points.map((point) => project(point, 0));
  const xs = flat.map(([x]) => x);
  const ys = flat.map(([, y]) => y);
  const [west, east] = [Math.min(...xs), Math.max(...xs)];
  const [north, south] = [Math.min(...ys), Math.max(...ys)];
  const zoom = Math.max(
    0,
    Math.min(
      CLOSEST_ZOOM,
      Math.log2((MAP_VIEW.phone - 2 * PIN_MARGIN) / (east - west || 1e-9)),
      Math.log2((MAP_VIEW.height - 2 * PIN_MARGIN) / (south - north || 1e-9)),
    ),
  );
  const scale = 2 ** zoom;
  return {
    zoom,
    left: ((west + east) / 2) * scale - MAP_VIEW.width / 2,
    top: ((north + south) / 2) * scale - MAP_VIEW.height / 2,
  };
}

/** Where a point falls, or nothing when it is not in the part every card shows. */
export function placeOn(frame: MapFrame, point: LatLng): XY | undefined {
  const [worldX, worldY] = project(point, frame.zoom);
  const [x, y] = [worldX - frame.left, worldY - frame.top];
  const side = (MAP_VIEW.width - MAP_VIEW.phone) / 2;
  const inside =
    x >= side && x <= MAP_VIEW.width - side && y >= PIN_HEIGHT / 2 && y <= MAP_VIEW.height - 20;
  return inside ? [x, y] : undefined;
}

/** `1-3,5`: what a pin says when it stands for several numbers. */
export function numbersLabel(numbers: number[]): string {
  const runs: [number, number][] = [];
  for (const n of [...new Set(numbers)].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  const label = runs.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(',');
  return label.length <= 7 ? label : `${runs[0][0]}…${runs.at(-1)![1]}`;
}

const widthOf = (label: string) => Math.max(24, label.length * 8 + 12);

interface Group {
  at: XY;
  numbers: number[];
  members: number[];
}

/** Pins that would cover each other become one. `members` are indexes into `points`. */
export function pinsFor(points: { at: XY; numbers: number[] }[]): (MapPin & {
  members: number[];
})[] {
  const groups: Group[] = points.map(({ at, numbers }, i) => ({ at, numbers, members: [i] }));
  const covers = (a: Group, b: Group) => {
    const reach = (widthOf(numbersLabel(a.numbers)) + widthOf(numbersLabel(b.numbers))) / 2;
    return Math.abs(a.at[0] - b.at[0]) < reach && Math.abs(a.at[1] - b.at[1]) < PIN_HEIGHT;
  };
  for (let i = 0; i < groups.length; i++) {
    const j = groups.findIndex((other, k) => k > i && covers(groups[i], other));
    if (j < 0) continue;
    const [a, b] = [groups[i], groups[j]];
    const mean = (axis: 0 | 1) =>
      (a.at[axis] * a.members.length + b.at[axis] * b.members.length) /
      (a.members.length + b.members.length);
    groups[i] = {
      at: [mean(0), mean(1)],
      numbers: [...a.numbers, ...b.numbers],
      members: [...a.members, ...b.members],
    };
    groups.splice(j, 1);
    i = -1; // the joined pin moved and grew, so look at all of them again
  }
  return groups.map(({ at, numbers, members }) => {
    const label = numbersLabel(numbers);
    return { x: Math.round(at[0]), y: Math.round(at[1]), label, width: widthOf(label), members };
  });
}

let archive: { build: string; tiles: PMTiles } | undefined;

async function planet(): Promise<PMTiles | undefined> {
  const build = livePlanetBuild() ?? (await resolveLivePlanetBuild());
  if (!build) return undefined;
  if (archive?.build !== build) {
    const source: Source = {
      getKey: () => build,
      getBytes: async (offset, length) => {
        const { body } = await readPlanetRange(build, { start: offset, end: offset + length - 1 });
        // A copy: the body may be a view of a larger cached buffer.
        return { data: new Uint8Array(body).buffer };
      },
    };
    archive = { build, tiles: new PMTiles(source) };
  }
  return archive.tiles;
}

/** The ground in the frame, or nothing when the map data can't be had in time. */
export async function drawGround(frame: MapFrame, pins: MapPin[]): Promise<MapGround | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), PATIENCE_MS);
  });
  try {
    return await Promise.race([readGround(frame, pins), late]);
  } catch (error) {
    logger.warn(`no ground under a map card: ${String(error)}`);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

const GREEN = new Set(
  'national_park park cemetery protected_area nature_reserve forest golf_course wood scrub grassland grass garden allotments village_green'.split(
    ' ',
  ),
);

/** What a feature is drawn as, by the names `@protomaps/basemaps` styles the app's map with. */
function kindOf(layer: string, { type, properties }: VectorTileFeature): string | undefined {
  const kind = String(properties.kind);
  const shape = type === 3;
  if (layer === 'landuse' || layer === 'landcover') return shape && GREEN.has(kind) ? 'green' : '';
  if (layer === 'water') return shape ? 'water' : kind === 'river' ? 'river' : '';
  if (layer === 'boundaries') return Number(properties.kind_detail) <= 2 ? 'border' : '';
  if (layer !== 'roads') return '';
  if (kind === 'highway' || kind === 'major_road') return 'major';
  return kind === 'minor_road' && properties.kind_detail !== 'service' ? 'minor' : '';
}

const LAYERS = ['landcover', 'landuse', 'water', 'boundaries', 'roads'];
/** Bottom first. */
const ORDER = ['green', 'water', 'river', 'border', 'minor', 'major'];
/** Given up first when the picture is too long. */
const SPARE = ['minor', 'green', 'border'];

async function readGround(frame: MapFrame, pins: MapPin[]): Promise<MapGround | undefined> {
  const tiles = await planet();
  if (!tiles) return undefined;
  const z = Math.min(DEEPEST_TILE, Math.floor(frame.zoom + 0.25));
  const side = TILE * 2 ** (frame.zoom - z);
  const last = 2 ** z - 1;
  const range = (from: number, length: number) => {
    const first = Math.max(0, Math.floor(from / side));
    const end = Math.min(last, Math.floor((from + length) / side));
    return Array.from({ length: Math.max(0, end - first + 1) }, (_, i) => first + i);
  };
  const wanted = range(frame.left, MAP_VIEW.width).flatMap((x) =>
    range(frame.top, MAP_VIEW.height).map((y) => ({ x, y })),
  );
  const paths = new Map(ORDER.map((kind) => [kind, [] as string[]]));
  const named: PlaceName[] = [];
  await Promise.all(
    wanted.map(async ({ x, y }) => {
      const answer = await tiles.getZxy(z, x, y);
      if (!answer) return;
      const { layers } = new VectorTile(new PbfReader(new Uint8Array(answer.data)));
      const spot = (layer: { extent: number }, point: { x: number; y: number }): XY => [
        (x + point.x / layer.extent) * side - frame.left,
        (y + point.y / layer.extent) * side - frame.top,
      ];
      for (const name of LAYERS) {
        const layer = layers[name];
        for (let i = 0; layer && i < layer.length; i++) {
          const feature = layer.feature(i);
          const kind = kindOf(name, feature);
          if (!kind) continue;
          for (const line of feature.loadGeometry()) {
            const points = line.map((point) => spot(layer, point));
            paths.get(kind)!.push(...(feature.type === 3 ? shapePath(points) : linePaths(points)));
          }
        }
      }
      const places = layers.places;
      for (let i = 0; places && i < places.length; i++) {
        const feature = places.feature(i);
        const at = spot(places, feature.loadGeometry()[0][0]);
        const found = placeName(feature.properties, at, frame.zoom);
        if (found) named.push(found);
      }
    }),
  );
  const ground = ORDER.map((kind): [string, string] => [kind, paths.get(kind)!.join('')]).filter(
    ([, path]) => path,
  );
  const size = () => ground.reduce((sum, [, path]) => sum + path.length, 0);
  for (const kind of SPARE) {
    const at = ground.findIndex(([name]) => name === kind);
    if (size() > MAX_GROUND && at >= 0) ground.splice(at, 1);
  }
  if (size() > MAX_GROUND) return undefined;
  return { ground, names: settle(named, pins) };
}

const EDGE = 6;
const [MAX_X, MAX_Y] = [MAP_VIEW.width + EDGE, MAP_VIEW.height + EDGE];

/** The shape inside the picture (Sutherland-Hodgman). */
function shapePath(ring: XY[]): string[] {
  const sides: [inside: (p: XY) => boolean, axis: 0 | 1, at: number][] = [
    [([x]) => x >= -EDGE, 0, -EDGE],
    [([x]) => x <= MAX_X, 0, MAX_X],
    [([, y]) => y >= -EDGE, 1, -EDGE],
    [([, y]) => y <= MAX_Y, 1, MAX_Y],
  ];
  let points = ring;
  for (const [inside, axis, at] of sides) {
    const kept: XY[] = [];
    points.forEach((point, i) => {
      const before = points.at(i - 1)!;
      if (inside(point) !== inside(before)) {
        const share = (at - before[axis]) / (point[axis] - before[axis]);
        const cross: XY = [
          before[0] + (point[0] - before[0]) * share,
          before[1] + (point[1] - before[1]) * share,
        ];
        cross[axis] = at;
        kept.push(cross);
      }
      if (inside(point)) kept.push(point);
    });
    points = kept;
  }
  const path = points.length > 2 ? trace(points) : '';
  return path ? [`${path}z`] : [];
}

/** The parts of a line that may cross the picture. */
function linePaths(line: XY[]): string[] {
  const runs: XY[][] = [];
  let open = false;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const misses =
      Math.max(a[0], b[0]) < -EDGE ||
      Math.min(a[0], b[0]) > MAX_X ||
      Math.max(a[1], b[1]) < -EDGE ||
      Math.min(a[1], b[1]) > MAX_Y;
    if (!misses) {
      if (!open) runs.push([a]);
      runs.at(-1)!.push(b);
    }
    open = !misses;
  }
  return runs.map(trace).filter(Boolean);
}

/** Whole steps of `unit`, without the ones too small to see. */
function trace(points: XY[]): string {
  const at = ([x, y]: XY): XY => [Math.round(x / MAP_VIEW.unit), Math.round(y / MAP_VIEW.unit)];
  let [x, y] = at(points[0]);
  const steps: string[] = [];
  points.forEach((point, i) => {
    const [nextX, nextY] = at(point);
    const [dx, dy] = [nextX - x, nextY - y];
    const small = Math.abs(dx) + Math.abs(dy) < 3 && i < points.length - 1;
    if (small || (dx === 0 && dy === 0)) return;
    steps.push(dy < 0 ? `${dx}${dy}` : `${dx} ${dy}`);
    [x, y] = [nextX, nextY];
  });
  if (steps.length === 0) return '';
  const [startX, startY] = at(points[0]);
  return `M${startX} ${startY}l${steps.join(' ')}`;
}

interface PlaceName {
  at: XY;
  text: string;
  rank: number;
}

/** In Hebrew where the map has it, as on the app's map. */
function placeName(
  properties: VectorTileFeature['properties'],
  at: XY,
  zoom: number,
): PlaceName | undefined {
  const { kind } = properties;
  const shown =
    kind === 'locality' ||
    (kind === 'country' && zoom < 5.5) ||
    ((kind === 'neighbourhood' || kind === 'macrohood') && zoom > 12);
  const text = properties['name:he'] ?? properties['name:en'] ?? properties.name;
  if (!shown || typeof text !== 'string' || Number(properties.min_zoom ?? 0) > zoom + 1) return;
  const population = Number(properties.population_rank ?? 0);
  return { at, text, rank: kind === 'country' ? 100 : population };
}

/** The biggest places first, each only where it covers neither a pin nor another name. */
function settle(found: PlaceName[], pins: MapPin[]): MapGround['names'] {
  const taken = pins.map(({ x, y, width }) => ({ x, y, width, height: PIN_HEIGHT }));
  const names: MapGround['names'] = [];
  for (const { at, text } of found.sort((a, b) => b.rank - a.rank)) {
    const [x, y] = at.map(Math.round);
    const own = { x, y, width: text.length * 7 + 8, height: 18 };
    const fits = x > 0 && x < MAP_VIEW.width && y > 12 && y < MAP_VIEW.height - 24;
    const free = taken.every(
      (box) =>
        Math.abs(box.x - x) > (box.width + own.width) / 2 ||
        Math.abs(box.y - y) > (box.height + own.height) / 2,
    );
    const aside = Math.abs(x - MAP_VIEW.width / 2);
    const whole = aside + own.width / 2 < PHONE_EDGE.from || aside - own.width / 2 > PHONE_EDGE.to;
    if (!fits || !free || !whole || names.length === MAX_NAMES) continue;
    taken.push(own);
    names.push([x, y, text]);
  }
  return names;
}
