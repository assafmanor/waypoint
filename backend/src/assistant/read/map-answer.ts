import { CARD_DATA } from '../assistant-tool';
import {
  drawGround,
  frameFor,
  numbersLabel,
  pinsFor,
  placeOn,
  type MapPicture,
} from '../cards/map-picture';
import type { Stop, TripView } from './trip-view';

type Json = Record<string, unknown>;

/**
 * Where a day's or the trip's plans are. The assistant gets names and addresses, and the numbers
 * on the pins. The picture goes to the card alone.
 *
 * **An airport does not decide how close the map looks**, or the flight home would show half a
 * continent. It is a pin when it is near the rest and is listed beside the map when it is not.
 */
export async function mapAnswer(view: TripView, date: string | undefined): Promise<Json> {
  const stops = view
    .stops()
    .filter((stop) => !date || (stop.from <= date && date <= stop.to))
    .map((stop) => ({ stop, row: date ? view.stop(stop, date) : {} }));
  if (date) stops.sort((a, b) => clock(a.row) - clock(b.row));

  const near = stops.filter(({ stop }) => stop.point && !stop.flight);
  const framed = near.length > 0 ? near : stops.filter(({ stop }) => stop.point);
  const frame = framed.length > 0 ? frameFor(framed.map(({ stop }) => stop.point!)) : undefined;
  const spots = stops.map(({ stop }) => frame && stop.point && placeOn(frame, stop.point));
  const on = stops.flatMap((entry, i) => (spots[i] ? [{ ...entry, at: spots[i] }] : []));
  const off = stops.filter((_, i) => !spots[i]).map(({ stop }) => stop);

  const start = view.trip.startDate;
  const numbers = (stop: Stop, i: number) => (date ? [i + 1] : dayNumbers(stop, start));
  const groups = pinsFor(on.map(({ stop, at }, i) => ({ at, numbers: numbers(stop, i) })));
  const pins = groups.map(({ members: _, ...pin }) => pin);
  const listed = date
    ? on.map(({ row }, i) => ({ number: `${i + 1}`, ...row }))
    : groups.map(({ label, members }) => ({
        number: label,
        places: placesOf(
          view,
          members.map((i) => on[i].stop),
          start,
        ),
      }));
  const ground = frame && (await drawGround(frame, pins));
  const picture: MapPicture = { ground: [], names: [], ...ground, pins };
  return {
    date,
    numbersAre: date ? 'the order of the day' : 'days of the trip',
    stops: listed,
    notOnMap: off.length > 0 ? namesOf(view, off) : undefined,
    ...(pins.length > 0 && { [CARD_DATA]: picture }),
  };
}

const clock = ({ at }: Json) => (typeof at === 'string' ? Date.parse(at) : Infinity);

/** A flight home can land after the last day, so numbers may pass the trip's end. */
function dayNumbers({ from, to }: Stop, start: string): number[] {
  const number = (date: string) =>
    Math.round((Date.parse(date) - Date.parse(start)) / 86_400_000) + 1;
  const [first, last] = [number(from), number(to)];
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

function placesOf(view: TripView, stops: Stop[], start: string): Json[] {
  return [...new Set(stops.map((stop) => stop.placeId))].map((placeId) => {
    const there = stops.filter((stop) => stop.placeId === placeId);
    const { name, address } = view.place(placeId) ?? {};
    return { name, address, days: numbersLabel(there.flatMap((stop) => dayNumbers(stop, start))) };
  });
}

const namesOf = (view: TripView, stops: Stop[]) => [
  ...new Set(stops.map((stop) => view.place(stop.placeId)?.name)),
];
