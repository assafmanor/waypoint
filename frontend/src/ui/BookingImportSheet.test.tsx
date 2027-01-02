// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOOKING_TYPE,
  ERROR_CODE,
  MAX_BOOKING_IMPORT_FILES,
  type BookingImport,
  type CreateBookingInput,
  type Place,
  type ProposedBooking,
} from '@waypoint/shared';

vi.setConfig({ testTimeout: 20_000 });
Element.prototype.scrollIntoView = vi.fn();

const startErrand = vi.fn();
vi.mock('../state/map-scope-state', () => ({ useStartPlaceErrand: () => startErrand }));
vi.mock('../state/mode-state', () => import('../test/mode-from-trip'));

const session = vi.hoisted(() => ({
  ai: {} as { bookingImport?: { leftToday: number; resetsAt: string } },
  refreshMe: vi.fn(async () => {}),
}));
vi.mock('../state/auth-state', () => ({
  useMaybeAuth: () => ({
    me: { user: { id: 'u1' }, ai: session.ai },
    refreshMe: session.refreshMe,
  }),
}));

const importBooking = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', async (original) => ({
  ...(await original<typeof import('../lib/api')>()),
  importBooking,
}));

const outbox = vi.hoisted(() => ({ offline: false, queueDocumentUpload: vi.fn() }));
vi.mock('../lib/outbox', async (original) => ({
  ...(await original<typeof import('../lib/outbox')>()),
  usePendingUploads: () => [],
  useIsOffline: () => outbox.offline,
  queueDocumentUpload: outbox.queueDocumentUpload,
}));

import { ApiError } from '../lib/api';
import { importedFrom, importedInput, importedProblems } from '../lib/booking-import';
import type { BookingSheetDraft } from '../lib/booking-draft';
import { buildHostContextIndex } from '../lib/host-context';
import { TripContext } from '../state/trip-state';
import { wrapNav } from '../test/nav-harness';
import { t } from '../i18n/he';
import { BookingSheet } from './BookingSheet';

const words = t.index.bookingImport;
const stamp = { tripId: 't1', createdAt: '', updatedAt: '', updatedBy: 'u' };
const places: Place[] = [
  { id: 'tlv', name: 'תל אביב', lat: 32, lng: 34.8, timezone: 'Asia/Jerusalem', ...stamp },
  { id: 'nrt', name: 'טוקיו', lat: 35.7, lng: 139.7, timezone: 'Asia/Tokyo', ...stamp },
];
const trip = {
  id: 't1', name: 'יפן', timezone: 'Asia/Tokyo', startDate: '2027-03-12', endDate: '2027-03-24',
}; // prettier-ignore

const verbs = {
  createBooking: vi.fn(async (input: CreateBookingInput, _opts?: { silent?: boolean }) => ({
    ...input,
    id: `b-${input.title}`,
  })),
  resolvePlace: vi.fn(async ({ googlePlaceId }: { googlePlaceId: string }) => ({
    id: `saved-${googlePlaceId}`,
  })),
};
const attachDocument = vi.fn(async (_link: { documentId: string; bookingId: string }) => undefined);

const value = {
  trip, places, events: [], bookings: [], notes: [], tasks: [], users: [], maybeItems: [],
  documents: [], documentAttachments: [], zoneCrossings: [], noteHosts: new Map(),
  hostContexts: buildHostContextIndex([], []), indexVerbs: verbs,
  attachmentVerbs: { attachDocument, detachDocument: vi.fn() },
  noteVerbs: {}, taskVerbs: {},
}; // prettier-ignore

const show = (draft?: BookingSheetDraft) => {
  const onClose = vi.fn();
  render(
    wrapNav(
      <TripContext.Provider value={value as never}>
        <BookingSheet draft={draft} onClose={onClose} />
      </TripContext.Provider>,
    ),
  );
  return onClose;
};

const FLIGHT: ProposedBooking = {
  documents: [0],
  type: BOOKING_TYPE.FLIGHT, provider: 'דקל תעופה', flightNumber: 'DK817', confirmationCode: 'K7PQ2M',
  from: { name: 'תל אביב', placeId: 'tlv' }, to: { name: 'טוקיו', placeId: 'nrt' },
  startDate: '2027-03-12', startTime: '23:40', endDate: '2027-03-13', endTime: '18:25',
}; // prettier-ignore
const HOTEL: ProposedBooking = {
  documents: [0],
  type: BOOKING_TYPE.HOTEL, title: 'Hotel Kaede', confirmationCode: 'HK-1',
  place: { name: 'Hotel Kaede', found: { googlePlaceId: 'g1', primaryText: 'Hotel Kaede', secondaryText: 'Shinjuku', lat: 35, lng: 139, timezone: 'Asia/Tokyo' } },
  startDate: '2027-03-13', startTime: '15:00', endDate: '2027-03-18', endTime: '11:00',
}; // prettier-ignore
const DINNER: ProposedBooking = {
  documents: [0],
  type: BOOKING_TYPE.RESTAURANT, title: 'Sushi Ume', startDate: '2027-03-14', startTime: '19:30',
  place: { name: 'Sushi Ume' },
}; // prettier-ignore
const CAR: ProposedBooking = {
  documents: [0],
  type: BOOKING_TYPE.CAR, provider: 'Sakura Cars', from: { name: 'טוקיו', placeId: 'nrt' },
  startDate: '2027-03-15', startTime: '09:00', endDate: '2027-03-17', endTime: '18:00',
}; // prettier-ignore

const found = (...bookings: ProposedBooking[]): BookingImport => ({
  kind: 'booking',
  documents: [{ kind: 'booking' }],
  bookings,
});

const pdf = () => new File(['%PDF-'], 'ticket.pdf', { type: 'application/pdf' });
const give = async (...files: File[]) => {
  fireEvent.click(screen.getByText(words.title));
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: files.length ? files : [pdf()] } });
  });
};
const addButton = (n: number) => screen.getByRole('button', { name: words.add(n) });

beforeEach(() => {
  session.ai = { bookingImport: { leftToday: 5, resetsAt: '2099-01-01T00:00:00.000Z' } };
  outbox.offline = false;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the way in', () => {
  it('is not there when the import is off', () => {
    session.ai = {};
    show();
    expect(screen.queryByText(words.title)).toBeNull();
  });

  it('is off, and says why, with no network or nothing left today', () => {
    outbox.offline = true;
    show();
    expect(screen.getByText(words.doorOffline).closest('button')!.disabled).toBe(true);
    cleanup();
    outbox.offline = false;
    session.ai.bookingImport!.leftToday = 0;
    show();
    expect(screen.getByText(words.doorLimit).closest('button')!.disabled).toBe(true);
  });

  it('names who reads the confirmation before one is chosen', () => {
    show();
    fireEvent.click(screen.getByText(words.title));
    expect(screen.getByText(/Google.*55/)).toBeTruthy();
    expect(importBooking).not.toHaveBeenCalled();
  });

  it('shows pasted text before it is sent', async () => {
    importBooking.mockResolvedValue(found(DINNER));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { readText: async () => 'Sushi Ume' } });
    show();
    fireEvent.click(screen.getByText(words.title));
    await act(async () => fireEvent.click(screen.getByText(words.paste)));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Sushi Ume');
    expect(importBooking).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByText(words.pasteRead)));
    expect(importBooking).toHaveBeenCalledWith('t1', 'Sushi Ume', expect.anything());
    expect(screen.queryByText(words.attach)).toBeNull();
    vi.unstubAllGlobals();
  });

  it('shows a copied picture before it is sent, even when its address was copied too', async () => {
    importBooking.mockResolvedValue(found(DINNER));
    const copied: Record<string, Blob> = {
      'text/plain': new Blob(['https://example.com/a.png']),
      'image/png': new Blob(['png'], { type: 'image/png' }),
    };
    const item = { types: Object.keys(copied), getType: async (type: string) => copied[type] };
    vi.stubGlobal('navigator', { ...navigator, clipboard: { read: async () => [item] } });
    show();
    fireEvent.click(screen.getByText(words.title));
    await act(async () => fireEvent.click(screen.getByText(words.paste)));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText(`${words.copiedImage}.png`)).toBeTruthy();
    expect(importBooking).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByText(words.pasteRead)));
    expect(importBooking.mock.calls[0][1]).toMatchObject([{ type: 'image/png' }]);
    expect(screen.getByText(words.attach)).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('leaves a box to paste into when the clipboard is refused, and takes a picture there', async () => {
    const read = async () => Promise.reject(new Error('NotAllowedError'));
    vi.stubGlobal('navigator', { ...navigator, clipboard: { read } });
    show();
    fireEvent.click(screen.getByText(words.title));
    await act(async () => fireEvent.click(screen.getByText(words.paste)));
    expect(screen.getByText(words.pasteHint)).toBeTruthy();
    const picture = new File(['png'], 'image.png', { type: 'image/png' });
    await act(async () =>
      fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [picture] } }),
    );
    expect(screen.getByText('image.png')).toBeTruthy();
    expect(importBooking).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe('several files at once', () => {
  const named = (name: string) => new File(['%PDF-'], `${name}.pdf`, { type: 'application/pdf' });
  const tickets = [named('dana'), named('noam'), named('receipt')];
  const proposal: BookingImport = {
    kind: 'booking',
    documents: [
      { kind: 'booking', traveller: 'דנה לוי' },
      { kind: 'booking' },
      { kind: 'not-a-booking' },
    ],
    bookings: [
      { ...FLIGHT, documents: [0, 1] },
      { ...HOTEL, documents: [0] },
    ],
  };
  const links = () => attachDocument.mock.calls.map(([{ bookingId }]) => bookingId);

  it('saves each file once, on the bookings it was read from, and leaves out the rest', async () => {
    importBooking.mockResolvedValue(proposal);
    const onClose = show();
    await give(...tickets);
    expect(importBooking.mock.calls[0][1]).toEqual(tickets);
    expect(screen.getByText(words.linkedAll)).toBeTruthy();
    expect(screen.getByText(words.linkedNone)).toBeTruthy();
    expect(screen.getByText(words.fileNothing)).toBeTruthy();

    await act(async () => fireEvent.click(addButton(2)));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const titles = outbox.queueDocumentUpload.mock.calls.map(([, { title }]) => title as string);
    expect(titles).toHaveLength(2);
    expect(titles[0]).toMatch(/^דנה לוי · /);
    expect(titles[1]).toMatch(/^אישור הזמנה 2 · /);
    const [flight, hotel] = verbs.createBooking.mock.calls.map(([b]) => `b-${b.title}`);
    expect(links()).toEqual([flight, hotel, flight]);
  });

  it('links a file to another booking by hand', async () => {
    importBooking.mockResolvedValue(proposal);
    show();
    await give(...tickets);
    fireEvent.click(screen.getByRole('button', { name: 'receipt.pdf' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Hotel Kaede' }));
    fireEvent.click(screen.getByText(words.linkDone));
    expect(screen.getByText(words.linkedTo('Hotel Kaede'))).toBeTruthy();
    await act(async () => fireEvent.click(addButton(2)));
    await waitFor(() => expect(outbox.queueDocumentUpload).toHaveBeenCalledTimes(3));
  });

  it('adds the files to bookings that are all in the trip already', async () => {
    importBooking.mockResolvedValue({
      ...proposal,
      bookings: [{ ...FLIGHT, documents: [0, 1], existingBookingId: 'b0' }],
    });
    const onClose = show();
    await give(...tickets);
    await act(async () => fireEvent.click(screen.getByText(words.attachOnly(2))));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(verbs.createBooking).not.toHaveBeenCalled();
    expect(links()).toEqual(['b0', 'b0']);
  });

  it('keeps the files of what was added when another booking fails, and uploads none twice', async () => {
    importBooking.mockResolvedValue(proposal);
    verbs.createBooking.mockImplementationOnce(async (input) => ({ ...input, id: 'b-first' }));
    verbs.createBooking.mockImplementationOnce(async () => Promise.reject(new Error('no')));
    const onClose = show();
    await give(...tickets);
    await act(async () => fireEvent.click(addButton(2)));
    expect(links()).toEqual(['b-first', 'b-first']);
    await act(async () => fireEvent.click(addButton(1)));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(links()).toEqual(['b-first', 'b-first', 'b-Hotel Kaede']);
    expect(outbox.queueDocumentUpload).toHaveBeenCalledTimes(2);
  });

  it('refuses more files than it can read', async () => {
    show();
    await give(...Array.from({ length: MAX_BOOKING_IMPORT_FILES + 1 }, (_, i) => named(`${i}`)));
    expect(screen.getByText(words.tooMany(MAX_BOOKING_IMPORT_FILES))).toBeTruthy();
    expect(importBooking).not.toHaveBeenCalled();
  });
});

describe('adding what was found', () => {
  it('saves nothing until it is asked to, then each booking with the confirmation on it', async () => {
    importBooking.mockResolvedValue(found(FLIGHT, HOTEL));
    const onClose = show();
    await give();
    expect(screen.getByText(words.found(2))).toBeTruthy();
    expect(verbs.createBooking).not.toHaveBeenCalled();
    expect(verbs.resolvePlace).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(addButton(2)));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(verbs.createBooking.mock.calls.map(([b]) => b.type)).toEqual(['flight', 'hotel']);
    expect(verbs.createBooking.mock.calls[1][0].placeId).toBe('saved-g1');
    expect(outbox.queueDocumentUpload).toHaveBeenCalledTimes(1);
    expect(attachDocument).toHaveBeenCalledTimes(2);
  });

  it('leaves the file out when asked, and a dropped booking too', async () => {
    importBooking.mockResolvedValue(found(FLIGHT, DINNER));
    show();
    await give();
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: words.drop('Sushi Ume') }));
    await act(async () => fireEvent.click(addButton(1)));
    expect(verbs.createBooking).toHaveBeenCalledTimes(1);
    expect(outbox.queueDocumentUpload).not.toHaveBeenCalled();
  });

  it('does not add a booking the trip already has', async () => {
    importBooking.mockResolvedValue(found({ ...FLIGHT, existingBookingId: 'b0' }, DINNER));
    show();
    await give();
    expect(screen.getByText(words.alreadyIn)).toBeTruthy();
    await act(async () => fireEvent.click(addButton(1)));
    expect(verbs.createBooking.mock.calls.map(([b]) => b.type)).toEqual(['restaurant']);
  });

  it('keeps only what is left after a failure, and uploads the file once', async () => {
    importBooking.mockResolvedValue(found(FLIGHT, DINNER));
    const onClose = show();
    await give();
    verbs.createBooking
      .mockImplementationOnce(async (input) => ({ ...input, id: 'b1' }))
      .mockRejectedValueOnce(new Error('no'));
    await act(async () => fireEvent.click(addButton(2)));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(addButton(1)));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(verbs.createBooking).toHaveBeenCalledTimes(3);
    expect(outbox.queueDocumentUpload).toHaveBeenCalledTimes(1);
  });
});

describe('correcting one', () => {
  it('holds back a stay whose hour is missing until the form fills it', async () => {
    importBooking.mockResolvedValue(found({ ...HOTEL, startTime: undefined }));
    show();
    await give();
    expect(screen.getByText(new RegExp(words.noTime('צ׳ק-אין')))).toBeTruthy();
    expect((addButton(1) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Hotel Kaede' }));
    // Opened on the schedule, which is what is wrong with it.
    expect(document.querySelector('.wf-leg')).not.toBeNull();
    expect(verbs.resolvePlace).not.toHaveBeenCalled();
    const token = document.querySelector<HTMLElement>('.wf-leg button.vt-time')!;
    fireEvent.click(token);
    fireEvent.change(document.querySelector('.tp-time-input')!, { target: { value: '15:00' } });
    fireEvent.click(screen.getByText(t.common.save));
    expect((addButton(1) as HTMLButtonElement).disabled).toBe(false);
    expect(verbs.createBooking).not.toHaveBeenCalled();
  });

  it('comes back from the map to the same list, with the place in the form', async () => {
    importBooking.mockResolvedValue(found(DINNER, FLIGHT));
    show();
    await give();
    fireEvent.click(screen.getByRole('button', { name: 'Sushi Ume' }));
    fireEvent.click(screen.getByRole('button', { name: t.placePicker.open }));
    const { draft } = startErrand.mock.calls[0][0] as { draft: BookingSheetDraft };
    expect(draft.imported?.items).toHaveLength(2);
    cleanup();

    show({ ...draft, placeId: 'nrt' });
    fireEvent.click(screen.getByText(t.common.save));
    expect(screen.getByText(words.found(2))).toBeTruthy();
    await act(async () => fireEvent.click(addButton(2)));
    expect(verbs.createBooking.mock.calls[0][0]).toMatchObject({
      title: 'Sushi Ume',
      placeId: 'nrt',
    });
  });
});

describe('nothing to add', () => {
  const api = (status: number, code: string) => new ApiError(status, code);
  it.each([
    [
      'another kind of document',
      { kind: 'not-a-booking', documents: [], bookings: [] },
      words.noneTitle,
    ],
    ['a cancellation', { kind: 'cancellation', documents: [], bookings: [] }, words.cancelledTitle],
    ['the service is down', api(503, ERROR_CODE.AI_UNAVAILABLE), words.failedTitle],
    ['it could not be read', api(422, ERROR_CODE.AI_UNREADABLE), words.noneTitle],
    ['the day is used up', api(429, ERROR_CODE.AI_DAILY_LIMIT), words.limitTitle],
  ])('%s', async (_, answer, title) => {
    if (answer instanceof Error) importBooking.mockRejectedValue(answer);
    else importBooking.mockResolvedValue(answer);
    show();
    await give();
    expect(screen.getByText(title)).toBeTruthy();
    fireEvent.click(screen.getByText(words.manual));
    expect(screen.getByText(t.index.form.stepType)).toBeTruthy();
    expect(verbs.createBooking).not.toHaveBeenCalled();
  });
});

describe('the same booking as the form would save', () => {
  const plain = ({ event, ...input }: CreateBookingInput) =>
    JSON.parse(JSON.stringify({ ...input, event: event && { ...event, id: undefined } }));

  it.each([
    ['flight', FLIGHT],
    ['flight with one date, landing the next day', { ...FLIGHT, endDate: undefined }],
    ['flight with no landing time', { ...FLIGHT, endDate: undefined, endTime: undefined }],
    ['hotel', { ...HOTEL, place: { name: 'Hotel Kaede', placeId: 'nrt' } }],
    ['restaurant', DINNER],
    ['car', CAR],
  ])('%s', async (_, proposed) => {
    const state = importedFrom(found(proposed), [], trip);
    const [item] = state.items;
    expect(importedProblems(item, places, trip).blocking).toBe('');
    show(item.draft);
    for (let step = 0; step < 4 && !screen.queryByText(t.common.save); step++) {
      fireEvent.click(screen.getByText(t.common.steps.next));
    }
    await act(async () => fireEvent.click(screen.getByText(t.common.save)));
    const byForm = verbs.createBooking.mock.calls[0][0];
    expect(plain(importedInput(item, places, trip, (id) => id))).toEqual(plain(byForm));
  });
});
