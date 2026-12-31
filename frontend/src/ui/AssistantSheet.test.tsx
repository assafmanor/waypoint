// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantAccess } from '@waypoint/shared';
import { assistantCopy } from '../i18n/he-assistant';
import { wrapNav } from '../test/nav-harness';

const trip: Record<string, unknown> = {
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
let assistantAccess: AssistantAccess | undefined;
const navigate = vi.fn();
vi.mock('../state/auth-state', () => ({ useAuth: () => ({ me: { assistantAccess } }) }));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => navigate,
}));
const fetchAssistantConnections = vi.fn();
vi.mock('../lib/assistant-api', () => ({ fetchAssistantConnections }));
const { AssistantSheet } = await import('./AssistantSheet');

const writeText = vi.fn();
beforeEach(() => {
  fetchAssistantConnections.mockResolvedValue([]);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  writeText.mockReset();
  onClose.mockReset();
  navigate.mockReset();
  assistantAccess = undefined;
  delete trip.assistantsAllowed;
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

  it('offers connecting only where it is switched on, and back returns to the trip', async () => {
    openSheet();
    expect(screen.queryByText(assistantCopy.connectTrip.action)).toBeNull();
    cleanup();
    assistantAccess = 'read';
    openSheet();
    expect(screen.getByText(assistantCopy.connectTrip.hintRead)).toBeTruthy();
    fireEvent.click(screen.getByText(assistantCopy.connectTrip.action));
    expect(navigate).toHaveBeenCalledWith('/settings/assistants/connect?from=trip');
    await act(async () => {});
    expect(screen.queryByText(assistantCopy.connectTrip.manage)).toBeNull();
    cleanup();
    fetchAssistantConnections.mockResolvedValue([{ id: 'c1' }]);
    openSheet();
    fireEvent.click(await screen.findByText(assistantCopy.connectTrip.manage));
    expect(navigate).toHaveBeenLastCalledWith('/settings/assistants?from=trip');
  });

  it('says so, with no button, when the admin turned assistants off here', () => {
    assistantAccess = 'read';
    trip.assistantsAllowed = false;
    openSheet();
    expect(screen.getByText(assistantCopy.connectTrip.blocked)).toBeTruthy();
    expect(screen.queryByText(assistantCopy.connectTrip.action)).toBeNull();
  });
});
