import { EDGES } from '../approvals/approval-copy';
import { MAP_VIEW } from './map-picture';
import { cardPage } from './card-page';

const { width, height, unit } = MAP_VIEW;

export const MAP_CARD = cardPage({
  name: 'map_card',
  version: 1,
  title: 'Places on a map',
  seen: 'The person sees these places on a map, with their names under it. Do not list them again. Add only what the card does not say, in a sentence or two.',
  words: {
    edges: { ...EDGES, lodging: EDGES.hotel, transport: EDGES.transit },
    night: 'לינה',
    days: 'המספרים הם ימי הטיול',
    map: 'מפה',
    off: 'לא על המפה: ',
    credit: '© OpenStreetMap · Protomaps',
    empty: 'אין עדיין מקומות עם מיקום על המפה',
    more: 'ויש עוד מקומות',
    failed: 'לא הצלחנו להציג את המפה',
    open: 'פתיחת המפה ב-Travelive',
  },
  css: `
:root { --teal: light-dark(#1f766d, #3fb3a5); --on-teal: light-dark(#fff, #10231f); }
.map { position: relative; border-top: 1px solid var(--line); line-height: 0; }
/* The picture is wider than a phone and its pins keep to the middle, so a narrow card cuts ground only. */
svg { display: block; width: 100%; height: ${height}px; direction: ltr; background: light-dark(#eee8dc, #343027); }
.green { fill: light-dark(#d5e1cc, #364331); }
.water { fill: light-dark(#b7cad8, #213542); }
.river, .minor, .major, .border { fill: none; stroke-linejoin: round; stroke-linecap: round; }
.river { stroke: light-dark(#b7cad8, #213542); stroke-width: 4; }
.minor { stroke: light-dark(#faf8f2, #4d473d); stroke-width: 2.4; }
.major { stroke: light-dark(#fffdf8, #797265); stroke-width: 6; }
.border { stroke: light-dark(#aba393, #6a6458); stroke-width: 2; stroke-dasharray: 8 6; }
.name { fill: light-dark(#4b556b, #cec7ba); stroke: light-dark(#f4f0e7, #29251e); stroke-width: 3px;
  paint-order: stroke; font-size: 12px; text-anchor: middle; direction: rtl; }
.pin rect { fill: var(--teal); stroke: var(--card); stroke-width: 2; }
.pin text { fill: var(--on-teal); font-size: 13px; font-weight: 700; text-anchor: middle; }
.credit { position: absolute; bottom: 0; left: 0; padding: 2px 6px; direction: ltr; font-size: 10px; line-height: 1.4;
  color: light-dark(#3f4757, #e0dacd); background: light-dark(#f4f0e7cc, #29251ecc); }
.num { justify-self: start; align-self: start; min-width: 24px; padding: 1px 6px; border-radius: 12px; direction: ltr;
  background: var(--teal); color: var(--on-teal); font-size: 14px; font-weight: 700; text-align: center; white-space: nowrap; }
`,
  script: `
  const svg = (tag, attributes, text) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    return node;
  };

  function picture({ ground, names, pins }) {
    const root = svg('svg', {
      viewBox: '0 0 ${width} ${height}',
      preserveAspectRatio: 'xMidYMid slice',
      role: 'img',
      'aria-label': words.map,
    });
    const land = svg('g', { transform: 'scale(${unit})' });
    for (const [kind, d] of ground) land.append(svg('path', { class: kind, d }));
    root.append(land);
    for (const [x, y, text] of names) root.append(svg('text', { class: 'name', x, y: y + 4 }, text));
    for (const { x, y, label, width } of pins) {
      const pin = svg('g', { class: 'pin' });
      pin.append(
        svg('rect', { x: x - width / 2, y: y - 12, width, height: 24, rx: 12 }),
        svg('text', { x, y: y + 4.5 }, label),
      );
      root.append(pin);
    }
    const box = el('div', '', 'map');
    box.append(root);
    if (ground.length) box.append(el('div', words.credit, 'credit'));
    return box;
  }

  const edge = ({ type, edge }) =>
    edge === 'night' ? words.night : edge && (words.edges[type] || [])[edge === 'start' ? 0 : 1];

  const names = (places) => {
    const all = places.map((place) => place.name).filter(Boolean);
    return all.slice(0, 3).join(words.dot) + (all.length > 3 ? ' +' + (all.length - 3) : '');
  };

  function card(answer, drawn) {
    if (!Array.isArray(answer.stops)) return undefined;
    const { stops } = answer;
    const number = (text) => el('div', text, 'num');
    const off = answer.notOnMap || [];
    return {
      title: answer.date
        ? date(answer.date, { weekday: 'long', day: 'numeric', month: 'long' })
        : answer.trip.name,
      sub: answer.date ? answer.trip.name : stops.length ? words.days : '',
      top: drawn && stops.length ? picture(drawn) : undefined,
      rows: stops.map((stop) =>
        stop.places
          ? item(number(stop.number), names(stop.places), [])
          : item(
              number(stop.number),
              stop.title || (stop.place && stop.place.name),
              [edge(stop), clock(stop.at), placeOf(stop)],
            ),
      ),
      notes: [off.length ? words.off + off.join(', ') : ''],
    };
  }
`,
});
