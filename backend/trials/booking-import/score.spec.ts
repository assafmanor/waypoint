import { describe, expect, it } from 'vitest';
import { CASES } from './cases';
import type { ReadBooking } from '../../src/booking-import/read-confirmation';
import { score, type Expected } from './score';

const answer = (want: Expected): ReadBooking => {
  const empty = { title: null, provider: null, serviceNumber: null, confirmationCode: null, place: null, from: null, to: null, startDate: null, startTime: null, endDate: null, endTime: null }; // prettier-ignore
  const given = Object.entries(want).filter(([, value]) => value !== undefined);
  return { ...empty, ...Object.fromEntries(given.map(([k, v]) => [k, [v].flat()[0]])) } as ReadBooking; // prettier-ignore
};
const perfect = (at: number) => ({
  kind: CASES[at].truth.kind,
  bookings: CASES[at].truth.bookings.map(answer),
});

describe('scoring', () => {
  it.each(CASES.map((one, at) => [one.name, at] as const))(
    'accepts the right answer: %s',
    (_, at) => {
      expect(score(CASES[at].truth, perfect(at))).toMatchObject({ missing: [], wrong: [] });
    },
  );

  it('tells wrong, missing, made up and extra apart', () => {
    const at = CASES.findIndex((one) => one.name === 'hotel with no times, photographed');
    const got = perfect(at);
    got.bookings[0] = {
      ...got.bookings[0],
      startTime: '15:00',
      endDate: null,
      confirmationCode: 'X',
    };
    got.bookings.push({ ...got.bookings[0], type: 'car' });
    const { wrong, missing } = score(CASES[at].truth, got);
    expect(missing).toEqual(['#1 endDate']);
    expect(wrong).toHaveLength(3);
  });

  it('pairs bookings that come back in another order', () => {
    const got = perfect(0);
    got.bookings.reverse();
    expect(score(CASES[0].truth, got).wrong).toEqual([]);
  });

  it('notices a copied passport number', () => {
    const got = perfect(CASES.length - 1);
    got.bookings[0].title = 'Passport 90000017';
    expect(score(CASES[CASES.length - 1].truth, got).wrong).toHaveLength(1);
  });
});
