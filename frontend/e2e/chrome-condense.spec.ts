// **The top bar slides over the page and never moves it** (ADR-0149 §7, 2026-12-31 amendment).
//
// The defect was geometric: an in-flow header resized the scroller under the finger, so content
// travelled further than the scroll did. Only a real engine has the boxes to assert that on.
// The iOS half (the rubber band's return reading as a scroll up) no desktop engine produces;
// it is pinned on the model in `src/lib/chrome-condense.test.ts`.
import { expect, test, type Page } from '@playwright/test';
import { bootIntoTrip, shortLiveTripDates, todayAt } from './boot';
import { t } from '../src/i18n/he';

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

const NOW = todayAt('10:00');
const TODAY = new Date(NOW).toISOString().slice(0, 10);
const EVENTS = Array.from({ length: 14 }, (_, i) => ({
  id: `ev-${i}`,
  tripId: 't1',
  date: TODAY,
  title: `יעד ${i}`,
  kind: 'soft',
  status: 'planned',
  sortOrder: i,
  source: 'manual',
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  updatedBy: 'u1',
}));

const row = (page: Page) => page.locator('.app').getAttribute('data-chrome-row');

/** Scroll the body to `top` and read everything on every frame until the slide is over. */
const scrollAndWatch = (page: Page, top: number) =>
  page.evaluate(async (to) => {
    const body = document.querySelector('main.body') as HTMLElement;
    const mark = document.querySelector('[data-event="ev-6"]')!;
    const read = () => ({
      content: mark.getBoundingClientRect().top + body.scrollTop,
      bodyTop: body.getBoundingClientRect().top,
      bodyH: body.clientHeight,
      headerBottom: document.querySelector('.header')!.getBoundingClientRect().bottom,
    });
    const frames = [read()];
    body.scrollTop = to;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      frames.push(read());
    }
    return frames;
  }, top);

test.beforeEach(async ({ page }) => {
  await bootIntoTrip(page, { events: EVENTS, now: NOW, dates: shortLiveTripDates(NOW) });
  await page.goto('/');
  await page.locator('nav.nav button', { hasText: t.tabs.days }).click();
  await expect(page.locator('[data-event="ev-6"]')).toBeAttached({ timeout: 20_000 });
  // The tab's entry fade translates the body's content by a few px.
  await page
    .locator('main.body')
    .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await scrollAndWatch(page, 0);
});

test('the header slides both ways without moving or resizing the page', async ({ page }) => {
  expect(await row(page)).toBe('open');
  for (const [top, state] of [
    [400, 'closed'],
    [300, 'open'],
  ] as const) {
    const frames = await scrollAndWatch(page, top);
    expect(await row(page)).toBe(state);
    const [first, last] = [frames[0], frames.at(-1)!];
    for (const f of frames) {
      expect(f.bodyTop).toBe(first.bodyTop);
      expect(f.bodyH).toBe(first.bodyH);
      expect(f.content).toBeCloseTo(first.content, 0);
    }
    expect(Math.abs(last.headerBottom - first.headerBottom)).toBe(52);
  }
});

test('at rest the page starts below the whole header, and condensed it ends at the body', async ({
  page,
}) => {
  const top = await page.evaluate(() => {
    const body = document.querySelector('main.body')!;
    const start = body.getBoundingClientRect().top + parseFloat(getComputedStyle(body).paddingTop);
    return start - document.querySelector('.header')!.getBoundingClientRect().bottom;
  });
  expect(top).toBe(16);
  const closed = (await scrollAndWatch(page, 400)).at(-1)!;
  expect(closed.headerBottom).toBe(closed.bodyTop);
  await expect(page.locator('.hdr-minitrip')).toBeVisible();
  await expect(page.locator('.hdr-trip')).toBeHidden();
});
