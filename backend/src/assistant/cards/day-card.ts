import { EDGES } from '../approvals/approval-copy';
import { cardPage } from './card-page';

export const DAY_CARD = cardPage({
  name: 'day_card',
  version: 2,
  title: 'One day’s plan',
  seen: 'The person sees this day as a card. Do not list it again. Add only what the card does not say, in a sentence or two.',
  words: {
    edges: { ...EDGES, lodging: EDGES.hotel, transport: EDGES.transit },
    stays: ['hotel', 'lodging'],
    night: 'לינה',
    booking: 'הזמנה',
    fixed: 'קבוע',
    skipped: 'דילגנו',
    empty: 'אין תוכניות ליום הזה',
    more: 'ויש עוד ביום הזה',
    failed: 'לא הצלחנו להציג את היום',
    open: 'פתיחה ב-Travelive',
  },
  script: `
  /** One plan as this day shows it: a stay is a check-in, a night or a check-out. */
  function row(plan, day) {
    const [first, last] = words.edges[plan.type] || [];
    if (!plan.endDate || plan.endDate === plan.date) return { plan, at: plan.start };
    if (day === plan.date) return { plan, at: plan.start, label: first };
    if (day === plan.endDate) return { plan, at: plan.end, label: last };
    // A car is held for days without being part of each one's plan.
    if (plan.type === 'car') return undefined;
    return { plan, label: words.stays.includes(plan.type) ? words.night : undefined };
  }

  function card(answer) {
    if (!Array.isArray(answer.plans)) return undefined;
    const when = ({ at }) => (at ? Date.parse(at) : Infinity);
    return {
      title: date(answer.date, { weekday: 'long', day: 'numeric', month: 'long' }),
      sub: answer.trip.name,
      rows: answer.plans
        .map((plan) => row(plan, answer.date))
        .filter(Boolean)
        .sort((a, b) => (when(a) === when(b) ? 0 : when(a) - when(b)))
        .map(({ plan, at, label }) => {
          const skipped = plan.status === 'skipped';
          return item(
            clock(at),
            plan.title || label || words.booking,
            [
              skipped && words.skipped,
              label,
              plan.booking ? words.booking : plan.fixed && words.fixed,
              placeOf(plan),
            ],
            skipped ? 'skipped' : plan.fixed ? 'fixed' : '',
          );
        }),
    };
  }
`,
});
