import { describe, expect, it } from 'vitest';
import { CHROME_CONDENSE_FREES_PX, CHROME_HIDE_ARM_PX, CHROME_SHOW_ARM_PX } from '../constants';
import { clampedTop, CONDENSE_START, stepCondense } from './chrome-condense';
import type { CondenseState } from './chrome-condense';

const DEEP = 1000;
const CLOSED: CondenseState = { closed: true, pivot: DEEP };
const OPEN: CondenseState = { closed: false, pivot: DEEP };
const run = (from: CondenseState, tops: number[]) =>
  tops.reduce((state, top) => stepCondense(state, { top }), from);

describe('the top chrome', () => {
  it('stays whole while its own reserved strip is on screen', () => {
    expect(run(CONDENSE_START, [20, CHROME_CONDENSE_FREES_PX - 1]).closed).toBe(false);
    expect(stepCondense(CLOSED, { top: CHROME_CONDENSE_FREES_PX - 1 }).closed).toBe(false);
  });

  it('goes away on a deliberate scroll down, however slowly it is made', () => {
    expect(run(OPEN, [DEEP + CHROME_HIDE_ARM_PX - 1]).closed).toBe(false);
    expect(run(OPEN, [DEEP + CHROME_HIDE_ARM_PX]).closed).toBe(true);
    const slow = Array.from({ length: CHROME_HIDE_ARM_PX }, (_, i) => DEEP + i + 1);
    expect(run(OPEN, slow).closed).toBe(true);
  });

  it('comes back only after a longer scroll up', () => {
    expect(run(CLOSED, [DEEP - CHROME_SHOW_ARM_PX + 1]).closed).toBe(true);
    expect(run(CLOSED, [DEEP - CHROME_SHOW_ARM_PX]).closed).toBe(false);
  });

  it('does not lose the travel to a wobble the other way', () => {
    const half = CHROME_SHOW_ARM_PX / 2;
    expect(run(CLOSED, [DEEP - half, DEEP - half + 1, DEEP - CHROME_SHOW_ARM_PX]).closed).toBe(
      false,
    );
  });

  it('never flips twice for one direction of travel', () => {
    const down = Array.from({ length: 200 }, (_, i) => i * 7);
    for (const tops of [down, [...down].reverse()]) {
      let state = tops[0] === 0 ? CONDENSE_START : CLOSED;
      let flips = 0;
      for (const top of tops) {
        const next = stepCondense(state, { top });
        if (next.closed !== state.closed) flips++;
        state = next;
      }
      expect(flips).toBe(1);
    }
  });

  it('ignores an offset the content moved, not the finger', () => {
    expect(stepCondense(CLOSED, { top: DEEP - 300, drift: -300 }).closed).toBe(true);
    expect(stepCondense(OPEN, { top: DEEP + 300, drift: 300 }).closed).toBe(false);
  });

  // The iOS report: a fling to the end overshoots and springs back, 80px "up".
  it('is not opened by the rubber band at the end of a page', () => {
    const tops = [DEEP + 80, DEEP + 40, DEEP].map((top) => clampedTop(top, DEEP));
    expect(run(CLOSED, tops).closed).toBe(true);
    expect(clampedTop(-40, DEEP)).toBe(0);
    expect(clampedTop(10, -5)).toBe(0);
  });
});
