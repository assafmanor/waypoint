// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Trip } from '@waypoint/shared';
import { t } from '../i18n/he';
import { DRAG_HOLD_MS } from '../constants';
import { daysUntilStartOnDevice } from '../lib/mode';
import { setSimulatedNow } from '../lib/useClock';
import { wrapNav } from '../test/nav-harness';
import { ActiveTripIdProvider } from '../state/active-trip-id';

const TRIPS: Trip[] = vi.hoisted(() => [
  {
    id: 't1',
    name: 'איסלנד עם המשפחה',
    destination: 'Iceland',
    startDate: '2020-01-01',
    endDate: '2035-12-31',
    timezone: 'UTC',
    createdBy: 'u1',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    updatedBy: 'u1',
  },
  {
    id: 't2',
    name: 'סוף שבוע ברומא',
    destination: 'Rome',
    startDate: '2035-01-01',
    endDate: '2035-01-05',
    timezone: 'UTC',
    createdBy: 'u1',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    updatedBy: 'u1',
  },
  {
    id: 't3',
    name: 'ליסבון',
    destination: 'Lisbon',
    startDate: '2024-03-01',
    endDate: '2024-03-08',
    timezone: 'UTC',
    createdBy: 'u1',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    updatedBy: 'u1',
  },
]) as Trip[];

// Pinned, so `chipSoon`'s countdown means the same thing on every day this suite runs
// (frontend/CLAUDE.md — a spec that reads the system clock passes for the wrong reason).
const NOW = Date.parse('2026-08-30T09:00:00.000Z');

// Only the finished trip was ever opened on this device, and its one visited place has a
// picture: the cover `tripRecap` picks is the one its card shows (ADR-0240 §7).
const LISBON = vi.hoisted(() => {
  const stamp = { tripId: 't3', createdAt: '', updatedAt: '', updatedBy: 'u1' };
  return {
    trip: { id: 't3', startDate: '2024-03-01', endDate: '2024-03-08' },
    events: [
      {
        id: 'e1',
        date: '2024-03-02',
        title: 'Belém',
        kind: 'soft',
        status: 'done',
        placeId: 'p1',
        startsAt: '2024-03-02T10:00:00.000Z',
        endsAt: '2024-03-02T13:00:00.000Z',
        sortOrder: 0,
        source: 'manual',
        ...stamp,
      },
    ],
    bookings: [],
    places: [{ id: 'p1', name: 'Belém', lat: 38.69, lng: -9.21, ...stamp }],
    maybeItems: [],
    travelModeOverrides: [],
    enrichments: {
      p1: {
        image: {
          url: '/assets/belem.jpg',
          mimeType: 'image/jpeg',
          width: 800,
          height: 600,
          sizeBytes: 1,
          source: 'wikimedia_commons',
          license: 'CC BY-SA 4.0',
          confidence: 1,
          fetchedAt: '',
        },
      },
    },
  };
});

vi.mock('../lib/cache', () => ({
  loadTripList: vi.fn().mockResolvedValue({ trips: TRIPS, fromCache: false }),
  readCachedSnapshot: vi.fn(async (tripId: string) => (tripId === 't3' ? LISBON : null)),
}));
vi.mock('../state/auth-state', () => ({
  useAuth: () => ({
    status: 'authed',
    me: {
      user: {
        id: 'u1',
        email: 'a@example.com',
        displayName: 'אסף',
        avatarHue: 'denim',
        avatarChoice: 'initials',
        googleAvatarUrl: null,
        uploadedAvatarUrl: null,
        createdAt: '2024-01-01T00:00:00.000Z',
      },
      memberships: [],
    },
  }),
}));
vi.mock('../lib/outbox', () => ({ useIsOffline: () => false }));
vi.mock('../state/updates', () => ({ useUpdates: () => ({ waiting: 0, hasNew: () => true }) }));
vi.mock('../lib/trip-handoff', () => ({ beginTripHandoff: () => false }));

const { AllTrips } = await import('./AllTrips');

describe('AllTrips sharing entry', () => {
  beforeEach(() => setSimulatedNow(NOW));
  afterEach(() => {
    cleanup();
    setSimulatedNow(null);
  });

  /** jsdom implements no `PointerEvent`, so the hook is written to accept an event carrying
   *  neither `isPrimary` nor `button` — a `MouseEvent` is exactly that. */
  const pointer = (el: Element, type: string, y: number) =>
    el.dispatchEvent(new MouseEvent(type, { clientX: 10, clientY: y, bubbles: true }));

  const renderTrips = (onShare = vi.fn()) => {
    const view = render(
      wrapNav(
        <ActiveTripIdProvider>
          <AllTrips onOpenAccount={() => {}} onOpenUpdates={() => {}} onShare={onShare} />
        </ActiveTripIdProvider>,
      ),
    );
    return { ...view, onShare };
  };

  // **The share control is gone from the row; the gesture is the way in** (ADR-0033's
  // 2026-08-30 amendment §1). The icon cost 42px of the content column and wrapped the meta
  // onto a third line — the owner's report. `useHoldToOpen` is the app's existing answer.
  it('opens the share sheet on a hold, for the card the finger was on', async () => {
    const { onShare } = renderTrips();
    await screen.findByText('סוף שבוע ברומא');

    vi.useFakeTimers();
    try {
      pointer(screen.getByText('סוף שבוע ברומא').closest('button')!, 'pointerdown', 10);
      // Inside `act`: the hold fires through a state update in the host, and an advance
      // outside it leaves React's queue unflushed.
      act(() => vi.advanceTimersByTime(DRAG_HOLD_MS));
    } finally {
      vi.useRealTimers();
    }
    expect(onShare).toHaveBeenCalledWith(expect.objectContaining({ id: 't2' }), false);
  });

  // There is no ModeProvider here, so the card's own bucket says "finished" (ADR-0239 §5):
  // the sheet then opens on read and mints no invite the join route would refuse.
  it('tells the sheet a past card is finished', async () => {
    const { onShare } = renderTrips();
    await screen.findByText('ליסבון');

    vi.useFakeTimers();
    try {
      pointer(screen.getByText('ליסבון').closest('button')!, 'pointerdown', 10);
      act(() => vi.advanceTimersByTime(DRAG_HOLD_MS));
    } finally {
      vi.useRealTimers();
    }
    expect(onShare).toHaveBeenCalledWith(expect.objectContaining({ id: 't3' }), true);
  });

  // Time arbitrates, not direction: a finger that moved was scrolling the list, and a list
  // that opened a sheet mid-scroll would be unusable.
  it('does not share on a hold that turns into a scroll', async () => {
    const { onShare } = renderTrips();
    await screen.findByText('סוף שבוע ברומא');

    vi.useFakeTimers();
    try {
      const card = screen.getByText('סוף שבוע ברומא').closest('button')!;
      pointer(card, 'pointerdown', 10);
      pointer(card, 'pointermove', 90);
      act(() => vi.advanceTimersByTime(DRAG_HOLD_MS));
    } finally {
      vi.useRealTimers();
    }
    expect(onShare).not.toHaveBeenCalled();
  });

  // The row costs nothing for the gesture: no button of its own, on any card.
  it('renders no share control on the list', async () => {
    const { container } = renderTrips();
    await screen.findByText('איסלנד עם המשפחה');

    expect(container.querySelector('.trip-share-action')).toBeNull();
    expect(screen.queryByRole('button', { name: t.share.entry })).toBeNull();
  });

  // §2/§3: the countdown is the one fact that varies inside a section and keeps the freed
  // slot; `הסתיים` repeated its own section heading and is deleted.
  it('shows a countdown on an upcoming trip and no chip on a finished one', async () => {
    const { container } = renderTrips();
    await screen.findByText('ליסבון');

    const soon = screen.getByText('סוף שבוע ברומא').closest('button')!;
    expect(soon.querySelector('.chip.soon')?.textContent).toBe(
      t.shell.allTrips.chipSoon(daysUntilStartOnDevice(TRIPS[1].startDate, new Date(NOW))),
    );
    expect(screen.getByText('ליסבון').closest('button')!.querySelector('.chip')).toBeNull();
    expect(container.querySelector('.chip.past')).toBeNull();
  });

  // ADR-0240 §7: a finished trip is a memory, not a disabled row, so its card is the same
  // card as an upcoming one's.
  it("shows a finished trip's cover in its flag slot, and the flag without one", async () => {
    renderTrips();
    const past = (await screen.findByText('ליסבון')).closest('button')!;
    await waitFor(() => expect(past.querySelector('.flag img')).not.toBeNull());
    expect(past.querySelector('.flag img')!.getAttribute('src')).toContain('/assets/belem.jpg');

    const soon = screen.getByText('סוף שבוע ברומא').closest('button')!;
    expect(soon.querySelector('.flag img')).toBeNull();
    expect(soon.querySelector('.flag')!.textContent).not.toBe('');
  });

  it('does not dim a finished trip', async () => {
    renderTrips();
    const past = (await screen.findByText('ליסבון')).closest('button')!;
    expect(past.className).toBe('trip-card');
  });

  // ADR-0240 §7: counted over the finished trips only, so Iceland's and Rome's days are not in
  // it, and Lisbon names no country, so the line says nothing about countries.
  it('sums the finished trips under their heading', async () => {
    const { container } = renderTrips();
    await screen.findByText('ליסבון');
    const life = container.querySelector('.trips-life')!;
    const copy = t.shell.allTrips;
    expect(life.textContent).toBe(`${copy.lifeTrips(1)} · ${copy.lifeDays(8)}`);
    expect(life.previousElementSibling!.textContent).toBe(copy.sectionPast);
  });

  // ADR-0240 §7: on the day Lisbon began, two years on, its cover heads the list with the place
  // it names on the scrim. Noon UTC is the same calendar day in any zone a runner sits in.
  it("puts a finished trip's anniversary above everything, as its cover", async () => {
    setSimulatedNow(Date.parse('2026-03-01T12:00:00.000Z'));
    const { container } = renderTrips();
    const card = await waitFor(() => {
      const found = container.querySelector('.trip-anniv');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(container.querySelector('.trips-body')!.firstElementChild).toBe(card);
    expect(card.querySelector('figcaption strong')!.textContent).toContain(
      `${t.shell.allTrips.anniversary(2)} · `,
    );
    expect(card.querySelector('figcaption strong')!.textContent).toContain('Belém');
    expect(card.querySelector('.trip-anniv-foot b')!.textContent).toBe('ליסבון');
  });

  it('shows no anniversary card on any other day', async () => {
    const { container } = renderTrips();
    await screen.findByText('ליסבון');
    expect(container.querySelector('.trip-anniv')).toBeNull();
  });
});
