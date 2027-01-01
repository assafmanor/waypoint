import { EDGES, TYPE } from '../approvals/approval-copy';
import { cardPage } from './card-page';

export const BOOKINGS_CARD = cardPage({
  name: 'bookings_card',
  version: 1,
  title: 'The trip’s bookings',
  seen: 'The person sees these bookings as a card. Do not list them again. Add only what the card does not say, in a sentence or two.',
  words: {
    sub: 'הזמנות',
    types: TYPE,
    edges: EDGES,
    undated: 'בלי תאריך',
    skipped: 'דילגנו',
    past: 'הזמנות שכבר עברו: ',
    hidden: 'קודים ופרטי WiFi מופיעים רק ב-Travelive',
    empty: 'אין הזמנות להצגה',
    more: 'ויש עוד הזמנות',
    failed: 'לא הצלחנו להציג את ההזמנות',
    open: 'פתיחת ההזמנות ב-Travelive',
  },
  css: `
li time { color: var(--amber); }
.skipped time { color: inherit; }
`,
  script: `
  // Kept left to right, or the later hour would be read first.
  const ltr = (text) => '\\u2066' + text + '\\u2069';
  const short = { day: 'numeric', month: 'numeric' };

  /** When it is, as its kind says it: a stay or a car by its two days, the rest by the clock. */
  function when(booking) {
    const { start, end, endDate } = booking;
    if (booking.scheduled === false) return [words.undated];
    const [first, last] = words.edges[booking.type] || [];
    if (endDate && endDate !== booking.date && first) {
      return [
        start && first + ' ' + clock(start),
        last + ' ' + date(endDate, short) + (end ? ' ' + clock(end) : ''),
      ];
    }
    return [start && ltr(clock(start) + (end ? '-' + clock(end) : ''))];
  }

  function route({ from, to }) {
    const ends = [from, to].map((place) => place && place.name).filter(Boolean);
    return ends.join(' ← ');
  }

  function card(answer) {
    if (!Array.isArray(answer.bookings)) return undefined;
    const now = Date.now();
    // Without an end, a booking is behind once its day is over everywhere.
    const over = ({ date: day, endDate, end }) =>
      Boolean(day) && Date.parse(end || (endDate || day) + 'T23:59-12:00') < now;
    const at = ({ date: day, start }) => (day ? Date.parse(start || day + 'T23:59Z') : Infinity);
    const ahead = answer.bookings.filter((booking) => !over(booking));
    const past = answer.bookings.length - ahead.length;
    // A finished trip has only past ones, and then they are the answer.
    const shown = (ahead.length ? ahead : [...answer.bookings])
      .sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
    return {
      title: words.sub,
      sub: answer.trip.name,
      rows: shown.map((booking) => {
        const skipped = booking.status === 'skipped';
        const type = words.types[booking.type];
        const way = route(booking);
        return item(
          booking.date ? date(booking.date, short) : '-',
          booking.title || type,
          [
            skipped && words.skipped,
            booking.title !== type && type,
            booking.flightNumber && ltr(booking.flightNumber),
            ...when(booking),
            way !== booking.title && way,
            placeOf(booking),
          ],
          skipped ? 'skipped' : '',
        );
      }),
      notes: [
        ahead.length && past ? words.past + past : '',
        shown.some((booking) => booking.hiddenFromAssistants) && words.hidden,
      ],
    };
  }
`,
});
