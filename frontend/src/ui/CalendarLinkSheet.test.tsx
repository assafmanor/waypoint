// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createCalendarLink = vi.fn();
const rotateCalendarLink = vi.fn();
const isWebKit = vi.fn();
vi.mock('../lib/api', () => ({ createCalendarLink, rotateCalendarLink }));
vi.mock('../lib/install', () => ({ isWebKit }));

const { CalendarLinkSheet } = await import('./CalendarLinkSheet');
const { calendarSubscribeUrl, calendarUrl } = await import('../lib/calendar-link');
const { t } = await import('../i18n/he');
const { wrapNav } = await import('../test/nav-harness');

const copy = t.settings.calendar;
const writeText = vi.fn();
Object.assign(navigator, { clipboard: { writeText } });

beforeEach(() => {
  createCalendarLink.mockResolvedValue({ calendarUrl: '/cal/old.ics' });
  rotateCalendarLink.mockResolvedValue({ calendarUrl: '/cal/new.ics' });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const open = () => render(wrapNav(<CalendarLinkSheet tripId="t1" onClose={vi.fn()} />));

describe('CalendarLinkSheet', () => {
  it('offers one tap where the phone can subscribe, and a computer everywhere else', async () => {
    isWebKit.mockReturnValue(true);
    open();
    await screen.findByText(/old\.ics/);
    expect(screen.getByText(copy.add)).toBeTruthy();
    // An iPhone does not mean Apple's calendar.
    expect(copy.add).toContain('Apple');
    expect(screen.getByText(copy.leadPhone).textContent).toContain('Google');
    cleanup();

    isWebKit.mockReturnValue(false);
    open();
    await screen.findByText(/old\.ics/);
    expect(screen.queryByText(copy.add)).toBeNull();
    expect(screen.getByText(copy.leadComputer)).toBeTruthy();
  });

  it('copies the whole address, scheme included', async () => {
    open();
    fireEvent.click(await screen.findByText(/old\.ics/));
    expect(writeText).toHaveBeenCalledWith(calendarUrl('/cal/old.ics'));
    expect(calendarUrl('/cal/old.ics')).toMatch(/^http/);
    expect(calendarSubscribeUrl('/cal/old.ics')).toMatch(/^webcal:\/\//);
  });

  it('replaces the link only after asking', async () => {
    open();
    fireEvent.click(await screen.findByText(copy.replace));
    expect(rotateCalendarLink).not.toHaveBeenCalled();
    const dialog = screen.getByText(copy.replaceTitle).closest('.confirm')!;
    fireEvent.click(dialog.querySelector('.confirm-confirm')!);
    await screen.findByText(/new\.ics/);
  });

  it('says so when the link cannot be fetched, and tries again', async () => {
    createCalendarLink.mockRejectedValueOnce(new Error('offline'));
    open();
    fireEvent.click(await screen.findByText(t.feedback.retry));
    await waitFor(() => expect(screen.getByText(/old\.ics/)).toBeTruthy());
  });
});
