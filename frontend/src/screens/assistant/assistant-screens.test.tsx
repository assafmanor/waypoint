// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantAccess, AssistantConnection } from '@waypoint/shared';

let access: AssistantAccess | undefined;
let offline = false;
let trip: { assistantsAllowed?: boolean; assistantSecretsAllowed?: boolean };
const updateTrip = vi.fn();
const fetchAssistantConnections = vi.fn();
const disconnectAssistant = vi.fn();
const fetchPermissionRequest = vi.fn();
const grantAssistant = vi.fn();
const declineAssistant = vi.fn();
const leaveApp = vi.fn();
const writeText = vi.fn();
const GONE = new Error('gone');

vi.mock('../../state/auth-state', () => ({
  useAuth: () => ({ me: { user: { email: 'dana@example.com' }, assistantAccess: access } }),
}));
vi.mock('../../state/trip-state', () => ({
  useTrip: () => ({ trip, settings: { updateTrip } }),
}));
vi.mock('../../lib/outbox', () => ({ useIsOffline: () => offline }));
vi.mock('../../lib/leave-app', () => ({ leaveApp }));
const TRIPS = [
  { id: 't1', name: 'יפן' },
  { id: 't2', name: 'איסלנד' },
  { id: 't3', name: 'רומא', assistantsAllowed: false },
];
let tripList: typeof TRIPS = TRIPS;
vi.mock('../../lib/useTripList', () => ({
  useTripList: () => tripList,
}));
vi.mock('../../lib/assistant-api', () => ({
  fetchAssistantConnections,
  disconnectAssistant,
  fetchPermissionRequest,
  grantAssistant,
  declineAssistant,
  isRequestGoneError: (err: unknown) => err === GONE,
}));

const { default: ConnectAssistant } = await import('./ConnectAssistant');
const { default: AssistantPermission } = await import('./AssistantPermission');
const { default: ConnectedAssistants } = await import('./ConnectedAssistants');
const { AssistantSettings } = await import('./AssistantSettings');
const { TripAssistantSettings } = await import('./TripAssistantSettings');
const { assistantCopy: copy } = await import('../../i18n/he-assistant');
const { AssistantWayIn } = await import('../../ui/AssistantWayIn');
const { returnAddress } = await import('../../lib/assistant-access');
const { wrapNav } = await import('../../test/nav-harness');

const CLAUDE: AssistantConnection = {
  id: 'c1',
  name: 'Claude',
  domain: 'claude.ai',
  permissions: ['read', 'plans'],
  allTrips: false,
  tripIds: ['t1'],
  secretsAllowed: true,
  createdAt: '2026-12-31T10:00:00.000Z',
  lastUsedAt: null,
  waiting: 0,
};
const RETURN = `${window.location.origin}/oauth/resume/r1`;

Element.prototype.scrollIntoView = vi.fn();

beforeEach(() => {
  access = 'bookings';
  offline = false;
  tripList = TRIPS;
  trip = {};
  updateTrip.mockResolvedValue(undefined);
  fetchAssistantConnections.mockResolvedValue([]);
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('connecting an assistant', () => {
  it('copies the whole address, and shows no sentences before anything is connected', async () => {
    render(wrapNav(<ConnectAssistant />));
    fireEvent.click(screen.getByText(copy.connect.copy));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/mcp`));
    expect(screen.queryByText(copy.examples.sentences[0])).toBeNull();
  });

  it('points at the chosen assistant’s own page, and says nothing it cannot link to', () => {
    render(wrapNav(<ConnectAssistant />));
    fireEvent.click(screen.getByRole('radio', { name: 'ChatGPT' }));
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://chatgpt.com/plugins');
    expect(screen.getByText(copy.connect.limit.chatgpt)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: copy.connect.other }));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('goes back to the steps to add another, until that one is connected', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    render(wrapNav(<ConnectAssistant />));
    fireEvent.click(await screen.findByText(copy.examples.another));
    expect(screen.getByText(copy.connect.which)).toBeTruthy();
    fetchAssistantConnections.mockResolvedValue([CLAUDE, { ...CLAUDE, id: 'c2' }]);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByText(copy.examples.sentences[0])).toBeTruthy();
  });

  it('offers sentences once the person comes back from connecting', async () => {
    render(wrapNav(<ConnectAssistant />));
    await waitFor(() => expect(fetchAssistantConnections).toHaveBeenCalledTimes(1));
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    document.dispatchEvent(new Event('visibilitychange'));
    fireEvent.click(await screen.findByText(copy.examples.sentences[0]));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(copy.examples.sentences[0]));
  });

  it('starts someone with no trips on opening one', async () => {
    tripList = [];
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    render(wrapNav(<ConnectAssistant />));
    expect(await screen.findByText(copy.examples.firstTrip)).toBeTruthy();
    expect(screen.queryByText(copy.examples.sentences[0])).toBeNull();
  });

  it('says it is not ready, with no address, while access is off', () => {
    access = undefined;
    render(wrapNav(<ConnectAssistant />));
    expect(screen.getByText(copy.comingSoon.title)).toBeTruthy();
    expect(screen.queryByText(copy.connect.copy)).toBeNull();
    expect(fetchAssistantConnections).not.toHaveBeenCalled();
  });
});

describe('the line on the main screen', () => {
  const line = async (hasTrips: boolean) => {
    const { container } = render(wrapNav(<AssistantWayIn hasTrips={hasTrips} offline={false} />));
    await act(async () => {});
    return container.textContent;
  };

  it('promises only what this deployment allows', async () => {
    access = 'off';
    expect(await line(true)).toBe('');
    access = 'read';
    expect(await line(false)).toBe('');
    expect(await line(true)).toBe(copy.wayIn.ask);
    access = 'plans';
    expect(await line(false)).toBe(copy.wayIn.newcomer);
    expect(await line(true)).toBe(copy.wayIn.plan);
  });

  it('goes once an assistant is connected', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    expect(await line(true)).toBe('');
  });
});

describe('the connected list', () => {
  it('names the assistant beside its domain, what it may do and where', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    render(wrapNav(<ConnectedAssistants />));
    expect(await screen.findByText('Claude')).toBeTruthy();
    expect(screen.getByText('claude.ai')).toBeTruthy();
    expect(screen.getByText('קריאה, עריכה ופתיחת טיולים · רק יפן')).toBeTruthy();
    expect(screen.getByText(copy.connected.secrets)).toBeTruthy();
  });

  it('is counted on my account, and the number waits until it is known', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    render(wrapNav(<AssistantSettings />));
    expect(screen.queryByText(copy.connected.count(0))).toBeNull();
    expect(await screen.findByText(copy.connected.count(1))).toBeTruthy();
  });

  it('asks before disconnecting, then reads the list again', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    disconnectAssistant.mockResolvedValue(undefined);
    render(wrapNav(<ConnectedAssistants />));
    fireEvent.click(await screen.findByLabelText(copy.connected.disconnectLabel('Claude')));
    expect(disconnectAssistant).not.toHaveBeenCalled();
    fetchAssistantConnections.mockResolvedValue([]);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: copy.connected.disconnect }),
    );
    await waitFor(() => expect(disconnectAssistant).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(screen.queryByText('Claude')).toBeNull());
  });

  it.each([
    [1, copy.connected.confirmWaiting(1)],
    [3, copy.connected.confirmWaiting(3)],
    [0, null],
  ])('before disconnecting, says what happens to %i waiting requests', async (waiting, line) => {
    fetchAssistantConnections.mockResolvedValue([{ ...CLAUDE, waiting }]);
    render(wrapNav(<ConnectedAssistants />));
    fireEvent.click(await screen.findByLabelText(copy.connected.disconnectLabel('Claude')));
    const dialog = screen.getByRole('dialog').textContent;
    if (line) expect(dialog).toContain(line);
    else expect(dialog).not.toContain('לאישור');
  });

  it('says a failed disconnect left the assistant connected', async () => {
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    disconnectAssistant.mockRejectedValue(new Error('no'));
    render(wrapNav(<ConnectedAssistants />));
    fireEvent.click(await screen.findByLabelText(copy.connected.disconnectLabel('Claude')));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: copy.connected.disconnect }),
    );
    expect(await screen.findByText(copy.connected.disconnectFailed)).toBeTruthy();
    expect(screen.getByText('Claude')).toBeTruthy();
  });

  it('cannot connect or disconnect offline', async () => {
    offline = true;
    fetchAssistantConnections.mockResolvedValue([CLAUDE]);
    render(wrapNav(<ConnectedAssistants />));
    const button = await screen.findByLabelText(copy.connected.disconnectLabel('Claude'));
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(copy.connected.offline)).toBeTruthy();
  });
});

describe('the trip admin’s switches', () => {
  const secretsSwitch = () =>
    screen.getByRole('switch', { name: copy.trip.secrets }) as HTMLButtonElement;

  it('defaults to allowed with codes hidden, and writes one switch at a time', () => {
    render(wrapNav(<TripAssistantSettings isAdmin />));
    expect(secretsSwitch().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(secretsSwitch());
    expect(updateTrip).toHaveBeenCalledWith({ assistantSecretsAllowed: true });
    fireEvent.click(screen.getByRole('switch', { name: copy.trip.allowed }));
    expect(updateTrip).toHaveBeenLastCalledWith({ assistantsAllowed: false });
  });

  it('shows codes as off, and unswitchable, while assistants are off', () => {
    trip = { assistantsAllowed: false, assistantSecretsAllowed: true };
    render(wrapNav(<TripAssistantSettings isAdmin />));
    expect(secretsSwitch().disabled).toBe(true);
    expect(secretsSwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('says waiting requests are paused, once assistants can ask for any', () => {
    trip = { assistantsAllowed: false };
    const { unmount } = render(wrapNav(<TripAssistantSettings isAdmin />));
    expect(document.body.textContent).toContain(copy.trip.blockedWaiting);
    unmount();
    access = 'read';
    render(wrapNav(<TripAssistantSettings isAdmin />));
    expect(document.body.textContent).toContain(copy.trip.blocked);
    expect(document.body.textContent).not.toContain(copy.trip.blockedWaiting);
  });

  it('tells a member both answers and gives them no switch', () => {
    render(wrapNav(<TripAssistantSettings isAdmin={false} />));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(copy.trip.on)).toBeTruthy();
    expect(screen.getByText(copy.trip.secretsOff)).toBeTruthy();
  });
});

describe('the permission page', () => {
  const show = () =>
    render(
      wrapNav(
        <Routes>
          <Route path="assistant/permission/:requestId" element={<AssistantPermission />} />
        </Routes>,
        { path: '/assistant/permission/r1' },
      ),
    );
  const request = (over = {}) =>
    fetchPermissionRequest.mockResolvedValue({
      id: 'r1',
      name: 'Claude',
      domain: 'claude.ai',
      permissions: ['read', 'plans', 'bookings'],
      ...over,
    });
  const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) });
  const allow = () => fireEvent.click(screen.getByRole('button', { name: copy.permission.allow }));

  it('grants what was asked, never codes unless ticked, and goes back to the assistant', async () => {
    request();
    grantAssistant.mockResolvedValue(RETURN);
    show();
    await screen.findByText('claude.ai');
    allow();
    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith(RETURN));
    expect(grantAssistant).toHaveBeenCalledWith('r1', {
      permissions: ['read', 'plans', 'bookings'],
      allTrips: true,
      tripIds: [],
      secretsAllowed: false,
      documentNamesAllowed: true,
    });
  });

  it('offers no permission this deployment has not switched on', async () => {
    access = 'read';
    request();
    show();
    await screen.findByText('claude.ai');
    expect(screen.getByText(copy.permission.read.label)).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /לקרוא/ })).toBeNull();
    expect(screen.queryByText(copy.permission.plans.label)).toBeNull();
    expect(screen.queryByText(copy.permission.bookings.label)).toBeNull();
  });

  it('refuses an empty answer at the field, then sends only the chosen trip', async () => {
    request({ permissions: ['read'] });
    grantAssistant.mockResolvedValue(RETURN);
    show();
    await screen.findByText('claude.ai');
    const scope = () => screen.getByRole('button', { name: new RegExp(copy.permission.scope) });
    expect(scope().textContent).toContain(copy.permission.allTrips);
    expect(scope().textContent).toContain(copy.permission.withoutSecrets);
    fireEvent.click(scope());
    fireEvent.click(screen.getByRole('radio', { name: copy.permission.chosenTrips }));
    fireEvent.click(scope());
    allow();
    // Folded away, the field that refused opens again.
    expect(scope().getAttribute('aria-expanded')).toBe('true');
    expect(await screen.findByText(copy.permission.needTrip)).toBeTruthy();
    expect(grantAssistant).not.toHaveBeenCalled();
    expect((box('רומא') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(box('איסלנד'));
    allow();
    await waitFor(() =>
      expect(grantAssistant).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ allTrips: false, tripIds: ['t2'] }),
      ),
    );
  });

  it('connects someone with no trips to whatever trips come', async () => {
    tripList = [];
    request({ permissions: ['read', 'plans'] });
    grantAssistant.mockResolvedValue(RETURN);
    show();
    await screen.findByText('claude.ai');
    expect(screen.getByText(copy.permission.noTripsHint)).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    allow();
    await waitFor(() =>
      expect(grantAssistant).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({ allTrips: true }),
      ),
    );
  });

  it('drops codes when reading is unticked', async () => {
    request();
    grantAssistant.mockResolvedValue(RETURN);
    show();
    await screen.findByText('claude.ai');
    fireEvent.click(box(copy.permission.secrets.label));
    fireEvent.click(box(copy.permission.read.label));
    allow();
    await waitFor(() =>
      expect(grantAssistant).toHaveBeenCalledWith(
        'r1',
        expect.objectContaining({
          permissions: ['plans', 'bookings'],
          secretsAllowed: false,
          documentNamesAllowed: false,
        }),
      ),
    );
  });

  it('cancelling declines and grants nothing', async () => {
    request();
    declineAssistant.mockResolvedValue(RETURN);
    show();
    await screen.findByText('claude.ai');
    fireEvent.click(screen.getByRole('button', { name: copy.permission.cancel }));
    await waitFor(() => expect(leaveApp).toHaveBeenCalledWith(RETURN));
    expect(grantAssistant).not.toHaveBeenCalled();
    expect(screen.getByText(copy.permission.declined)).toBeTruthy();
  });

  it('warns more strongly about an app with no web address', async () => {
    request({ domain: null });
    show();
    expect(await screen.findByText(copy.permission.checkLocal)).toBeTruthy();
  });

  it('keeps the form after a failure, and closes it when the request is gone', async () => {
    request();
    grantAssistant.mockRejectedValueOnce(new Error('500'));
    show();
    await screen.findByText('claude.ai');
    allow();
    expect(await screen.findByText(copy.permission.failed)).toBeTruthy();
    grantAssistant.mockRejectedValueOnce(GONE);
    allow();
    expect(await screen.findByText(copy.permission.gone)).toBeTruthy();
    expect(leaveApp).not.toHaveBeenCalled();
  });

  it('follows no address but the server’s own', () => {
    expect(returnAddress(RETURN)).toBe(RETURN);
    expect(returnAddress('javascript:alert(1)')).toBeNull();
    expect(returnAddress('https://elsewhere.example/oauth')).toBeNull();
  });
});
