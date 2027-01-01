import { createRequire } from 'node:module';
import type { AssistantCard } from '../assistant-tool';

// Untyped on purpose: its types bring the browser's, which change `fetch` for the whole backend.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const { JSDOM }: any = createRequire(__filename)('jsdom');

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

/** Plays the assistant's app: opens the card, answers its hello and hands it a result. */
export async function showCard(
  card: AssistantCard,
  value: unknown,
  { openLinks = true, isError = false, extra = undefined as unknown } = {},
) {
  const sent: Message[] = [];
  const { window } = new JSDOM(card.html, {
    runScripts: 'dangerously',
    beforeParse(w: Record<string, unknown>) {
      // A top window is its own parent, so what the card posts also comes back to it.
      w.postMessage = (message: Message) => sent.push(message);
      w.Date = Date; // the test's clock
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
    params: {
      isError,
      content: [{ type: 'text', text }],
      ...(extra !== undefined && { _meta: { 'travelive.app/card': extra } }),
    },
  });
  const { document } = window;
  return {
    sent,
    document,
    button: document.querySelector('button')!,
    rows: [...document.querySelectorAll('li')].map((li) => [
      li.firstChild!.textContent,
      li.lastChild!.firstChild!.textContent,
      li.lastChild!.querySelector('small')?.textContent ?? '',
    ]),
  };
}
