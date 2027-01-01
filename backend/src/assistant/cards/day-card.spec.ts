import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { DAY_CARD } from './day-card';

// Untyped on purpose: its types bring the browser's, which change `fetch` for the whole backend.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { JSDOM }: any = createRequire(__filename)('jsdom');

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

const answer = (over: Record<string, unknown> = {}) => ({
  trip: { id: 't', name: 'יפן' },
  date: '2031-04-11',
  plans: [],
  openInTravelive: 'https://travelive.example/?trip=t&tab=days&day=2031-04-11',
  ...over,
});
const plan = (over: Record<string, unknown>) => ({ date: '2031-04-11', type: 'other', ...over });

/** Plays the assistant's app: opens the card, answers its hello and hands it a result. */
async function show(value: unknown, { openLinks = true, isError = false } = {}) {
  const sent: Message[] = [];
  const { window } = new JSDOM(DAY_CARD.html, {
    runScripts: 'dangerously',
    beforeParse(w: Record<string, unknown>) {
      // A top window is its own parent, so what the card posts also comes back to it.
      w.postMessage = (message: Message) => sent.push(message);
      w.ResizeObserver = class {
        observe() {}
      };
    },
  });
  const tell = (data: object) =>
    window.dispatchEvent(
      new window.MessageEvent('message', {
        data: { jsonrpc: '2.0', ...data },
        source: window,
      }),
    );
  tell({ id: 0, result: { hostCapabilities: openLinks ? { openLinks: {} } : {} } });
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  tell({
    method: 'ui/notifications/tool-result',
    params: { isError, content: [{ type: 'text', text }] },
  });
  const { document } = window;
  return {
    sent,
    document,
    button: document.querySelector('button')!,
    rows: [...document.querySelectorAll('li')].map((li) => [
      li.querySelector('time')!.textContent,
      li.querySelector('div')!.firstChild!.textContent,
      li.querySelector('small')?.textContent ?? '',
    ]),
  };
}

describe('the day card (ADR-0245)', () => {
  it('shows the day by the clock, and says what is a commitment', async () => {
    const { rows, document } = await show(
      answer({
        plans: [
          plan({ title: 'שוק', place: { name: 'צוקיג׳י' } }),
          plan({ title: 'רכבת', start: '2031-04-11T15:40+09:00', fixed: true, booking: {} }),
          plan({ title: 'מקדש', start: '2031-04-11T09:00+09:00', status: 'skipped' }),
        ],
      }),
    );
    expect(document.querySelector('header')!.textContent).toBe('יום שישי, 11 באפריליפן');
    expect(rows).toEqual([
      ['09:00', 'מקדש', 'דילגנו'],
      ['15:40', 'רכבת', 'הזמנה'],
      ['', 'שוק', 'צוקיג׳י'],
    ]);
  });

  it.each([
    ['2031-04-10', ['15:00', 'צ׳ק-אין · הזמנה']],
    ['2031-04-11', ['', 'לינה · הזמנה']],
    ['2031-04-12', ['11:00', 'צ׳ק-אאוט · הזמנה']],
  ])('shows a stay on %s as what happens that day', async (date, [at, note]) => {
    const stay = plan({
      title: 'Inn',
      type: 'hotel',
      date: '2031-04-10',
      endDate: '2031-04-12',
      start: '2031-04-10T15:00+09:00',
      end: '2031-04-12T11:00+09:00',
      fixed: true,
      booking: {},
    });
    expect((await show(answer({ date, plans: [stay] }))).rows).toEqual([[at, 'Inn', note]]);
  });

  it('never runs what people typed', async () => {
    const title = '<img src=x onerror="document.title=1"><script>document.title=2</script>';
    const { document, rows } = await show(
      answer({ trip: { name: title }, plans: [plan({ title, place: { name: `${title}!` } })] }),
    );
    expect(rows[0][1]).toBe(title);
    expect(document.querySelector('img, li script')).toBeNull();
    expect(document.title).toBe('Travelive');
  });

  it('asks the app for nothing but to open the day', async () => {
    const { button, sent } = await show(answer());
    expect(button.hidden).toBe(false);
    button.click();
    expect(sent.map(({ method }) => method)).toEqual([
      'ui/initialize',
      'ui/notifications/initialized',
      'ui/open-link',
    ]);
    expect(sent.at(-1)!.params).toEqual({ url: answer().openInTravelive });
    expect((await show(answer(), { openLinks: false })).button.hidden).toBe(true);
  });

  it('says so when there is no day to show', async () => {
    const said = async (...args: Parameters<typeof show>) =>
      (await show(...args)).document.querySelector('.say')!.textContent;
    expect(await said(answer())).toBe('אין תוכניות ליום הזה');
    expect(await said({ needsTrip: true, trips: [] })).toBe('לאיזה טיול הכוונה?');
    for (const broken of [show({ error: 'x' }, { isError: true }), show('not json')]) {
      expect((await broken).document.querySelector('.say')!.textContent).toBe(
        'לא הצלחנו להציג את היום',
      );
    }
    const many = Array.from({ length: 13 }, (_, i) => plan({ title: `${i}` }));
    const long = await show(answer({ plans: many }));
    expect(long.rows).toHaveLength(12);
    expect(long.document.querySelector('.say')!.textContent).toBe('ויש עוד ביום הזה');
  });
});
