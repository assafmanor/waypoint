// The trip's name against everything that shares its row, in the fullest header the app draws:
// five people, another trip to switch to, a 16-letter name. The assistant button cut it to
// "הטיול ה…" (ADR-0245); jsdom reports every rect as zero, so only a browser can see that.
import { expect, test } from '@playwright/test';
import { bootIntoTrip, shortLiveTripDates, twoTrips } from './boot';

for (const width of [360, 390]) {
  test(`a 16-letter name is whole beside five people at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    // A finished trip, so the app still opens into this one.
    const over = { ...shortLiveTripDates(Date.now() - 90 * 86_400_000), id: 't2' };
    await bootIntoTrip(page, {
      tripName: 'הטיול הגדול ליפן',
      coMembers: ['דנה', 'יונתן', 'נועה', 'עומר'],
      otherTrips: [{ ...twoTrips()[1], ...over }],
    });
    await page.goto('/');
    await expect(page.locator('.hdr-people-count')).toHaveText('5');
    await expect(page.locator('.hdr-swap')).toBeVisible();

    // `Range`, not `scrollWidth`: rounded widths miss the pixel that draws an ellipsis.
    const clipped = await page.locator('.trip-name').evaluate(async (el) => {
      await document.fonts.ready;
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().width - el.getBoundingClientRect().width;
    });
    expect(clipped).toBeLessThanOrEqual(0.5);
  });
}
