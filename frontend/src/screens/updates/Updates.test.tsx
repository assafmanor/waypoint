// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { UpdateItem, UpdateLine, Updates as UpdatesData } from '@waypoint/shared';
import { UPDATES_SEEN_STORAGE_KEY } from '../../constants';
import { assistantCopy } from '../../i18n/he-assistant';
import { getNow } from '../../lib/useClock';
import { ApiError } from '../../lib/api';
import { resetUpdatesStore } from '../../state/updates';
import { wrapNav } from '../../test/nav-harness';
import { ToastProvider } from '../../ui/Toast';

const copy = assistantCopy.updates;
const fetchUpdates = vi.fn<() => Promise<UpdatesData>>();
const undoAssistantRequest = vi.fn();
const navigate = vi.fn();
const setTripId = vi.fn();
let offline = false;

vi.mock('../../lib/api', async (original) => ({
  ...(await original<object>()),
  fetchUpdates: () => fetchUpdates(),
  undoAssistantRequest: (...args: unknown[]) => undoAssistantRequest(...args),
}));
vi.mock('../../state/auth-state', () => ({ useAuth: () => ({ me: { user: { id: 'me' } } }) }));
vi.mock('../../state/active-trip-id', () => ({
  useActiveTripId: () => ({ tripId: 't1', setTripId }),
}));
vi.mock('../../lib/outbox', () => ({ useIsOffline: () => offline }));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<object>()),
  useNavigate: () => navigate,
}));
const { default: Updates } = await import('./Updates');

const item: UpdateItem = {
  entityType: 'task',
  entityId: 'k1',
  action: 'added',
  title: 'כרטיס רכבת',
  bookingType: null,
  start: null,
  moved: null,
  facts: [],
  exists: true,
};
const line = (extra: Partial<UpdateLine> = {}): UpdateLine => ({
  id: 'l1',
  trip: { id: 't1', name: 'יפן' },
  actor: {
    id: 'noa',
    displayName: 'נועה',
    avatarHue: 'plum',
    avatarChoice: 'initials',
    googleAvatarUrl: null,
    googleAvatarCopyUrl: null,
    uploadedAvatarUrl: null,
  },
  assistant: null,
  at: new Date(getNow() - 5 * 60_000).toISOString(),
  counts: [{ entityType: 'task', bookingType: null, action: 'added', count: 1 }],
  items: [item],
  day: null,
  ...extra,
});
const byAssistant = (undo: NonNullable<UpdateLine['assistant']>['undo']) =>
  line({ assistant: { requestId: 'r1', name: 'Claude', undo } });

const show = (lines: UpdateLine[], waiting: UpdatesData['waiting'] = []) => {
  fetchUpdates.mockResolvedValue({ waiting, lines });
  return render(wrapNav(<ToastProvider>{<Updates />}</ToastProvider>, { path: '/updates' }));
};
const undoButton = () => screen.findByRole('button', { name: /^ביטול:/ });

beforeEach(() => {
  offline = false;
  localStorage.clear();
  resetUpdatesStore();
  undoAssistantRequest.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the updates page (ADR-0245)', () => {
  it('previews an item, and goes to it only from there, in its own trip', async () => {
    show([line({ trip: { id: 't2', name: 'רומא' } })]);
    fireEvent.click(await screen.findByRole('button', { name: /כרטיס רכבת/ }));
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: copy.goTo.task }));
    expect(setTripId).toHaveBeenCalledWith('t2');
    expect(navigate).toHaveBeenCalledWith('/?tab=index&task=k1', { replace: true });
    expect(screen.queryByRole('button', { name: /^ביטול:/ })).toBeNull();
  });

  it('is no door when the item is gone', async () => {
    show([line({ items: [{ ...item, exists: false }] })]);
    await screen.findByText(/כרטיס רכבת/);
    expect(screen.queryByRole('button', { name: /כרטיס רכבת/ })).toBeNull();
  });

  it("undoes an assistant's request and reads the list again", async () => {
    show([byAssistant('ready')]);
    fireEvent.click(await undoButton());
    await waitFor(() => expect(undoAssistantRequest).toHaveBeenCalledWith('t1', 'r1', false));
    await waitFor(() => expect(fetchUpdates).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(copy.undoneToast)).toBeTruthy();
  });

  it('asks before undoing a change to a booking', async () => {
    show([byAssistant('needs_confirm')]);
    fireEvent.click(await undoButton());
    expect(undoAssistantRequest).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: copy.confirm.ok }));
    await waitFor(() => expect(undoAssistantRequest).toHaveBeenCalledWith('t1', 'r1', true));
  });

  it('asks when the server says it became a commitment since', async () => {
    undoAssistantRequest.mockRejectedValueOnce(new ApiError(409, 'HARD_EVENT_REQUIRES_CONFIRM'));
    show([byAssistant('ready')]);
    fireEvent.click(await undoButton());
    expect(await screen.findByText(copy.confirm.title)).toBeTruthy();
  });

  it('offers no undo for what was undone or edited since, and says which', async () => {
    show([byAssistant('undone'), { ...byAssistant('changed'), id: 'l2' }]);
    expect(await screen.findByText(new RegExp(copy.changedSince))).toBeTruthy();
    expect(screen.getByText(new RegExp(`${copy.undone}$`))).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^ביטול:/ })).toBeNull();
  });

  it('shows the kept list offline, with nothing to press', async () => {
    show([byAssistant('ready')]);
    await undoButton();
    cleanup();
    resetUpdatesStore();
    offline = true;
    fetchUpdates.mockRejectedValue(new TypeError('Failed to fetch'));
    render(wrapNav(<ToastProvider>{<Updates />}</ToastProvider>, { path: '/updates' }));
    expect((await undoButton()).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(copy.offline)).toBeTruthy();
  });

  it('remembers what was read, and says when there is nothing', async () => {
    const { unmount } = show([line()]);
    await waitFor(() => expect(localStorage.getItem(UPDATES_SEEN_STORAGE_KEY)).toBeTruthy());
    unmount();
    show([]);
    expect(await screen.findByText(copy.emptyTitle)).toBeTruthy();
  });

  it('writes every trip over its own changes, the open one first', async () => {
    const other = (n: number) => line({ id: `o${n}`, trip: { id: 't2', name: 'רומא' } });
    show([...[1, 2, 3, 4, 5].map(other), line()]);
    await screen.findByText('יפן');
    const names = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(names()).toEqual(['יפן', 'רומא']);
    // The other trip is folded, and its own button opens the rest.
    expect(screen.getAllByText(/נוספה משימה/)).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: copy.moreLabel(2, 'רומא') }));
    expect(screen.getAllByText(/נוספה משימה/)).toHaveLength(6);
  });

  it('lists what a joined line holds, and previews one of them', async () => {
    const tasks = [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      ...item,
      entityId: `k${n}`,
      title: `משימה ${n}`,
    }));
    show([line({ items: tasks, counts: [{ ...line().counts[0], count: 7 }] })]);
    fireEvent.click(await screen.findByRole('button', { name: /נוספו 7 משימות/ }));
    expect(screen.queryByText('משימה 6')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.more(2) }));
    fireEvent.click(screen.getByRole('button', { name: 'משימה 7' }));
    expect(await screen.findByRole('dialog', { name: 'משימה 7' })).toBeTruthy();
  });

  it('says what each waiting request would do, and opens it', async () => {
    const booking = (action: 'update' | 'delete' | 'create', title: string) => ({
      entityType: 'booking' as const,
      entityId: title,
      action,
      title,
      hard: true,
      startZone: 'Asia/Tokyo',
      endZone: 'Asia/Tokyo',
      fields: [],
    });
    const request = (id: string, items: ReturnType<typeof booking>[]) => ({
      id,
      assistantName: 'Claude',
      tripId: 't1',
      tripName: 'יפן',
      status: 'pending' as const,
      requestedAt: new Date(getNow()).toISOString(),
      answeredAt: null,
      expiresAt: new Date(getNow() + 60 * 60_000).toISOString(),
      items,
    });
    show(
      [],
      [
        request('p1', [booking('delete', 'מלון')]),
        request('p2', [booking('update', 'מלון')]),
        request('p3', [
          booking('create', 'טיסה'),
          booking('create', 'רכבת'),
          booking('delete', 'רכב'),
        ]),
      ],
    );
    fireEvent.click(await screen.findByRole('button', { name: 'לבדיקה: מחיקה: מלון' }));
    expect(navigate).toHaveBeenCalledWith('/assistant/approve/p1');
    expect(screen.getByText('שינוי: מלון')).toBeTruthy();
    expect(screen.getByText('הוספה: טיסה, רכבת · מחיקה: רכב')).toBeTruthy();
  });
});
