// **When the top chrome gives way to the body** (ADR-0149 §7, 2026-12-31 amendment).
//
// The header OVERLAYS the body and slides by a transform, so nothing it does can move,
// resize or clamp the thing being scrolled. That is what lets this be a plain two-state
// answer: every earlier version was in flow, and spent its rules compensating for the
// 52px of content movement its own collapse caused.
//
// The rule is travel in ONE direction, measured from a pivot (the furthest point reached
// the other way) rather than summed from deltas, so a finger's 1px wobble cannot reset it
// and a slow scroll counts the same as a fling.
import { useEffect, useRef, useState } from 'react';
import { CHROME_CONDENSE_FREES_PX, CHROME_HIDE_ARM_PX, CHROME_SHOW_ARM_PX } from '../constants';

export interface CondenseState {
  closed: boolean;
  /** Where the current travel is measured from: the highest offset since it opened, or the
   *  lowest since it closed. */
  pivot: number;
}

export const CONDENSE_START: CondenseState = { closed: false, pivot: 0 };

export interface ScrollReading {
  top: number;
  /** Movement the CONTENT made, not the finger: a list that shrank clamps the offset, and
   *  counting that as an upward scroll pops the header open under a still hand. */
  drift?: number;
}

/** One scroll reading → the next state. */
export function stepCondense(
  { closed, pivot }: CondenseState,
  { top, drift = 0 }: ScrollReading,
): CondenseState {
  // Up here the body's own reserved strip is showing, so a closed header would leave a
  // blank band where it should be.
  if (top < CHROME_CONDENSE_FREES_PX) return { closed: false, pivot: top };
  const from = pivot + drift;
  if (closed) {
    const deepest = Math.max(from, top);
    return deepest - top >= CHROME_SHOW_ARM_PX
      ? { closed: false, pivot: top }
      : { closed: true, pivot: deepest };
  }
  const highest = Math.min(from, top);
  return top - highest >= CHROME_HIDE_ARM_PX
    ? { closed: true, pivot: top }
    : { closed: false, pivot: highest };
}

/** The offset with iOS's rubber band taken out. Past either end `scrollTop` keeps going and
 *  then springs back, and that return reads as a deliberate scroll the other way: it is what
 *  opened the header by itself at the bottom of every page. */
export function clampedTop(scrollTop: number, maxScroll: number): number {
  return Math.min(Math.max(scrollTop, 0), Math.max(maxScroll, 0));
}

/** Whether `body`'s scroll has put the header's first row away.
 *
 *  `declared` disables it: a surface that states its own chrome (the Map) is not scrolled.
 *
 *  `hold` freezes it for a drag in flight, whose edge auto-scroll (ADR-0116) would otherwise
 *  slide the day pills out from under a finger carrying something to one. */
export function useChromeCondensed(
  body: HTMLElement | null,
  { declared = false, hold = false }: { declared?: boolean; hold?: boolean } = {},
): boolean {
  const [closed, setClosed] = useState(false);
  const holdRef = useRef(hold);
  holdRef.current = hold;
  const readRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setClosed(false);
    if (!body || declared) return;
    let state = CONDENSE_START;
    let last = { top: 0, scrollHeight: body.scrollHeight };

    const read = () => {
      const { scrollHeight, clientHeight } = body;
      const max = scrollHeight - clientHeight;
      const top = clampedTop(body.scrollTop, max);
      // Only the clamp counts as the content's doing. "The extent changed" alone is no
      // evidence: it is always true of the first scroll after a screen has loaded.
      const clamped = scrollHeight < last.scrollHeight && top >= max - 1;
      const drift = clamped ? top - last.top : 0;
      last = { top, scrollHeight };
      state = holdRef.current ? { ...state, pivot: top } : stepCondense(state, { top, drift });
      setClosed(state.closed);
    };
    readRef.current = read;

    body.addEventListener('scroll', read, { passive: true });
    return () => {
      readRef.current = null;
      body.removeEventListener('scroll', read);
    };
  }, [body, declared]);

  // A drag that auto-scrolled to the top ends with no further scroll event to reopen on.
  useEffect(() => {
    if (!hold) readRef.current?.();
  }, [hold]);

  return closed;
}
