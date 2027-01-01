import type { EnrichmentFetcher } from './outbound-fetch';

/** An id that names nothing is an answer, and the only error that is one. */
const NO_SUCH_ENTITY = 'no-such-entity';

/** Waits before asking again. Measured 2027-01-01 from Railway: 7 of 25 first asks were refused as
 *  `cirrussearch-too-busy-error`, 5 of those again two seconds later, none the third time. */
const RETRY_DELAYS_MS = [2000, 4000];

/** **MediaWiki refuses with a `200`.** "Too busy", "rate limited" and "read-only" arrive as
 *  `{ error: { code } }` in a successful response, which reads as an empty result to anyone
 *  looking for pages. Thrown, so the orchestrator retries it as an outage instead of recording
 *  "this place has no photo" for the length of a miss (ADR-0166 §26). */
export class MediaWikiError extends Error {
  constructor(
    readonly code: string,
    info?: string,
  ) {
    super(`mediawiki refused: ${code}${info ? ` (${info.slice(0, 200)})` : ''}`);
    this.name = 'MediaWikiError';
  }
}

export async function fetchMediaWiki<T>(fetcher: EnrichmentFetcher, url: string): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const body = await fetcher.fetchJson<T & { error?: { code?: string; info?: string } }>(url);
    if (!body.error || body.error.code === NO_SUCH_ENTITY) return body;
    if (attempt >= RETRY_DELAYS_MS.length) {
      throw new MediaWikiError(body.error.code ?? 'unknown', body.error.info);
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}
