import type { AssistantCard } from '../assistant-tool';

/** A chat is no place for a longer list. An app may also say how tall the card can be, and clips
 *  what is taller, so `fit` takes rows away until it is not. */
const MAX_ROWS = 12;

const WORDS = {
  dot: ' · ',
  whichTrip: 'לאיזה טיול הכוונה?',
};

interface CardPage extends Omit<AssistantCard, 'uri' | 'html'> {
  /** Apps keep a page by its address, so a changed page needs a new number. The frame below is
   *  part of every card: raise them all when it changes. */
  version: number;
  words: Record<string, unknown> & { empty: string; more: string; failed: string; open: string };
  css?: string;
  /**
   * Script that declares `card(answer, extra)`, from `words`, `el`, `item`, `say` and `date`. It
   * gives back `{ title, sub, top, rows, notes }`, or nothing when the answer is not one it can
   * draw. `extra` is the answer's `CARD_DATA`.
   */
  script: string;
}

/**
 * The page an assistant draws around a `show_…` answer (ADR-0245, MCP Apps). It is the same for
 * everyone and holds no trip: the assistant's app hands it the answer the assistant got.
 *
 * - **View-only.** In Claude a card can call our tools without a prompt, so it never does. Its one
 *   button asks the app to open a link.
 * - **People's text is only ever `textContent`**, or a plan's title could run code here.
 * - Structure takes the host's colours; only amber, for commitments, and teal, for places, are ours.
 * - The handshake is written out instead of bundling the SDK: it is five messages.
 */
export function cardPage({ version, words, css = '', script, ...about }: CardPage): AssistantCard {
  return {
    ...about,
    uri: `ui://travelive/${about.name.replaceAll('_', '-')}-${version}.html`,
    html: page({ ...WORDS, ...words }, css, script),
  };
}

const page = (words: CardPage['words'], css: string, script: string) => `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Travelive</title>
<style>
:root {
  color-scheme: light dark;
  --ink: var(--color-text-primary, light-dark(#16233d, #e7eaf2));
  --muted: var(--color-text-secondary, light-dark(#596073, #a3aec4));
  --card: var(--color-background-primary, light-dark(#fff, #1a2740));
  --line: var(--color-border-tertiary, light-dark(#d5dae3, #34425c));
  --amber: light-dark(#7a5a1e, #f0b254);
  --amber-tint: light-dark(#fcf0da, #3b3020);
}
* { box-sizing: border-box; min-width: 0; }
html, body { margin: 0; background: transparent; }
body { color: var(--ink); font: 16px/1.4 var(--font-sans, system-ui, sans-serif); }
main { border: 1px solid var(--line); border-radius: 12px; background: var(--card); overflow: hidden; }
header { padding: 12px 14px 10px; }
h1 { margin: 0; font-size: 17px; font-weight: 700; }
header p, small { margin: 0; color: var(--muted); font-size: 14px; }
ul { margin: 0; padding: 0; list-style: none; }
li { display: grid; grid-template-columns: 46px 1fr; gap: 10px; padding: 9px 14px; border-top: 1px solid var(--line); }
time { direction: ltr; text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; }
li div, header p, h1 { overflow-wrap: anywhere; }
small { display: block; }
.fixed { background: var(--amber-tint); }
.fixed time, .fixed small { color: var(--amber); }
.skipped { color: var(--muted); }
.say { padding: 12px 14px; border-top: 1px solid var(--line); margin: 0; color: var(--muted); }
.say:first-child { border-top: 0; }
button { display: block; width: 100%; min-height: 46px; border: 0; border-top: 1px solid var(--line);
  background: none; color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
button:focus-visible { outline: 2px solid currentColor; outline-offset: -4px; }
.wait i { display: block; height: 12px; margin: 16px 14px; border-radius: 6px; background: var(--line); }
.wait i:first-child { width: 45%; }
[hidden] { display: none; }
${css}</style>
</head>
<body>
<main>
<section id="card" class="wait" aria-busy="true"><i></i><i></i><i></i></section>
<button id="open" type="button" hidden>${words.open}</button>
</main>
<script>
(() => {
  const words = ${JSON.stringify(words)};
  const box = document.getElementById('card');
  const button = document.getElementById('open');
  let nextId = 1;
  let canOpen = false;
  let maxHeight = Infinity;
  let link;

  const post = (message) => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const say = (text) => el('p', text, 'say');
  const date = (day, format) =>
    new Intl.DateTimeFormat('he-IL', { ...format, timeZone: 'UTC' }).format(new Date(day + 'T12:00:00Z'));
  const clock = (at) => (at ? at.slice(11, 16) : '');

  /** A row: what stands at its side, its title, and the notes under it. */
  function item(side, title, notes, className) {
    const li = el('li', '', className);
    li.append(typeof side === 'string' ? el('time', side) : side);
    const text = el('div', title);
    const said = notes.filter(Boolean);
    if (said.length) text.append(el('small', said.join(words.dot)));
    li.append(text);
    return li;
  }

  /** The place, unless the title already says it. */
  function placeOf(plan) {
    const title = plan.title || '';
    const place = (plan.place && plan.place.name) || '';
    return title && (title.includes(place) || place.includes(title)) ? '' : place;
  }

${script}
  function draw(answer, extra) {
    box.className = '';
    box.removeAttribute('aria-busy');
    const made = answer && answer.trip && card(answer, extra);
    if (!made) {
      box.replaceChildren(say(answer && answer.needsTrip ? words.whichTrip : words.failed));
      return;
    }
    const head = el('header');
    head.append(el('h1', made.title), el('p', made.sub));
    box.replaceChildren(head);
    if (made.top) box.append(made.top);
    const list = el('ul');
    list.append(...made.rows.slice(0, ${MAX_ROWS}));
    box.append(made.rows.length ? list : say(words.empty));
    if (made.rows.length > ${MAX_ROWS}) box.append(more());
    for (const note of (made.notes || []).filter(Boolean)) box.append(say(note));
    link = answer.openInTravelive;
    button.hidden = !(canOpen && link);
    fit();
  }

  const more = () => {
    const node = say(words.more);
    node.id = 'more';
    return node;
  };
  const height = () => Math.ceil(document.body.getBoundingClientRect().height);

  function fit() {
    const list = box.querySelector('ul');
    while (list && list.children.length > 1 && height() > maxHeight) {
      list.lastChild.remove();
      if (!document.getElementById('more')) list.after(more());
    }
  }

  function dress(context) {
    const root = document.documentElement.style;
    if (context.theme) root.colorScheme = context.theme;
    const variables = (context.styles && context.styles.variables) || {};
    for (const [name, value] of Object.entries(variables)) if (value) root.setProperty(name, value);
    const room = context.containerDimensions;
    if (room) maxHeight = room.maxHeight || room.height || Infinity;
    const edge = context.safeAreaInsets;
    if (edge) document.body.style.padding = [edge.top, edge.right, edge.bottom, edge.left].map((n) => (n || 0) + 'px').join(' ');
  }

  function result(params) {
    try {
      const text = params.content.find((c) => c.type === 'text').text;
      draw(params.isError ? undefined : JSON.parse(text), params._meta && params._meta['travelive.app/card']);
    } catch {
      draw(undefined);
    }
  }

  const size = () =>
    post({
      method: 'ui/notifications/size-changed',
      params: { width: Math.ceil(innerWidth), height: height() },
    });

  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data || data.jsonrpc !== '2.0') return;
    if (data.id === 0 && data.result) {
      canOpen = Boolean(data.result.hostCapabilities && data.result.hostCapabilities.openLinks);
      dress(data.result.hostContext || {});
      post({ method: 'ui/notifications/initialized' });
      new ResizeObserver(size).observe(document.body);
    } else if (data.method === 'ui/notifications/tool-result') result(data.params);
    else if (data.method === 'ui/notifications/tool-cancelled') draw(undefined);
    else if (data.method === 'ui/notifications/host-context-changed') dress(data.params || {});
    else if (data.method && data.id !== undefined) post({ id: data.id, result: {} });
  });
  button.addEventListener('click', () =>
    post({ id: nextId++, method: 'ui/open-link', params: { url: link } }),
  );

  post({
    id: 0,
    method: 'ui/initialize',
    params: {
      protocolVersion: '2026-01-26',
      appInfo: { name: 'Travelive', version: '1.0.0' },
      appCapabilities: { availableDisplayModes: ['inline'] },
    },
  });
})();
</script>
</body>
</html>`;
