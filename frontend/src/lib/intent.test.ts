import { describe, expect, it } from 'vitest';
import { consumeIntent, saveIntent, signInReturnPath } from './intent';

// No jsdom in this repo (see other lib/*.test.ts) — a plain Map-backed fake
// standing in for the Storage interface is enough to exercise the logic.
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => void map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  };
}

describe('deep-link intent', () => {
  it('round-trips a saved path', () => {
    const storage = fakeStorage();
    saveIntent('/join/abc123', storage);
    expect(consumeIntent(storage)).toBe('/join/abc123');
  });

  it('is one-shot — consuming clears it', () => {
    const storage = fakeStorage();
    saveIntent('/join/abc123', storage);
    consumeIntent(storage);
    expect(consumeIntent(storage)).toBeNull();
  });

  it('offers Google sign-in only the pages it may return to, and keeps the intent', () => {
    const storage = fakeStorage();
    saveIntent('/trips/t1', storage);
    expect(signInReturnPath(storage)).toBeNull();
    saveIntent('/assistant/permission/abc', storage);
    expect(signInReturnPath(storage)).toBe('/assistant/permission/abc');
    expect(consumeIntent(storage)).toBe('/assistant/permission/abc');
  });

  it('is null when nothing was saved', () => {
    expect(consumeIntent(fakeStorage())).toBeNull();
  });
});

/* The `join intent` suite lived here. It went with the helpers themselves (ADR-0143 §8):
 * the return from Google no longer auto-joins, so there is no pending-join token to
 * round-trip. `JoinTrip.test.tsx` covers what replaced it — the return lands on the pass
 * and waits for a tap. */
