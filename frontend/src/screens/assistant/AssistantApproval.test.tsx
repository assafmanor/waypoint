// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalViewSchema, type ApprovalItem, type ApprovalView } from '@waypoint/shared';

let offline = false;
const fetchApproval = vi.fn();
const answerApproval = vi.fn();
const logout = vi.fn().mockResolvedValue(undefined);
const login = vi.fn();
const setTripId = vi.fn();
const GONE = new Error('gone');
const REFUSED = new Error('500');

vi.mock('../../state/auth-state', () => ({
  useAuth: () => ({ me: { user: { email: 'noam@example.com' } }, login, logout }),
}));
vi.mock('../../state/active-trip-id', () => ({ useActiveTripId: () => ({ setTripId }) }));
vi.mock('../../lib/outbox', async (original) => ({
  ...(await original<typeof import('../../lib/outbox')>()),
  useIsOffline: () => offline,
}));
vi.mock('../../lib/approval-api', () => ({
  fetchApproval,
  answerApproval,
  isApprovalGoneError: (err: unknown) => err === GONE,
  isApprovalRefusedError: (err: unknown) => err === REFUSED,
}));

const { default: AssistantApproval } = await import('./AssistantApproval');
const { assistantCopy } = await import('../../i18n/he-assistant');
const { signInReturnPath } = await import('../../lib/intent');
const { withoutBidiControls } = await import('../../lib/bidi');
const { setSimulatedNow } = await import('../../lib/useClock');
const { wrapNav } = await import('../../test/nav-harness');
const copy = assistantCopy.approval;

const HOTEL = {
  entityType: 'booking',
  entityId: 'b1',
  action: 'update',
  title: 'מלון סאקורה, קיוטו',
  bookingType: 'hotel',
  hard: true,
  startZone: 'Asia/Tokyo',
  endZone: 'Asia/Tokyo',
  fields: [
    {
      field: 'startsAt',
      format: 'instant',
      before: '2027-04-06T06:00:00.000Z',
      after: '2027-04-06T09:00:00.000Z',
    },
  ],
} as unknown as ApprovalItem;

const PLAN = {
  entityType: 'event',
  entityId: 'e1',
  action: 'update',
  title: 'ארוחת ערב',
  startZone: 'Asia/Tokyo',
  endZone: 'Asia/Tokyo',
  fields: [
    { field: 'status', before: null, after: 'skipped' },
    { field: 'category', before: 'other', after: 'food' },
  ],
} as unknown as ApprovalItem;

const view = (over: Partial<ApprovalView> = {}): ApprovalView =>
  approvalViewSchema.parse({
    id: 'a1',
    assistantName: 'Claude',
    tripId: 't1',
    tripName: 'יפן 2027',
    status: 'pending',
    requestedAt: '2026-12-31T11:15:00.000Z',
    expiresAt: '2027-01-01T11:15:00.000Z',
    answeredAt: null,
    items: [HOTEL],
    ...over,
  });

function Where() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
const page = () =>
  wrapNav(
    <Routes>
      <Route path="/assistant/approve/:approvalId" element={<AssistantApproval />} />
      <Route path="*" element={<Where />} />
    </Routes>,
    { path: '/assistant/approve/a1' },
  );
const text = () => withoutBidiControls(document.body.textContent ?? '');
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  offline = false;
  setSimulatedNow(Date.parse('2026-12-31T12:00:00.000Z'));
  fetchApproval.mockResolvedValue(view());
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  setSimulatedNow(null);
});

describe('a waiting change', () => {
  it('shows the old and the new time in the place’s own zone, and the booking word for it', async () => {
    render(page());
    await screen.findByText(HOTEL.title);
    expect(fetchApproval).toHaveBeenCalledWith('a1');
    expect(screen.getByText('15:00')).toBeTruthy();
    expect(screen.getByText('18:00')).toBeTruthy();
    expect(text()).toContain('צ׳ק-אין · יום ג׳, 6 באפר׳');
    expect(text()).toContain('ביקשתם דרך Claude היום ב-');
    expect(text()).toContain('יפן 2027');
  });

  it('says what a large edit does to a flexible plan in words', async () => {
    fetchApproval.mockResolvedValue(view({ items: [PLAN, { ...PLAN, entityId: 'e2' }] }));
    render(page());
    await screen.findByText(copy.ask.many(2));
    expect(screen.getAllByText('דילגנו')).toHaveLength(2);
    expect(screen.getAllByText('אוכל')).toHaveLength(2);
    expect(text()).not.toContain('skipped');
  });

  it('approves only on a press, and shows the answer the server gives', async () => {
    answerApproval.mockResolvedValue(
      view({ status: 'approved', answeredAt: '2026-12-31T12:00:00.000Z' }),
    );
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.yes.update }));
    await screen.findByText(copy.approved.now);
    expect(answerApproval.mock.calls).toEqual([['a1', 'approve']]);
    expect(screen.queryByRole('button', { name: copy.yes.update })).toBeNull();

    fireEvent.click(button(copy.toBooking));
    expect(setTripId).toHaveBeenCalledWith('t1');
    expect(screen.getByText('/?tab=index&booking=b1')).toBeTruthy();
  });

  it('declines', async () => {
    answerApproval.mockResolvedValue(view({ status: 'declined' }));
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.no.update }));
    await screen.findByText(copy.declined);
    expect(answerApproval.mock.calls).toEqual([['a1', 'decline']]);
  });

  it('never says a change went through when the booking moved first', async () => {
    answerApproval.mockResolvedValue(view({ status: 'stale' }));
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.yes.update }));
    await screen.findByText(copy.stale);
    expect(screen.queryByText(copy.approved.now)).toBeNull();
  });

  it('keeps the question and says the outcome is unknown when no answer comes back', async () => {
    answerApproval.mockRejectedValue(new TypeError('network'));
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.yes.update }));
    expect((await screen.findByRole('alert')).textContent).toBe(copy.failed);
    expect(button(copy.yes.update).disabled).toBe(false);
  });

  it('says nothing changed when the server could not save it, and allows another try', async () => {
    answerApproval.mockRejectedValue(REFUSED);
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.yes.update }));
    expect((await screen.findByRole('alert')).textContent).toBe(copy.notSaved.retry);
    expect(button(copy.yes.update).disabled).toBe(false);
  });

  it('shows what really happened when only the answer was lost', async () => {
    answerApproval.mockRejectedValue(new TypeError('network'));
    render(page());
    const yes = await screen.findByRole('button', { name: copy.yes.update });
    fetchApproval.mockResolvedValue(view({ status: 'approved' }));
    fireEvent.click(yes);
    await screen.findByText(copy.approved.now);
  });

  it('names what was not saved, apart from what was', async () => {
    answerApproval.mockResolvedValue(
      view({
        status: 'not_saved',
        items: [
          { ...PLAN, title: 'נשמר', saved: true },
          { ...PLAN, entityId: 'e2', title: 'נפל', saved: false },
        ],
      }),
    );
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: copy.yes.update }));
    await screen.findByText(copy.notSaved.some);
    expect(screen.queryByText(copy.approved.now)).toBeNull();
    expect(text()).toContain(copy.notSaved.someBody(1, 2));
    const all = text();
    expect(all.indexOf(copy.notSaved.list)).toBeLessThan(all.indexOf('נפל'));
    expect(all.indexOf('נפל')).toBeLessThan(all.lastIndexOf(copy.notSaved.savedList));
  });

  it('waits while it is being saved, then shows the outcome', async () => {
    fetchApproval.mockResolvedValueOnce(view({ status: 'saving' }));
    fetchApproval.mockResolvedValue(view({ status: 'approved' }));
    render(page());
    await screen.findByText(copy.approved.before, {}, { timeout: 4000 });
  });

  it('shows a field it has no word for instead of hiding it', async () => {
    const fields = [{ field: 'seatMap', format: 'text' as const, before: null, after: '14C' }];
    fetchApproval.mockResolvedValue(view({ items: [{ ...HOTEL, fields }] }));
    render(page());
    await screen.findByText('14C');
    expect(text()).toContain(copy.otherField);
  });

  it('asks about a new booking and a deletion in their own words', async () => {
    fetchApproval.mockResolvedValue(view({ items: [{ ...HOTEL, action: 'create' }] }));
    render(page());
    await screen.findByText(copy.ask.create);
    expect(button(copy.yes.create)).toBeTruthy();
    expect(screen.queryByText('15:00')).toBeNull();
    cleanup();
    fetchApproval.mockResolvedValue(view({ items: [{ ...HOTEL, action: 'delete' }] }));
    render(page());
    await screen.findByText(copy.ask.delete);
    expect(button(copy.yes.delete)).toBeTruthy();
    expect(screen.queryByText('18:00')).toBeNull();
  });

  it('reads the request again when the app comes back into view', async () => {
    render(page());
    await screen.findByText(HOTEL.title);
    fetchApproval.mockResolvedValue(view({ status: 'approved' }));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await screen.findByText(copy.approved.before);
  });
});

describe('a request that cannot be approved', () => {
  it.each([
    ['expired', copy.expired],
    ['approved', copy.approved.before],
    ['declined', copy.declined],
    ['stale', copy.stale],
    ['cancelled', copy.cancelled],
  ] as const)('%s offers no approval', async (status, title) => {
    fetchApproval.mockResolvedValue(view({ status }));
    render(page());
    await screen.findByText(title);
    expect(screen.queryByRole('button', { name: copy.yes.update })).toBeNull();
  });

  it('shows what the booking says now, beside what was asked', async () => {
    const [field] = HOTEL.fields;
    const items = [
      {
        ...HOTEL,
        fields: [{ ...field, now: '2027-04-06T07:30:00.000Z' }],
        changedSince: { by: 'נועם', at: '2026-12-31T11:40:00.000Z', deleted: false },
      },
    ];
    fetchApproval.mockResolvedValue(view({ status: 'stale', items }));
    render(page());
    await screen.findByText('16:30');
    expect(screen.getByText('15:00')).toBeTruthy();
    expect(screen.getByText('18:00')).toBeTruthy();
    expect(text()).toContain('נועם');
  });

  it('leaves out what was asked for when an outdated request was to delete', async () => {
    const changedSince = { by: 'נועם', at: '2026-12-31T11:40:00.000Z', deleted: false };
    const fields = [{ ...HOTEL.fields[0], after: null, now: '2027-04-06T07:30:00.000Z' }];
    const items = [{ ...HOTEL, action: 'delete' as const, fields, changedSince }];
    fetchApproval.mockResolvedValue(view({ status: 'stale', items }));
    render(page());
    await screen.findByText('16:30');
    expect(text()).not.toContain(copy.staleAfter);
  });

  it('tells the wrong person nothing about the trip or whose request it is', async () => {
    fetchApproval.mockRejectedValue(GONE);
    render(page());
    await screen.findByText(copy.gone);
    expect(text()).toContain('noam@example.com');
    expect(text()).not.toContain('יפן');
    fireEvent.click(button(copy.switchAccount));
    await waitFor(() => expect(login).toHaveBeenCalledWith({ chooseAccount: true }));
    expect(logout).toHaveBeenCalled();
    expect(signInReturnPath()).toBe('/assistant/approve/a1');
  });
});

describe('without a network', () => {
  it('waits, and loads once the network is back', async () => {
    offline = true;
    const { rerender } = render(page());
    expect(screen.getByText(copy.offline)).toBeTruthy();
    expect(fetchApproval).not.toHaveBeenCalled();
    offline = false;
    rerender(page());
    await screen.findByText(HOTEL.title);
  });

  it('keeps a loaded question on screen but cannot answer it', async () => {
    const { rerender } = render(page());
    await screen.findByText(HOTEL.title);
    offline = true;
    rerender(page());
    expect(button(copy.yes.update).disabled).toBe(true);
    expect(button(copy.no.update).disabled).toBe(true);
    expect(text()).toContain(copy.offlineAsk);
  });

  it('offers another try when loading fails', async () => {
    fetchApproval.mockRejectedValueOnce(new Error('500'));
    render(page());
    await screen.findByText(copy.loadFailed);
    fetchApproval.mockResolvedValue(view());
    fireEvent.click(screen.getByRole('button', { name: /נס/ }));
    await waitFor(() => expect(screen.getByText(HOTEL.title)).toBeTruthy());
  });
});
