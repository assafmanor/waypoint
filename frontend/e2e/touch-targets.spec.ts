// The controls the audit of 2027-01-02 measured under ADR-0017's 44px floor, and the day strip's
// contrast. Both are invisible to jsdom: a reach is an `::after`, and an ink is an opacity.
import { expect, test, type Page } from '@playwright/test';
import { bootIntoTrip, TRIP_ID } from './boot';

const NOW = Date.parse('2026-07-08T12:00:00.000Z');
const DAY = '2026-07-08';
const stamps = {
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
  updatedBy: 'u1',
};
const places = [{ id: 'p', tripId: TRIP_ID, name: 'Shibuya', lat: 35.6, lng: 139.7, ...stamps }];
const event = (id: string, from: string, to: string) => ({
  id,
  tripId: TRIP_ID,
  date: DAY,
  title: id,
  category: 'sightseeing',
  placeId: 'p',
  kind: 'soft',
  status: 'planned',
  startsAt: `${DAY}T${from}:00.000Z`,
  endsAt: `${DAY}T${to}:00.000Z`,
  sortOrder: 0,
  source: 'manual',
  ...stamps,
});

async function openDay(page: Page, width = 360) {
  await page.setViewportSize({ width, height: 800 });
  await bootIntoTrip(page, {
    now: NOW,
    places,
    events: [event('now', '11:30', '12:30'), event('later', '12:45', '14:00')],
  });
  await page.goto('/?tab=days');
  await page.locator('.wp-dayhead').waitFor();
}

/** What a finger gets, by asking the page at each pixel out from the control's centre. */
const targets = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const r = el.getBoundingClientRect();
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      const hits = (x: number, y: number) => el.contains(document.elementFromPoint(x, y));
      const reach = (dx: number, dy: number) => {
        let n = 0;
        while (n < 200 && hits(cx + dx * (n + 1), cy + dy * (n + 1))) n++;
        return n;
      };
      return {
        name: el.getAttribute('aria-label') ?? el.textContent?.trim(),
        w: reach(1, 0) + reach(-1, 0) + 1,
        h: reach(0, 1) + reach(0, -1) + 1,
        above: hits(cx, r.top - 5),
        below: hits(cx, r.bottom + 5),
      };
    }),
  );

test('every verb of an open event and the day head can be hit at 360', async ({ page }) => {
  await openDay(page);
  const expectReach = async (selector: string, count: number) => {
    const found = await targets(page, selector);
    expect(found.length, selector).toBe(count);
    for (const target of found) {
      expect(target.h, `${target.name} height`).toBeGreaterThanOrEqual(44);
      expect(target.w, `${target.name} width`).toBeGreaterThanOrEqual(44);
      expect(target, `${target.name} 5px out`).toMatchObject({ above: true, below: true });
    }
  };
  await expectReach('.wp-dayhead-acts .new-event-btn', 2);

  for (const [title, verbs] of [
    ['now', 4],
    ['later', 4],
  ] as const) {
    const card = page.locator('.wp-event', { hasText: title }).first();
    const face = card.locator('.wp-event-face');
    await page.waitForTimeout(500);
    if ((await face.getAttribute('aria-expanded')) !== 'true')
      await card.locator('.wp-event-title-txt').click();
    await expect(face).toHaveAttribute('aria-expanded', 'true');
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(500);
    const open = '.wp-event-face[aria-expanded="true"] ~ .wp-event-actions';
    await expectReach(`${open} .wp-event-act:not(.stepper), ${open} .step`, verbs);
  }
});

for (const theme of ['light', 'dark'] as const) {
  test(`a day ahead is readable on the strip, ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await openDay(page);
    const ratios = await page.locator('.wp-daypill.future').evaluateAll((pills) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      // Composited the way the page does it: every ground from the root down, then the ink, each
      // at its own element's effective opacity.
      const paint = (chain: Element[], ink?: string, alpha = 1) => {
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 1, 1);
        for (const el of chain) {
          ctx.fillStyle = getComputedStyle(el).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
        }
        if (ink) {
          ctx.globalAlpha = alpha;
          ctx.fillStyle = ink;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return pills.flatMap((pill) =>
        ['.l', '.n'].map((part) => {
          const el = pill.querySelector(part)!;
          const chain: Element[] = [];
          for (let at: Element | null = el; at; at = at.parentElement) chain.unshift(at);
          const alpha = chain.reduce((a, at) => a * Number(getComputedStyle(at).opacity), 1);
          const [hi, lo] = [paint(chain), paint(chain, getComputedStyle(el).color, alpha)].sort(
            (a, b) => b - a,
          );
          return (hi + 0.05) / (lo + 0.05);
        }),
      );
    });
    expect(ratios.length).toBeGreaterThan(0);
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
    const past = page.locator('.wp-daypill.past').first();
    expect(Number(await past.evaluate((el) => getComputedStyle(el).opacity))).toBeLessThan(0.6);
  });
}
