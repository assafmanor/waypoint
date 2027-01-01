import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showCard } from '../testing/show-card';
import { BOOKINGS_CARD } from './bookings-card';
import { ADD_DOCUMENT_CARD, DOCUMENTS_CARD } from './document-cards';
import { MAP_CARD } from './map-card';
import { TRIP_CARD } from './trip-card';

const trip = { id: 't', name: 'יפן' };
const openInTravelive = 'https://travelive.example/?trip=t';
const EVIL = '<img src=x onerror="document.title=1"><script>document.title=2</script>';
const notes = ({ document }: { document: { querySelectorAll(s: string): Iterable<Element> } }) =>
  [...document.querySelectorAll('.say')].map(
    (node) => (node as { textContent: string }).textContent,
  );
interface Element {
  textContent: string;
}

describe('the other cards (ADR-0245)', () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date('2031-04-12T03:00Z'), toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it.each([
    [BOOKINGS_CARD, { bookings: [{ title: EVIL, type: 'other', date: '2031-04-13' }] }],
    [
      TRIP_CARD,
      {
        startDate: '2031-04-10',
        endDate: '2031-04-10',
        days: [{ date: '2031-04-10', plans: [{ title: EVIL, date: '2031-04-10' }] }],
      },
    ],
    [DOCUMENTS_CARD, { documents: [{ name: EVIL, type: 'ticket', for: [EVIL] }] }],
    [ADD_DOCUMENT_CARD, { document: { name: EVIL, type: 'ticket', for: EVIL } }],
    [MAP_CARD, { stops: [{ number: EVIL, title: EVIL, place: { name: EVIL } }], notOnMap: [EVIL] }],
  ])(
    '$name never runs what people typed, and asks for nothing but its link',
    async (card, over) => {
      const extra = {
        ground: [],
        names: [[9, 9, EVIL]],
        pins: [{ x: 1, y: 1, label: EVIL, width: 9 }],
      };
      const shown = await showCard(card, { trip, openInTravelive, ...over }, { extra });
      expect(shown.document.body.textContent).toContain(EVIL);
      expect(shown.document.querySelector('img, section script')).toBeNull();
      expect(shown.document.title).toBe('Travelive');
      shown.button.click();
      expect(shown.sent.at(-1)).toMatchObject({
        method: 'ui/open-link',
        params: { url: openInTravelive },
      });
      expect(shown.sent).toHaveLength(3);
    },
  );

  it('shows the bookings ahead by date, and never a code', async () => {
    const shown = await showCard(BOOKINGS_CARD, {
      trip,
      bookings: [
        { type: 'activity', title: 'teamLab', scheduled: false, confirmationCode: 'TL1' },
        {
          type: 'hotel',
          title: 'Inn',
          date: '2031-04-10',
          endDate: '2031-04-14',
          start: '2031-04-10T15:00+09:00',
          end: '2031-04-14T11:00+09:00',
          confirmationCode: 'QWXYZP',
          wifi: { password: 'sakura' },
          room: '1408',
        },
        {
          type: 'flight',
          title: 'הביתה',
          date: '2031-04-14',
          start: '2031-04-14T15:30+09:00',
          end: '2031-04-14T20:15+03:00',
          flightNumber: 'LY92',
          from: { name: 'NRT' },
          to: { name: 'TLV' },
          hiddenFromAssistants: ['confirmationCode'],
        },
        { type: 'restaurant', title: 'Sushi', date: '2031-04-10', start: '2031-04-10T19:00+09:00' },
      ],
    });
    expect(
      shown.rows.map((row) => row.map((text: string) => text.replace(/[\u2066\u2069]/g, ''))),
    ).toEqual([
      ['10.4', 'Inn', 'לינה · צ׳ק-אין 15:00 · צ׳ק-אאוט 14.4 11:00'],
      ['14.4', 'הביתה', 'טיסה · LY92 · 15:30-20:15 · NRT ← TLV'],
      ['-', 'teamLab', 'פעילות · בלי תאריך'],
    ]);
    expect(notes(shown)).toEqual([
      'הזמנות שכבר עברו: 1',
      'קודים ופרטי WiFi מופיעים רק ב-Travelive',
    ]);
    expect(shown.document.body.querySelector('section').textContent).not.toMatch(
      /QWXYZP|sakura|1408|TL1/,
    );
  });

  it('shows a finished trip’s bookings', async () => {
    const sushi = { type: 'restaurant', title: 'Sushi', date: '2031-04-01' };
    expect((await showCard(BOOKINGS_CARD, { trip, bookings: [sushi] })).rows).toHaveLength(1);
  });

  it('shows the trip from today on, with a stay on its first and last day', async () => {
    const day = (date: string, ...plans: object[]) => ({
      date,
      plans: plans.map((plan) => ({ date, ...plan })),
    });
    const answer = {
      trip,
      startDate: '2031-04-11',
      endDate: '2031-04-14',
      travellers: ['א', 'ב'],
      ideas: [{}],
      days: [
        day('2031-04-11', {
          title: 'Inn',
          type: 'hotel',
          fixed: true,
          endDate: '2031-04-14',
          end: '2031-04-14T11:00+09:00',
        }),
        day('2031-04-12', { title: 'Walk' }, { title: 'Museum', status: 'skipped' }),
        day('2031-04-13'),
        day('2031-04-14', { title: 'Flight', fixed: true, start: '2031-04-14T15:00+09:00' }),
      ],
    };
    const before = await showCard(TRIP_CARD, { ...answer, today: '2031-04-01' });
    expect(before.rows.map(([side]) => side)).toHaveLength(4);
    expect(before.document.querySelector('header p').textContent).toBe(
      '11 באפריל - 14 באפריל · מטיילים: 2',
    );
    expect(notes(before)).toEqual(['רעיונות: 1']);
    const during = await showCard(TRIP_CARD, { ...answer, today: '2031-04-12' });
    expect([...during.document.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      '12.4היוםWalk',
      '13.4יום א׳אין תוכניות',
      '14.4יום ב׳צ׳ק-אאוט Inn · Flight',
    ]);
  });

  it('puts the same numbers on the map and under it, and lists without the picture too', async () => {
    const answer = {
      trip,
      date: '2031-04-12',
      stops: [
        { number: '1', title: 'Inn', type: 'hotel', edge: 'night', place: { name: 'Inn' } },
        { number: '2', title: 'Sushi', at: '2031-04-12T19:00+09:00', place: { name: 'Ginza' } },
      ],
      notOnMap: ['Airport'],
    };
    const extra = {
      ground: [['water', 'M0 0l9 9z']],
      names: [[5, 5, 'טוקיו']],
      pins: [{ x: 1, y: 1, label: '1-2', width: 30 }],
    };
    const rows = [
      ['1', 'Inn', 'לינה'],
      ['2', 'Sushi', '19:00 · Ginza'],
    ];
    const drawn = await showCard(MAP_CARD, answer, { extra });
    expect(drawn.rows).toEqual(rows);
    expect(notes(drawn)).toEqual(['לא על המפה: Airport']);
    expect(drawn.document.querySelector('.pin text').textContent).toBe('1-2');
    expect(drawn.document.querySelector('.credit').textContent).toContain('OpenStreetMap');
    const plain = await showCard(MAP_CARD, answer);
    expect(plain.rows).toEqual(rows);
    expect(plain.document.querySelector('svg')).toBeNull();
    const whole = {
      trip,
      stops: [{ number: '1-3', places: ['a', 'b', 'c', 'd'].map((name) => ({ name })) }],
    };
    expect((await showCard(MAP_CARD, whole)).rows).toEqual([['1-3', 'a · b · c +1', '']]);
  });
});
