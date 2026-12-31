// @vitest-environment jsdom
// **The first await of the whole app, and what happens when nobody answers it** (field
// report #22). `AuthProvider` runs a refresh + `GET /me` before any trip is fetched, so a
// phone with its radios on and no upstream never reached the snapshot the report describes —
// it sat on the boot screen. The offline cold-load path this file guards was already
// designed (`sync-and-offline.md` "Read"): fall back to the last-known identity rather than
// bouncing to /login. It just needed those two awaits to be able to END.
//
// The other half is the one to read twice: silence must arrive at the app as a NETWORK
// failure, not an auth one. If a timeout reached the sign-out branch, the fix for a hang
// would be a forced sign-out with the cached identity wiped — strictly worse than the bug.
//
// Each case mounts a FRESH module graph. `lib/api`'s shared in-flight refresh is
// module-level and only clears in a `.finally()`, so one silent refresh poisons every later
// call in the same graph — the wedge this fix deliberately does not touch (it is a sign-out
// trade-off, backlogged separately), and which would otherwise leak between these tests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { Me } from '@waypoint/shared';
import { USERS } from '../fixtures';
import {
  API_TIMEOUT_MS,
  ME_STORAGE_KEY,
  OUTBOX_OWNER_STORAGE_KEY,
  STAND_IN_AFTER_MS,
} from '../constants';

vi.mock('../lib/cache', () => ({ wipeLocalData: vi.fn().mockResolvedValue(undefined) }));

// The device's half of Web Push, stubbed so the boot's two calls into it are ASSERTABLE:
// what a lapsed session does to this device's subscription is the subject of the last
// describe in this file.
vi.mock('../lib/push', () => ({
  reconcileThisDevice: vi.fn().mockResolvedValue(undefined),
  unsubscribeThisDevice: vi.fn().mockResolvedValue(undefined),
}));

const ME: Me = { user: USERS[0], memberships: [] };

/** A fetch that neither resolves nor rejects — the reported condition, not airplane mode. */
const NEVER = new Promise<never>(() => {});

/** Duck-typed rather than a real `Response`: reading a real body runs through streams that
 *  faked timers stall, and only these three members are ever touched. */
const answers = (status: number) =>
  vi.fn(() => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve({}) }));

async function mountAuth() {
  vi.resetModules();
  const { AuthProvider, useAuth } = await import('./auth-state');
  function Probe() {
    const { status, me } = useAuth();
    return <div>{`${status}:${me?.user.displayName ?? '-'}`}</div>;
  }
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

/** Past both bounds: the boot's wait on the refresh, then `GET /me`. */
async function waitOutTheBoot() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(API_TIMEOUT_MS.FETCH * 2 + 2);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.setItem(ME_STORAGE_KEY, JSON.stringify(ME));
  vi.stubGlobal(
    'fetch',
    vi.fn(() => NEVER),
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('boot with no reception (field report #22)', () => {
  it('reaches a decision instead of sitting on the boot screen forever', async () => {
    await mountAuth();
    expect(screen.getByText('loading:-')).toBeTruthy();

    await waitOutTheBoot();

    expect(screen.queryByText('loading:-')).toBeNull();
  });

  it('renders signed-in from the cached identity rather than signing the user out', async () => {
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
    // The identity a timeout must never throw away — it is the whole offline session.
    expect(localStorage.getItem(ME_STORAGE_KEY)).toBeTruthy();
  });

  // The other side of the same branch, so the bound above cannot be read as "a timeout is
  // always tolerated": a server that ANSWERS and refuses is still a real sign-out.
  it('still drops to anon when the server actually answers with a rejection', async () => {
    vi.stubGlobal('fetch', answers(401));
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText('anon:-')).toBeTruthy();
    expect(localStorage.getItem(ME_STORAGE_KEY)).toBeNull();
  });

  // **The same fallback, on the link that is slow rather than dead** (owner report, low
  // reception abroad). Nothing above fails here — the boot is simply still waiting — and the
  // bound it would eventually hit is twenty seconds away. The cached identity stands in long
  // before that, so the app is signed in and usable while `/me` keeps trying.
  it('renders signed-in from the cache long before the bound, on a link that is merely slow', async () => {
    await mountAuth();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(STAND_IN_AFTER_MS - 1);
    });
    expect(screen.getByText('loading:-')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
  });

  it('signs in normally when the network is healthy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(url.endsWith('/auth/refresh') ? { accessToken: 'tok' } : ME),
        }),
      ),
    );
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
  });
});

/**
 * **A lapsed session is not a sign-out** (ADR-0197 §2.3's 2026-09-16 amendment).
 *
 * The reported state: three people on one trip, two of them with notifications reading OFF
 * in settings and neither having touched the switch, and one phone still receiving
 * everything. This boot is where the two lost it — the refresh cookie was gone, the app
 * dropped to anon, and the revoke that belongs to a deliberate sign-out ran anyway. Nothing
 * asks again (the second door is spent once per install), so it never came back.
 */
describe('a lapsed session leaves this device subscribed', () => {
  it('keeps the subscription when the session simply lapsed', async () => {
    const { unsubscribeThisDevice } = await import('../lib/push');
    vi.stubGlobal('fetch', answers(401));
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText('anon:-')).toBeTruthy();
    // The one thing a sign-in cannot rebuild without a gesture, and the reason this is not
    // symmetrical with `logout`: nobody asked to leave.
    expect(unsubscribeThisDevice).not.toHaveBeenCalled();
  });

  it('re-registers this device once the session is good again', async () => {
    const { reconcileThisDevice } = await import('../lib/push');
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve(url.endsWith('/auth/refresh') ? { accessToken: 'tok' } : ME),
        }),
      ),
    );
    await mountAuth();
    await waitOutTheBoot();

    expect(reconcileThisDevice).toHaveBeenCalled();
  });
});

/** Edits that never reached the server survive a lapse, but only for whoever made them
 *  (ADR-0066 amendment): the outbox flushes under any session, so a second person signing in
 *  must find it empty. */
describe('unsynced edits across a lapsed session', () => {
  const healthy = (me: Me) =>
    vi.fn((url: string) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve(url.endsWith('/auth/refresh') ? { accessToken: 'tok' } : me),
      }),
    );
  const wipe = async () => vi.mocked((await import('../lib/cache')).wipeLocalData);

  beforeEach(async () => {
    (await wipe()).mockClear();
  });

  it('keeps them, marked with their owner, when the session lapses', async () => {
    vi.stubGlobal('fetch', answers(401));
    await mountAuth();
    await waitOutTheBoot();

    expect(localStorage.getItem(OUTBOX_OWNER_STORAGE_KEY)).toBe(ME.user.id);
    const calls = (await wipe()).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(([options]) => options?.keepOutbox === true)).toBe(true);
  });

  it('hands them back when the same person signs in', async () => {
    localStorage.removeItem(ME_STORAGE_KEY);
    localStorage.setItem(OUTBOX_OWNER_STORAGE_KEY, ME.user.id);
    vi.stubGlobal('fetch', healthy(ME));
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
    expect(await wipe()).not.toHaveBeenCalled();
    expect(localStorage.getItem(OUTBOX_OWNER_STORAGE_KEY)).toBeNull();
  });

  it('wipes them before a different person is signed in', async () => {
    localStorage.removeItem(ME_STORAGE_KEY);
    localStorage.setItem(OUTBOX_OWNER_STORAGE_KEY, 'somebody-else');
    vi.stubGlobal('fetch', healthy(ME));
    await mountAuth();
    let finish: () => void = () => {};
    (await wipe()).mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    await waitOutTheBoot();

    expect(await wipe()).toHaveBeenCalledWith();
    expect(screen.getByText('loading:-')).toBeTruthy();
    await act(async () => finish());
    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
  });

  it('signs in from the cache when the server is up but the refresh is not', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        Promise.resolve({ ok: false, status: url.endsWith('/auth/refresh') ? 502 : 401 }),
      ),
    );
    await mountAuth();
    await waitOutTheBoot();

    expect(screen.getByText(`authed:${ME.user.displayName}`)).toBeTruthy();
    expect(await wipe()).not.toHaveBeenCalled();
  });
});
