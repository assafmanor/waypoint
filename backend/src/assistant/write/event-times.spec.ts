import { describe, expect, it } from 'vitest';
import type { Place, TripEvent, ZoneEvidence } from '@waypoint/shared';
import { changedEventTimes, newEventTimes } from './event-times';

const place = (id: string, timezone: string) => ({ id, timezone }) as Place;
const evidence: ZoneEvidence = {
  events: [],
  bookings: [],
  places: [place('tokyo', 'Asia/Tokyo'), place('vienna', 'Europe/Vienna')],
  crossings: [],
  primaryZone: 'Asia/Tokyo',
};
const event = (fields: Partial<TripEvent>) =>
  ({ id: 'e', date: '2027-04-02', kind: 'soft', ...fields }) as TripEvent;
const museum = event({
  placeId: 'tokyo',
  startsAt: '2027-04-02T01:00:00.000Z', // 10:00 in Tokyo
  endsAt: '2027-04-02T03:30:00.000Z',
});

describe('new event times', () => {
  it('reads the clock where the place is, not where the trip is', () => {
    const typed = { date: '2027-04-02', startTime: '10:00', endTime: '11:30' };
    expect(newEventTimes(typed, 'vienna', evidence)).toEqual({
      startsAt: '2027-04-02T08:00:00.000Z',
      endsAt: '2027-04-02T09:30:00.000Z',
    });
    expect(newEventTimes(typed, undefined, evidence).startsAt).toBe('2027-04-02T01:00:00.000Z');
  });

  it('takes an earlier end as after midnight', () => {
    const typed = { date: '2027-04-02', startTime: '22:00', endTime: '01:00' };
    expect(newEventTimes(typed, 'tokyo', evidence).endsAt).toBe('2027-04-02T16:00:00.000Z');
  });
});

describe('changed event times', () => {
  const change = (typed: object, placeId = 'tokyo', of = museum) =>
    changedEventTimes(of, typed, placeId, evidence);

  it('keeps the clock when only the day moves, and the length when only the start does', () => {
    expect(change({ date: '2027-04-05' })).toEqual({
      date: '2027-04-05',
      startsAt: '2027-04-05T01:00:00.000Z',
      endsAt: '2027-04-05T03:30:00.000Z',
    });
    expect(change({ startTime: '14:00' })).toEqual({
      startsAt: '2027-04-02T05:00:00.000Z',
      endsAt: '2027-04-02T07:30:00.000Z',
    });
  });

  it('keeps the clock when the place is in another zone', () => {
    expect(change({}, 'vienna').startsAt).toBe('2027-04-02T08:00:00.000Z');
  });

  it('keeps a plan after midnight on the evening it belongs to', () => {
    const late = event({ placeId: 'tokyo', startsAt: '2027-04-02T15:30:00.000Z' }); // 00:30, 3 April
    expect(change({ date: '2027-04-04' }, 'tokyo', late).startsAt).toBe('2027-04-04T15:30:00.000Z');
  });

  it('moves only the day of a plan without a time', () => {
    expect(change({ date: '2027-04-04' }, 'tokyo', event({}))).toEqual({ date: '2027-04-04' });
    expect(() => change({ endTime: '12:00' }, 'tokyo', event({}))).toThrow('needs a start time');
  });
});
