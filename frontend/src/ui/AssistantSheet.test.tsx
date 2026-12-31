// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assistantCopy } from '../i18n/he-assistant';
import { wrapNav } from '../test/nav-harness';

const trip = {
  id: 't1',
  name: 'הטיול ליפן',
  destination: 'קיוטו',
  startDate: '2027-04-05',
  endDate: '2027-04-05',
  timezone: 'Asia/Tokyo',
};
vi.mock('../state/trip-state', () => ({
  useTrip: () => ({
    trip,
    maybeItems: [],
    enrichments: {},
    zoneEvidence: {
      events: [],
      bookings: [],
      places: [],
      crossings: [],
      primaryZone: 'Asia/Tokyo',
    },
  }),
}));
const { AssistantSheet } = await import('./AssistantSheet');

const writeText = vi.fn();
beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  writeText.mockReset();
  onClose.mockReset();
});

const copy = assistantCopy.copyTrip;
const onClose = vi.fn();
const openSheet = () => render(wrapNav(<AssistantSheet onClose={onClose} />));

describe('AssistantSheet', () => {
  it('copies exactly the text it shows, then closes', async () => {
    writeText.mockResolvedValue(undefined);
    openSheet();
    const shown = [...screen.getByRole('region', { name: copy.preview }).children]
      .map((line) => line.textContent)
      .join('\n');
    fireEvent.click(screen.getByRole('button', { name: copy.copy }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(writeText).toHaveBeenCalledWith(shown);
    expect(shown).toContain('הטיול ליפן · קיוטו');
  });

  it('stays open and says so when the clipboard refuses', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    openSheet();
    fireEvent.click(screen.getByRole('button', { name: copy.copy }));
    expect((await screen.findByRole('alert')).textContent).toBe(copy.failed);
    expect(onClose).not.toHaveBeenCalled();
  });
});
