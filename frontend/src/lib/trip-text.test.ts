import { describe, expect, it } from 'vitest';
import { tripZoneCrossings, type Booking, type Place, type TripEvent } from '@waypoint/shared';
import { tripText, tripTextLines, type TripTextSource } from './trip-text';

const stamp = { createdAt: '', updatedAt: '', updatedBy: 'u1', tripId: 't1' };

const place = (id: string, name: string, timezone: string): Place => ({
  ...stamp,
  id,
  name,
  timezone,
  address: `${name} street 5`,
});
const event = (id: string, fields: Partial<TripEvent>): TripEvent => ({
  ...stamp,
  id,
  date: '2027-04-06',
  title: id,
  kind: 'soft',
  status: 'planned',
  sortOrder: 0,
  source: 'manual',
  ...fields,
});
const booking = (id: string, fields: Partial<Booking>): Booking => ({
  ...stamp,
  id,
  type: 'hotel',
  title: id,
  source: 'manual',
  ...fields,
});

function copy(events: TripEvent[], bookings: Booking[] = [], rest: Partial<TripTextSource> = {}) {
  const places = [
    place('tlv', 'תל אביב', 'Asia/Jerusalem'),
    place('kix', 'אוסקה', 'Asia/Tokyo'),
    place('inn', 'מלון סאקורה', 'Asia/Tokyo'),
    place('temple', 'Kiyomizu-dera', 'Asia/Tokyo'),
  ];
  return tripText(
    tripTextLines({
      trip: {
        ...stamp,
        id: 't1',
        name: 'הטיול ליפן',
        destination: 'קיוטו',
        startDate: '2027-04-05',
        endDate: '2027-04-07',
        timezone: 'Asia/Tokyo',
        createdBy: 'u1',
      },
      maybeItems: [],
      enrichments: {},
      zoneEvidence: {
        events,
        bookings,
        places,
        crossings: tripZoneCrossings(events, bookings, places),
        primaryZone: 'Asia/Tokyo',
      },
      ...rest,
    }),
  );
}

const flight = booking('flight', {
  type: 'flight',
  title: 'תל אביב ← אוסקה',
  fromPlaceId: 'tlv',
  toPlaceId: 'kix',
  confirmationCode: 'QWERTY',
});
const hotel = booking('hotel', {
  title: 'מלון סאקורה',
  placeId: 'inn',
  confirmationCode: 'blossom',
  details: { wifi: { network: 'SakuraNet', password: 'petals' }, room: '1204' },
});

describe('tripText', () => {
  it('writes the trip day by day, each clock in its own place', () => {
    const text = copy(
      [
        event('leave', {
          title: flight.title,
          bookingId: 'flight',
          kind: 'hard',
          category: 'transport',
          icon: '✈️',
          date: '2027-04-05',
          startsAt: '2027-04-05T07:00:00Z',
          endsAt: '2027-04-05T18:30:00Z',
        }),
        event('late', { title: 'ראמן בגיון', startsAt: '2027-04-06T10:30:00Z' }),
        event('early', {
          title: 'מקדש',
          placeId: 'temple',
          startsAt: '2027-04-06T01:00:00Z',
          endsAt: '2027-04-06T03:00:00Z',
        }),
        event('stay', {
          title: hotel.title,
          bookingId: 'hotel',
          kind: 'hard',
          category: 'lodging',
          endDate: '2027-04-07',
          startsAt: '2027-04-06T09:00:00Z',
          endsAt: '2027-04-07T02:00:00Z',
        }),
      ],
      [flight, hotel],
    );
    expect(text).toBe(
      [
        'הטיול ליפן · קיוטו',
        '05.04.2027 עד 07.04.2027',
        'כל שעה היא לפי השעון המקומי',
        '',
        'יום ב׳, 5 באפריל',
        '10:00 עד 03:30 למחרת טיסה מ-תל אביב אל אוסקה (הזמנה)',
        '',
        'יום ג׳, 6 באפריל',
        '10:00 עד 12:00 מקדש, Kiyomizu-dera',
        'מ-18:00 צ׳ק-אין, מלון סאקורה (הזמנה)',
        '19:30 ראמן בגיון',
        '',
        'יום ד׳, 7 באפריל',
        'עד 11:00 צ׳ק-אאוט, מלון סאקורה (הזמנה)',
      ].join('\n'),
    );
  });

  it('says a check-in window in words, since a bare dash reverses in a Hebrew chat box', () => {
    const text = copy(
      [
        event('stay', {
          bookingId: 'hotel',
          category: 'lodging',
          endDate: '2027-04-07',
          startsAt: '2027-04-06T08:00:00Z',
          startWindowEnd: '2027-04-06T12:00:00Z',
        }),
      ],
      [hotel],
    );
    expect(text).toContain('17:00 עד 21:00 צ׳ק-אין');
  });

  it('never carries a secret, from its own field or repeated in a title', () => {
    const text = copy(
      [
        event('a', { title: 'צ׳ק-אין Blossom petals X7K9QP' }),
        event('b', { title: 'https://travelive.app/join/7Kq2mBxY dana@example.com' }),
      ],
      [flight, hotel],
      {
        maybeItems: [
          { ...stamp, id: 'i', title: 'אונסן, קוד 4471', createdBy: 'u1', consumed: false },
        ],
      },
    );
    for (const secret of [
      'QWERTY',
      'lossom',
      'petals',
      'SakuraNet',
      '1204',
      'X7K9QP',
      '7Kq2mBxY',
      'dana',
      '4471',
      'street',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('אונסן');
  });

  it('lists what has no day: unscheduled bookings and open ideas', () => {
    const idea = { ...stamp, title: 'שוק נישיקי', createdBy: 'u1', consumed: false };
    const text = copy([], [hotel], {
      maybeItems: [
        { ...idea, id: 'i1', targetDate: '2027-04-06' },
        { ...idea, id: 'i2', title: 'כבר במסלול', consumed: true },
      ],
    });
    expect(text).toContain('הזמנות בלי תאריך\nמלון סאקורה');
    expect(text).toContain('רעיונות\nשוק נישיקי (יום ג׳, 6 באפריל)');
    expect(text).not.toContain('כבר במסלול');
    expect(text).toContain('יום ב׳, 5 באפריל\nאין תוכניות');
  });

  it('keeps a day outside the trip that something lands on, and marks what was skipped', () => {
    const text = copy([event('x', { title: 'נחיתה', date: '2027-04-08', status: 'skipped' })]);
    expect(text).toContain('יום ה׳, 8 באפריל\nנחיתה (דילגנו)');
  });

  it('leaves no invisible direction marks for the assistant to trip on', () => {
    const text = copy([event('x', { title: '\u2066TeamLab\u2069' })]);
    expect(text).toContain('TeamLab');
    expect(text).not.toMatch(/[\u2066-\u2069\u200e\u200f]/u);
  });
});
