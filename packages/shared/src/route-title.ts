/** The separator inside a stored route title. Data the app writes and reads back, not copy: see
 *  `frontend/src/lib/route-title.ts`, which parses it. */
export const ROUTE_TITLE_ARROW = '←';

/** A transport booking's stored title, derived from its route (ADR-0059 §3):
 *  `origin ← dest` — either endpoint may be blank. Returns '' when both are blank,
 *  which the sheet reads as "route required". This title backs the linked event's
 *  title and any place-less fallback, so a flight never carries a name. */
export function routeTitle(origin: string, dest: string): string {
  return [origin.trim(), dest.trim()].filter(Boolean).join(` ${ROUTE_TITLE_ARROW} `);
}
