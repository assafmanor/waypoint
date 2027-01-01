import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchMediaWiki } from './mediawiki';
import type { EnrichmentFetcher } from './outbound-fetch';

const BUSY = { error: { code: 'cirrussearch-too-busy-error', info: 'Search is too busy' } };
const answering = (...bodies: unknown[]) => {
  const fetchJson = vi.fn();
  for (const body of bodies) fetchJson.mockResolvedValueOnce(body);
  return { fetchJson, fetcher: { fetchJson } as unknown as EnrichmentFetcher };
};

describe('a MediaWiki refusal inside a 200', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is asked again, and the answer that follows is used', async () => {
    const { fetcher } = answering(BUSY, { query: { pages: {} } });
    const result = fetchMediaWiki(fetcher, 'https://commons.wikimedia.org/w/api.php');
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ query: { pages: {} } });
  });

  it('throws when it persists, rather than reading as an empty result', async () => {
    const { fetcher } = answering(BUSY, BUSY, BUSY);
    const result = expect(
      fetchMediaWiki(fetcher, 'https://commons.wikimedia.org/w/api.php'),
    ).rejects.toThrow('cirrussearch-too-busy-error');
    await vi.runAllTimersAsync();
    await result;
  });

  it('takes an id that names nothing as an answer', async () => {
    const { fetcher, fetchJson } = answering({ error: { code: 'no-such-entity' } });
    await fetchMediaWiki(fetcher, 'https://www.wikidata.org/w/api.php');
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });
});
