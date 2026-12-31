// The updates list as this device holds it (ADR-0245): one copy, read by the bells and by
// the page they open, and kept for reading offline.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { updatesSchema, type Updates } from '@waypoint/shared';
import {
  UPDATES_REFRESH_DEBOUNCE_MS,
  UPDATES_SEEN_STORAGE_KEY,
  UPDATES_STORAGE_KEY,
} from '../constants';
import { fetchUpdates } from '../lib/api';
import { observeVisibility } from '../lib/visibility';
import { useAuth } from './auth-state';

interface Held {
  /** Whose list it is: another account on this device must not see it. */
  userId: string;
  updates: Updates;
}
interface State {
  held: Held | null;
  /** The newest change this person has had on screen. */
  seen: string;
  failed: boolean;
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Full or blocked storage costs the offline copy, not the page.
  }
};

function readHeld(): Held | null {
  try {
    const { userId, updates } = JSON.parse(read(UPDATES_STORAGE_KEY) ?? 'null') as Held;
    return { userId, updates: updatesSchema.parse(updates) };
  } catch {
    return null; // nothing kept, or kept by a version that shaped it differently
  }
}

let state: State | null = null;
const current = (): State =>
  (state ??= { held: readHeld(), seen: read(UPDATES_SEEN_STORAGE_KEY) ?? '', failed: false });

const listeners = new Set<() => void>();
function set(patch: Partial<State>) {
  state = { ...current(), ...patch };
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let latestRead = 0;
async function refresh(userId: string): Promise<void> {
  const mine = (latestRead += 1);
  try {
    const updates = await fetchUpdates();
    // An older answer landing late would bring back what a newer one already dropped.
    if (mine !== latestRead) return;
    const held = { userId, updates };
    write(UPDATES_STORAGE_KEY, JSON.stringify(held));
    set({ held, failed: false });
  } catch {
    if (mine === latestRead) set({ failed: true });
  }
}

let pending: ReturnType<typeof setTimeout> | undefined;
/** Someone else changed the open trip, so the bell may have something to say. */
export function updatesChangedSoon(userId: string | undefined): void {
  if (!userId) return;
  clearTimeout(pending);
  pending = setTimeout(() => void refresh(userId), UPDATES_REFRESH_DEBOUNCE_MS);
}

/** For tests: forget what is in memory, so the next read starts from storage. */
export function resetUpdatesStore(): void {
  clearTimeout(pending);
  latestRead += 1;
  state = null;
}

export interface UpdatesView {
  /** Null until this person's first list arrives. */
  updates: Updates | null;
  /** The last read failed, so what shows is the kept copy. */
  failed: boolean;
  /** Requests waiting for this person's yes. */
  waiting: number;
  /** Someone else changed something since the page was last open: in one trip, or in any. */
  hasNew: (tripId?: string) => boolean;
  refresh: () => Promise<void>;
  markSeen: () => void;
}

export function useUpdates(): UpdatesView {
  const { me } = useAuth();
  const userId = me?.user.id;
  const { held, seen, failed } = useSyncExternalStore(subscribe, current);
  const updates = held && held.userId === userId ? held.updates : null;

  const refreshMine = useCallback(async () => {
    if (userId) await refresh(userId);
  }, [userId]);

  useEffect(() => {
    void refreshMine();
    return observeVisibility({ onResume: () => void refreshMine() });
  }, [refreshMine]);

  const newest = updates?.lines[0]?.at;
  const markSeen = useCallback(() => {
    if (!newest || newest <= current().seen) return;
    write(UPDATES_SEEN_STORAGE_KEY, newest);
    set({ seen: newest });
  }, [newest]);

  return {
    updates,
    failed,
    waiting: updates?.waiting.length ?? 0,
    // Your own assistant's changes are listed for you to check, but they are not news to you.
    hasNew: (tripId) =>
      !!updates?.lines.some(
        (line) =>
          line.actor.id !== userId && line.at > seen && (!tripId || line.trip.id === tripId),
      ),
    refresh: refreshMine,
    markSeen,
  };
}
