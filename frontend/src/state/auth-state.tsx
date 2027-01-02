// ADR-0020/0024. The access JWT itself lives in lib/api.ts, not here.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { meSchema, type Me, type UpdateMeInput } from '@waypoint/shared';
import {
  API_BASE_URL,
  deleteAvatar,
  fetchMe,
  refreshAccessToken,
  requestLogout,
  setAccessToken,
  setOnSessionExpired,
  updateMe,
  uploadAvatar,
} from '../lib/api';
import { isNetworkError, isOffline } from '../lib/outbox';
import { wipeLocalData } from '../lib/cache';
import { signInReturnPath } from '../lib/intent';
import { reconcileThisDevice, unsubscribeThisDevice } from '../lib/push';
import { standInAfter, withDeadline } from '../lib/deadline';
import {
  API_PHASE,
  API_TIMEOUT_MS,
  ME_STORAGE_KEY,
  OUTBOX_OWNER_STORAGE_KEY,
  STAND_IN_AFTER_MS,
} from '../constants';

export type AuthStatus = 'loading' | 'anon' | 'authed';

// Identity is cached so a cold reload offline renders signed-in from the last
// known `me` rather than bouncing to /login (the boot refresh + GET /me both
// fail with no network). It is *not* a credential — the access token stays
// in-memory only (ADR-0020) — so caching it doesn't weaken the auth model.
function cacheMe(me: Me): void {
  try {
    localStorage.setItem(ME_STORAGE_KEY, JSON.stringify(me));
  } catch {
    // ignore quota/serialisation failures — the cache is best-effort.
  }
}
function readCachedMe(): Me | null {
  try {
    const raw = localStorage.getItem(ME_STORAGE_KEY);
    return raw ? meSchema.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
function clearCachedMe(): void {
  try {
    localStorage.removeItem(ME_STORAGE_KEY);
  } catch {
    // ignore
  }
}

/** Session lapsed: wipe the device but keep the edits that never reached the server, marked
 *  with their owner. Several requests can report one lapse, and only the first still finds the
 *  cached identity, so a marker already written stands. With no owner to name, nothing is
 *  kept (ADR-0066 amendment). */
function wipeLapsedSession(): Promise<void> {
  let owner: string | null = null;
  try {
    const me = readCachedMe();
    if (me) localStorage.setItem(OUTBOX_OWNER_STORAGE_KEY, me.user.id);
    owner = localStorage.getItem(OUTBOX_OWNER_STORAGE_KEY);
  } catch {
    // No marker, so no keeping.
  }
  clearCachedMe();
  return wipeLocalData({ keepOutbox: owner !== null });
}

/** Must finish before the app is `authed`: that is what starts the outbox flushing. */
async function settleKeptOutbox(userId: string): Promise<void> {
  let owner: string | null = null;
  try {
    owner = localStorage.getItem(OUTBOX_OWNER_STORAGE_KEY);
  } catch {
    // No storage, so nothing was ever kept.
  }
  if (owner === null) return;
  if (owner !== userId) await wipeLocalData();
  clearOutboxOwner();
}
function clearOutboxOwner(): void {
  try {
    localStorage.removeItem(OUTBOX_OWNER_STORAGE_KEY);
  } catch {
    // ignore
  }
}

interface AuthContextValue {
  status: AuthStatus;
  me: Me | null;
  /** `chooseAccount` makes Google ask which account, even when only one is signed in. */
  login: (opts?: { chooseAccount?: boolean }) => void;
  logout: () => Promise<void>;
  /** Read `me` again. Quiet: with no answer, what is already known stands. */
  refreshMe: () => Promise<void>;
  /** Edit your own identity. Throws on failure so the caller can surface it. */
  patchMe: (input: UpdateMeInput) => Promise<void>;
  /** Upload an already-normalized avatar (see `lib/avatar-image.ts`). Throws. */
  setAvatar: (blob: Blob) => Promise<void>;
  /** Delete the uploaded avatar; the server picks the fallback source. Throws. */
  removeAvatar: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [me, setMe] = useState<Me | null>(null);

  // A bearer token that expires mid-session (a 401 lib/api.ts's apiFetch
  // couldn't fix with a silent refresh) drops the app back to signed-out.
  useEffect(() => {
    setOnSessionExpired(() => {
      setAccessToken(null);
      setMe(null);
      setStatus('anon');
      void wipeLapsedSession();
      // **The push subscription is deliberately NOT revoked here** (ADR-0197 §2.3a). This ran
      // `logout`'s revoke, and a lapsed cookie is nobody leaving: the local `unsubscribe()`
      // cannot be undone without a gesture, so a member who had simply not opened the app for
      // a while found notifications reading OFF for good. Signing back in re-posts the device
      // through `reconcileThisDevice` below, and a DIFFERENT person signing in re-owns the row.
    });
    return () => setOnSessionExpired(null);
  }, []);

  // Must refresh *before* GET /me, not rely on apiFetch's reactive 401 retry:
  // with DEV_AUTH=1 an unauthenticated /me answers 200 via the dev stub, so a
  // real session would never get the 401 that triggers a refresh — and lose
  // the race to the stub every time.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      // **The boot waits for the refresh, but not forever** (field-report #22). This is the
      // FIRST await of the whole app, and with the radios on but no upstream it never
      // settled — so the boot screen stayed up before the trip snapshot was even asked for.
      //
      // The refresh bounds its own request and body; this bounds the two together. Giving up
      // costs nothing: it is what a *failed* refresh already does here.
      //
      // **And a bound is only half of it** (owner report, low reception abroad): the wait it
      // ends is twenty seconds long, and on a link that is alive but crawling the whole boot
      // spends them on `BootScreen` before the cached identity below is even reachable — that
      // fallback runs on a FAILURE, and a slow link does not fail. So the two network steps of
      // this boot are one `live` read that the cached identity stands in for after
      // `STAND_IN_AFTER_MS`, and `/me` replaces when it lands.
      const live = (async () => {
        await withDeadline(API_PHASE.BOOT_REFRESH, API_TIMEOUT_MS.FETCH, () =>
          refreshAccessToken(),
        ).catch(() => false);
        return fetchMe();
      })();
      try {
        // Standing in can put the first API call ahead of the token the refresh above is still
        // fetching: that call 401s and `apiFetch` retries it behind the SAME in-flight refresh
        // (`refreshInFlight` coalesces), so it costs a retry and never a sign-out.
        const who = await standInAfter(
          STAND_IN_AFTER_MS,
          live,
          async () => readCachedMe(),
          (cached) => {
            if (cancelled) return;
            setMe(cached);
            setStatus('authed');
          },
        );
        if (cancelled) return;
        await settleKeptOutbox(who.user.id);
        if (cancelled) return;
        setMe(who);
        setStatus('authed');
        cacheMe(who);
        // **The mirror of the sign-out above** (ADR-0197 §2.3 leaves; this arrives). A live
        // session is the moment the server can be told this device is still reachable — and
        // it has to be told, because the row it holds dies without the phone hearing about
        // it: pruned when a push service reports the endpoint gone (§10), revoked from
        // another device's list, rotated. The switch keeps reading on either way, so nothing
        // else would ever notice. Fire-and-forget: it never throws and never prompts, and a
        // boot must not wait on it (see `reconcileThisDevice`).
        void reconcileThisDevice(who.push?.vapidPublicKey);
      } catch (err) {
        if (cancelled) return;
        // Offline cold-load (sync-and-offline.md "Read"): the refresh + /me both
        // fail with no network, but that's not a real sign-out — fall back to the
        // last-known identity so the app renders from cache instead of bouncing
        // to /login. A genuine auth rejection (a 401 while online) still drops to
        // anon and clears the stale identity.
        const cached = readCachedMe();
        if (cached && (isOffline() || isNetworkError(err))) {
          setMe(cached);
          setStatus('authed');
        } else {
          setStatus('anon');
          clearCachedMe();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Full navigation, not a client route — this is server-driven OAuth (ADR-0020).
  const login: AuthContextValue['login'] = ({ chooseAccount = false } = {}) => {
    const returnTo = signInReturnPath();
    const query = new URLSearchParams({
      ...(returnTo && { returnTo }),
      ...(chooseAccount && { chooseAccount: '1' }),
    }).toString();
    window.location.href = `${API_BASE_URL}/auth/google${query && `?${query}`}`;
  };

  const logout = async () => {
    // **Before `requestLogout`, deliberately** (ADR-0197 §2.3). A push subscription is not
    // client-local data — it lives on the server and keeps working after the tab closes,
    // which is the whole point — so `wipeLocalData` cannot reach it, and a phone handed to
    // somebody else would keep waking with this person's deadlines on the lock screen.
    // The server half of the revoke needs a session, so it has to happen while there still
    // is one; the local `unsubscribe()` inside is what makes it true even if that call fails.
    await unsubscribeThisDevice().catch(() => {});
    await requestLogout();
    await wipeLocalData();
    clearOutboxOwner();
    setMe(null);
    setStatus('anon');
    clearCachedMe();
  };

  /** Apply an identity patch (ADR-0133). The response is authoritative — a `User`
   *  is not a syncable entity (§8), so there is nothing to reconcile — and it lands
   *  in the cached copy too, so the offline cold-load path renders the new name
   *  rather than the pre-edit one. */
  const patchMe = async (input: UpdateMeInput) => {
    const next = await updateMe(input);
    setMe(next);
    cacheMe(next);
  };

  const refreshMe = async () => {
    try {
      const next = await fetchMe();
      setMe(next);
      cacheMe(next);
    } catch {
      // Nothing to say: the caller asked for news, and there is none.
    }
  };

  /** Same contract as `patchMe`, for the two writes that carry bytes rather than
   *  fields (ADR-0133 §12) — the response is the new `Me`, so a removal that lands on
   *  the Google photo and one that lands on initials need no client-side guess. */
  const setAvatar = async (blob: Blob) => {
    const next = await uploadAvatar(blob);
    setMe(next);
    cacheMe(next);
  };
  const removeAvatar = async () => {
    const next = await deleteAvatar();
    setMe(next);
    cacheMe(next);
  };

  return (
    <AuthContext.Provider
      value={{ status, me, login, logout, refreshMe, patchMe, setAvatar, removeAvatar }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within <AuthProvider>');
  return ctx;
}

/**
 * The session if there is one, `null` if this subtree has no `AuthProvider` above it.
 *
 * **`useAuth` keeps throwing, and that is not softened here.** For nearly everything a missing
 * provider is a wiring bug and failing loudly is the right answer. This exists for the one
 * shape where absence is a real state to render for rather than a fault: a component that must
 * be **inert** outside a session — the push ask (ADR-0197 §7's second door) is one, because no
 * session means no device to subscribe and nothing to offer.
 */
export function useMaybeAuth() {
  return useContext(AuthContext) ?? null;
}
