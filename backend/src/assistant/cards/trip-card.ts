import { EDGES } from '../approvals/approval-copy';
import { cardPage } from './card-page';

export const TRIP_CARD = cardPage({
  name: 'trip_card',
  version: 1,
  title: 'The whole trip',
  seen: 'The person sees the trip day by day as a card. Do not list it again. Add only what the card does not say, in a sentence or two.',
  words: {
    edges: { ...EDGES, lodging: EDGES.hotel, transport: EDGES.transit },
    today: 'היום',
    free: 'אין תוכניות',
    people: 'מטיילים: ',
    ideas: 'רעיונות: ',
    tasks: 'משימות פתוחות: ',
    undated: 'הזמנות בלי תאריך: ',
    empty: 'אין ימים בטיול הזה',
    more: 'ויש עוד ימים בטיול',
    failed: 'לא הצלחנו להציג את הטיול',
    open: 'פתיחת הטיול ב-Travelive',
  },
  css: `
time small { font-weight: 400; }
b { color: var(--amber); font-weight: 600; }
.plans { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.now time small { color: var(--ink); font-weight: 700; }
`,
  script: `
  /** A day on one or two lines. What is booked or fixed stands out. */
  function dayRow(day, plans, today) {
    const side = el('time', date(day, { day: 'numeric', month: 'numeric' }));
    side.append(el('small', day === today ? words.today : date(day, { weekday: 'short' })));
    const going = plans
      .filter((plan) => plan.status !== 'skipped' && plan.title)
      .flatMap((plan) => {
        if (plan.date === day) return [{ ...plan, at: plan.start }];
        // The answer has a stay once, on its first day. Its last day is a plan too.
        const [, last] = words.edges[plan.type] || [];
        return plan.endDate === day && last ? [{ ...plan, at: plan.end, title: last + ' ' + plan.title }] : [];
      })
      .sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity) || 0);
    const li = item(side, '', [], [day === today && 'now', !going.length && 'skipped'].filter(Boolean).join(' '));
    const text = li.lastChild;
    text.className = 'plans';
    if (!going.length) text.textContent = words.free;
    going.forEach((plan, i) => text.append(i ? words.dot : '', el(plan.fixed ? 'b' : 'span', plan.title)));
    return li;
  }

  function card(answer) {
    if (!Array.isArray(answer.days)) return undefined;
    const { days, today } = answer;
    const length = (list) => (Array.isArray(list) ? list.length : 0);
    const count = (label, list) => length(list) > 0 && label + length(list);
    // During the trip, what is behind is not what the person is asking about.
    const going = days.some((day) => day.date === today);
    const day = { day: 'numeric', month: 'long' };
    const plans = days.flatMap((d) => d.plans);
    return {
      title: answer.trip.name,
      sub: [
        date(answer.startDate, day) + ' - ' + date(answer.endDate, day),
        count(words.people, answer.travellers),
      ].filter(Boolean).join(words.dot),
      rows: days.filter((d) => !going || d.date >= today).map((d) => dayRow(d.date, plans, today)),
      notes: [
        [
          count(words.undated, answer.bookingsWithoutDate),
          count(words.tasks, answer.openTasks),
          count(words.ideas, answer.ideas),
        ].filter(Boolean).join(words.dot),
      ],
    };
  }
`,
});
