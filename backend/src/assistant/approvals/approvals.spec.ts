import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { ThrottlerStorageService } from '@nestjs/throttler';
import type { ApprovalView, PlaceResult } from '@waypoint/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingsService } from '../../bookings/bookings.service';
import { ASSISTANT_ACCESS } from '../../common/env';
import type { EnrichmentScheduler } from '../../enrichment/enrichment.scheduler';
import { EventsService } from '../../events/events.service';
import { MaybeItemsService } from '../../maybe-items/maybe-items.service';
import { NotesService } from '../../notes/notes.service';
import { DestinationsService } from '../../places/destinations.service';
import type { GooglePlacesClient } from '../../places/google-places.client';
import { PlacesService } from '../../places/places.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ChangeService } from '../../sync/change.service';
import { SyncGateway } from '../../sync/sync.gateway';
import { TasksService } from '../../tasks/tasks.service';
import { runAsAssistant } from '../assistant-context';
import type { AssistantCaller } from '../assistant-tool';
import { UndoService } from '../undo/undo.service';
import { PlaceFinderService } from '../write/place-finder.service';
import { WriteTripService } from '../write/write-trip.service';
import { ApprovalBoxService } from './approval-box.service';
import { ApprovalsService } from './approvals.service';
import { BookingToolsService } from './booking-tools.service';
import { ChangePlannerService } from './change-planner.service';

// Integration test against the seeded dev Postgres, through the real services. Only Google is
// a stand-in.
const USER = 'u-assaf';
const TOKYO = { lat: 35.68, lng: 139.76 };
const CODE = 'X7K9QP';

const PLACES: Record<string, PlaceResult> = {
  'Ben Gurion Airport': {
    googlePlaceId: 'g-tlv',
    primaryText: 'Ben Gurion Airport',
    secondaryText: 'Israel',
    lat: 32.0,
    lng: 34.88,
  },
  'Narita Airport': {
    googlePlaceId: 'g-nrt',
    primaryText: 'Narita Airport',
    secondaryText: 'Chiba, Japan',
    lat: 35.77,
    lng: 140.39,
  },
  'Sakura Hotel': {
    googlePlaceId: 'g-sakura',
    primaryText: 'Sakura Hotel',
    secondaryText: 'Kanda, Tokyo',
    ...TOKYO,
  },
};

describe('changes that wait for approval (ADR-0245)', () => {
  const prisma = new PrismaService();
  const gateway = new SyncGateway(prisma);
  const changes = new ChangeService(prisma, gateway);
  const textSearch = vi.fn(async (input: string): Promise<PlaceResult[]> =>
    PLACES[input] ? [PLACES[input]] : [],
  );
  const events = new EventsService(prisma, changes);
  const ideas = new MaybeItemsService(prisma, changes);
  const notes = new NotesService(prisma, changes);
  const tasks = new TasksService(prisma, changes);
  const bookings = new BookingsService(prisma, changes);
  const extent = async () => ({
    isCountry: false,
    bounds: { south: 35.5, west: 139.5, north: 35.9, east: 139.9 },
  });
  const google = { textSearch, extent } as unknown as GooglePlacesClient;
  const places = new PlacesService(prisma, changes, google, {
    schedule: () => {},
  } as unknown as EnrichmentScheduler);
  const approvals = new ApprovalsService(
    prisma,
    changes,
    bookings,
    events,
    ideas,
    notes,
    tasks,
    places,
    undefined as never, // runs large edits, which have their own spec
  );
  const box = new ApprovalBoxService(prisma, approvals);

  let storage: ThrottlerStorageService;
  let tools: BookingToolsService;
  let tripId: string;
  let caller: AssistantCaller;

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    storage = new ThrottlerStorageService();
    const finder = new PlaceFinderService(prisma, places, new DestinationsService(google), storage);
    tools = new BookingToolsService(
      prisma,
      new WriteTripService(prisma),
      new ChangePlannerService(prisma, finder),
      approvals,
    );
    const trip = await prisma.trip.create({
      data: {
        name: 'Approval test',
        destination: 'Tokyo',
        destinationLat: TOKYO.lat,
        destinationLng: TOKYO.lng,
        destinationGooglePlaceId: 'g-tokyo',
        timezone: 'Asia/Tokyo',
        startDate: new Date('2099-04-01'),
        endDate: new Date('2099-04-10'),
        createdBy: USER,
        updatedBy: USER,
        memberships: { create: { userId: USER, role: 'admin' } },
      },
    });
    tripId = trip.id;
    const connection = await prisma.assistantConnection.create({
      data: {
        userId: USER,
        clientId: 'test',
        name: 'Testbot',
        permissions: ['read', 'plans', 'bookings'],
        allTrips: false,
        tripIds: [tripId],
      },
    });
    caller = { ...connection, connectionId: connection.id, assistantName: connection.name };
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    textSearch.mockClear();
    storage.onApplicationShutdown();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: caller.connectionId } });
  });
  afterAll(() => prisma.$disconnect());

  type Answer = Record<string, unknown> & {
    approvalId: string;
    link: string;
    notReady?: { problem: string; placeOptions?: unknown[] }[];
  };
  async function call(name: string, input: Record<string, unknown>): Promise<Answer> {
    const tool = tools.tools().find((t) => t.name === name)!;
    const { connectionId, assistantName, userId } = caller;
    const requestId = randomUUID();
    return runAsAssistant({ connectionId, assistantName, userId, requestId, tool: name }, () =>
      tool.run(caller, tool.input.parse(input)),
    ) as Promise<Answer>;
  }
  const ask = async (name: string, input: Record<string, unknown>): Promise<ApprovalView> => {
    const answer = await call(name, input);
    expect(answer.notReady, JSON.stringify(answer)).toBeUndefined();
    expect(answer.approvalId, JSON.stringify(answer)).toBeTruthy();
    return approvals.read(USER, answer.approvalId);
  };
  const waitingHere = async () =>
    (await approvals.waitingFor(USER)).filter((v) => v.tripId === tripId).map((v) => v.id);
  const fieldsOf = (view: ApprovalView, item = 0) =>
    Object.fromEntries(view.items[item].fields.map((f) => [f.field, [f.before, f.after]]));

  /** The whole trip, to tell that nothing in it changed. */
  const everything = () =>
    Promise.all([
      prisma.booking.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.event.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.note.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.task.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.maybeItem.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.place.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
      prisma.change.count({ where: { tripId } }),
    ]);

  const hotel = (id = randomUUID()) =>
    bookings.create(tripId, USER, {
      id,
      type: 'hotel',
      title: 'Sakura',
      confirmationCode: CODE,
      provider: 'Booking.com',
      event: {
        date: '2099-04-03',
        endDate: '2099-04-06',
        startsAt: '2099-04-03T06:00:00.000Z', // 15:00
        endsAt: '2099-04-06T02:00:00.000Z', // 11:00
        startWindowEnd: '2099-04-03T12:00:00.000Z', // 21:00
        kind: 'hard',
      },
    });
  const eventOf = (bookingId: string) => prisma.event.findUniqueOrThrow({ where: { bookingId } });
  const moveCheckIn = (bookingId: string) => ({
    changes: [{ bookingId, startTime: '18:00' }],
  });

  it('adds nothing until the yes, then exactly what was shown', async () => {
    const before = await everything();
    const view = await ask('add_bookings', {
      bookings: [
        {
          type: 'flight',
          provider: 'El Al',
          flightNumber: 'LY91',
          confirmationCode: 'NEW123',
          from: { name: 'Ben Gurion Airport' },
          to: { name: 'Narita Airport' },
          startDate: '2099-04-01',
          startTime: '22:10',
          endTime: '16:30',
          endDate: '2099-04-02',
        },
        {
          type: 'hotel',
          title: 'Sakura',
          place: { name: 'Sakura Hotel' },
          startDate: '2099-04-02',
          startTime: '15:00',
          endDate: '2099-04-06',
          endTime: '11:00',
        },
      ],
    });
    expect(await everything()).toEqual(before);
    expect(view.status).toBe('pending');
    expect(view.items[0]).toMatchObject({
      title: 'Ben Gurion Airport ← Narita Airport',
      bookingType: 'flight',
      action: 'create',
      hard: true,
      startZone: 'Asia/Jerusalem',
      endZone: 'Asia/Tokyo',
    });
    expect(fieldsOf(view)).toMatchObject({
      fromPlaceId: [null, 'Ben Gurion Airport, Israel'],
      startsAt: [null, '2099-04-01T19:10:00.000Z'],
      endsAt: [null, '2099-04-02T07:30:00.000Z'],
      confirmationCode: [null, 'NEW123'],
    });

    const done = await approvals.approve(USER, view.id, 'page');
    expect(done).toMatchObject({ status: 'approved', items: view.items });
    const [flight, stay] = await Promise.all(
      view.items.map(({ entityId }) =>
        prisma.booking.findUniqueOrThrow({
          where: { id: entityId },
          include: { fromPlace: true, toPlace: true, place: true },
        }),
      ),
    );
    expect(flight).toMatchObject({
      title: view.items[0].title,
      flightNumber: 'LY91',
      fromPlace: { googlePlaceId: 'g-tlv' },
      toPlace: { googlePlaceId: 'g-nrt' },
    });
    expect(stay.place?.googlePlaceId).toBe('g-sakura');
    expect(await eventOf(flight.id)).toMatchObject({
      kind: 'hard',
      startsAt: new Date('2099-04-01T19:10:00.000Z'),
      endsAt: new Date('2099-04-02T07:30:00.000Z'),
      endDate: new Date('2099-04-02'),
    });
    const requests = await prisma.assistantRequest.findMany({ where: { tripId } });
    expect(requests.map(({ tool }) => tool)).toEqual(['add_bookings']); // one undo for all
  });

  it('shows the old and new time, and leaves the closing hour and the check-out', async () => {
    const { id } = await hotel();
    const view = await ask('change_bookings', moveCheckIn(id));
    expect(fieldsOf(view)).toEqual({
      startsAt: ['2099-04-03T06:00:00.000Z', '2099-04-03T09:00:00.000Z'],
    });
    await approvals.approve(USER, view.id, 'page');
    expect(await eventOf(id)).toMatchObject({
      startsAt: new Date('2099-04-03T09:00:00.000Z'),
      startWindowEnd: new Date('2099-04-03T12:00:00.000Z'),
      endsAt: new Date('2099-04-06T02:00:00.000Z'),
      endDate: new Date('2099-04-06'),
    });
  });

  it.each([
    ['2099-04-04', '15:00', '2099-04-04T12:00:00.000Z'], // another day, same closing hour
    ['2099-04-03', '22:00', null], // it had closed by then
  ])('keeps the closing hour that still fits: %s %s', async (startDate, startTime, closes) => {
    const { id } = await hotel();
    const view = await ask('change_bookings', {
      changes: [{ bookingId: id, startDate, startTime }],
    });
    expect(fieldsOf(view).startWindowEnd).toEqual(['2099-04-03T12:00:00.000Z', closes]);
    await approvals.approve(USER, view.id, 'page');
    expect((await eventOf(id)).startWindowEnd?.toISOString() ?? null).toBe(closes);
  });

  // The promise of the page: no field changes that it did not list. Every kind of change goes
  // through, and the rows are compared with the list.
  it.each([
    ['details', { provider: 'Agoda', title: 'Sakura Inn', confirmationCode: 'ABC999' }],
    ['the place', { place: { name: 'Sakura Hotel' } }],
    ['the days', { startDate: '2099-04-04', endDate: '2099-04-07', endTime: '10:00' }],
  ])('changes only what it listed: %s', async (_, change) => {
    const { id } = await hotel();
    const rows = async () => {
      const {
        updatedAt: _a,
        updatedBy: _b,
        ...booking
      } = await prisma.booking.findUniqueOrThrow({
        where: { id },
      });
      const { updatedAt: _c, updatedBy: _d, id: _e, ...event } = await eventOf(id);
      return { ...event, ...booking } as Record<string, unknown>;
    };
    const before = await rows();
    const view = await ask('change_bookings', { changes: [{ bookingId: id, ...change }] });
    expect((await approvals.approve(USER, view.id, 'page')).status).toBe('approved');
    const after = await rows();
    const changed = Object.keys(after).filter(
      (key) => JSON.stringify(after[key]) !== JSON.stringify(before[key]),
    );
    // Said by the times, which carry their day.
    const listed = [...view.items[0].fields.map((f) => f.field), 'date', 'endDate'];
    expect(changed.filter((key) => !listed.includes(key))).toEqual([]);
    expect(changed.length).toBeGreaterThan(0);
  });

  const WIFI = { network: 'Sakura', password: 'pw-4411' };

  it('changes the room and keeps the WiFi, and hides the old room in the chat', async () => {
    const { id } = await hotel();
    await bookings.update(tripId, id, USER, { details: { room: '204', wifi: WIFI } });
    const view = await ask('change_bookings', { changes: [{ bookingId: id, room: '310' }] });
    expect(fieldsOf(view)).toEqual({ room: ['204', '310'] });
    const { message } = await box.question(caller, view.id);
    expect(message).toContain('310');
    expect(message).not.toContain('204');
    await approvals.approve(USER, view.id, 'page');
    const details = async () => (await prisma.booking.findUniqueOrThrow({ where: { id } })).details;
    expect(await details()).toEqual({ room: '310', wifi: WIFI });

    // The right guess is asked about like a wrong one.
    await ask('change_bookings', { changes: [{ bookingId: id, room: '310' }] });
    const cleared = await ask('change_bookings', { changes: [{ bookingId: id, room: null }] });
    await approvals.approve(USER, cleared.id, 'page');
    expect(await details()).toEqual({ wifi: WIFI });
  });

  it('turns a stay into an activity, and lists the room and WiFi that go', async () => {
    const { id } = await hotel();
    await bookings.update(tripId, id, USER, { details: { room: '204', wifi: WIFI } });
    const view = await ask('change_bookings', { changes: [{ bookingId: id, type: 'activity' }] });
    expect(fieldsOf(view)).toMatchObject({
      type: ['hotel', 'activity'],
      room: ['204', null],
      wifi: ['Sakura · pw-4411', null],
      startWindowEnd: ['2099-04-03T12:00:00.000Z', null],
    });
    const { message } = await box.question(caller, view.id);
    expect(message).not.toMatch(/204|pw-4411/);
    await approvals.approve(USER, view.id, 'page');
    const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ type: 'activity', details: {}, confirmationCode: CODE });
    expect(await eventOf(id)).toMatchObject({
      category: 'activity',
      startWindowEnd: null,
      startsAt: new Date('2099-04-03T06:00:00.000Z'),
      endsAt: new Date('2099-04-06T02:00:00.000Z'),
    });
  });

  it('needs an end on the same day for a kind that has no second day', async () => {
    const { id } = await hotel();
    const change = { bookingId: id, type: 'restaurant' };
    const refused = await call('change_bookings', { changes: [change] });
    expect(JSON.stringify(refused)).toContain('endTime');
    const view = await ask('change_bookings', { changes: [{ ...change, endTime: '17:00' }] });
    await approvals.approve(USER, view.id, 'page');
    expect(await eventOf(id)).toMatchObject({
      endsAt: new Date('2099-04-03T08:00:00.000Z'),
      endDate: null,
      category: 'food',
    });
  });

  it('turns one place into a route and back', async () => {
    const { id } = await bookings.create(tripId, USER, {
      type: 'other',
      title: 'Way home',
      event: { date: '2099-04-05', startsAt: '2099-04-05T01:00:00.000Z', kind: 'hard' },
    });
    const change = { bookingId: id, type: 'flight', flightNumber: 'LY92' };
    const refused = await call('change_bookings', { changes: [change] });
    expect(JSON.stringify(refused)).toContain('from and to');
    const out = await ask('change_bookings', {
      changes: [
        {
          ...change,
          from: { name: 'Narita Airport' },
          to: { name: 'Ben Gurion Airport' },
          endTime: '18:00',
        },
      ],
    });
    await approvals.approve(USER, out.id, 'page');
    const row = () => prisma.booking.findUniqueOrThrow({ where: { id } });
    expect(await row()).toMatchObject({
      type: 'flight',
      title: 'Narita Airport ← Ben Gurion Airport',
      flightNumber: 'LY92',
      placeId: null,
    });
    expect(await eventOf(id)).toMatchObject({ category: 'transport' });

    const untitled = await call('change_bookings', { changes: [{ bookingId: id, type: 'other' }] });
    expect(JSON.stringify(untitled)).toContain('needs a title');
    const back = await ask('change_bookings', {
      changes: [{ bookingId: id, type: 'other', title: 'Lounge' }],
    });
    expect(Object.keys(fieldsOf(back))).toEqual(
      expect.arrayContaining(['title', 'type', 'fromPlaceId', 'toPlaceId', 'flightNumber']),
    );
    await approvals.approve(USER, back.id, 'page');
    expect(await row()).toMatchObject({
      title: 'Lounge',
      fromPlaceId: null,
      toPlaceId: null,
      flightNumber: null,
    });
  });

  it('gives a room only to a stay', async () => {
    const { id } = await bookings.create(tripId, USER, { type: 'restaurant', title: 'Sushi' });
    const refused = await call('change_bookings', { changes: [{ bookingId: id, room: '5' }] });
    expect(JSON.stringify(refused)).toContain('Only a stay has a room');
  });

  it('gives a booking with no day its first one', async () => {
    const { id } = await bookings.create(tripId, USER, { type: 'restaurant', title: 'Sushi' });
    const view = await ask('change_bookings', {
      changes: [{ bookingId: id, startDate: '2099-04-05', startTime: '23:00', endTime: '01:00' }],
    });
    await approvals.approve(USER, view.id, 'page');
    expect(await eventOf(id)).toMatchObject({
      kind: 'hard',
      startsAt: new Date('2099-04-05T14:00:00.000Z'),
      endsAt: new Date('2099-04-05T16:00:00.000Z'),
    });
  });

  it('changes the place of a stay that has a day but no hour', async () => {
    const { id } = await bookings.create(tripId, USER, {
      type: 'hotel',
      title: 'Sakura',
      event: { date: '2099-04-03', kind: 'hard' },
    });
    const view = await ask('change_bookings', {
      changes: [{ bookingId: id, place: { name: 'Sakura Hotel' } }],
    });
    expect(Object.keys(fieldsOf(view))).toEqual(['placeId']);
    await approvals.approve(USER, view.id, 'page');
    expect(await eventOf(id)).toMatchObject({ date: new Date('2099-04-03'), startsAt: null });
  });

  it('changes a fixed plan that has no booking, and sends others to their own tool', async () => {
    const fixed = await events.create(tripId, USER, {
      date: '2099-04-05',
      title: 'Tour',
      kind: 'hard',
      source: 'manual',
      startsAt: '2099-04-05T01:00:00.000Z',
      endsAt: '2099-04-05T03:00:00.000Z',
    });
    const view = await ask('change_fixed_plans', {
      changes: [{ eventId: fixed.id, startTime: '12:00' }],
    });
    expect(Object.keys(fieldsOf(view))).toEqual(['startsAt', 'endsAt']);
    await approvals.approve(USER, view.id, 'page');
    expect((await events.list(tripId))[0]).toMatchObject({
      startsAt: '2099-04-05T03:00:00.000Z',
      endsAt: '2099-04-05T05:00:00.000Z',
    });

    const { id } = await hotel();
    const event = await eventOf(id);
    const refused = await call('change_fixed_plans', {
      changes: [{ eventId: event.id, title: 'x' }],
    });
    expect(refused.notReady![0].problem).toContain('change_bookings');
  });

  it('lists what is deleted along with a booking, and undoes the whole of it', async () => {
    const { id } = await hotel();
    const event = await eventOf(id);
    await notes.create(tripId, USER, { body: 'door 4', bookingId: id });
    const task = await tasks.create(tripId, USER, { title: 'Pay', eventId: event.id });
    await tasks.create(tripId, USER, { title: 'Find card', parentTaskId: task.id });
    const { id: other } = await notes.create(tripId, USER, { body: 'keep' });
    const before = await everything();

    const view = await ask('delete_items', {
      items: [
        { type: 'booking', itemId: id },
        { type: 'task', itemId: task.id },
      ],
    });
    expect(view.items.map(({ entityType, action }) => [entityType, action])).toEqual([
      ['booking', 'delete'],
      ['task', 'delete'],
      ['note', 'delete'],
      ['task', 'delete'],
    ]);
    expect((await approvals.approve(USER, view.id, 'page')).status).toBe('approved');
    expect(await prisma.booking.count({ where: { tripId } })).toBe(0);
    expect(await prisma.task.count({ where: { tripId } })).toBe(0);
    expect((await prisma.note.findMany({ where: { tripId } })).map((n) => n.id)).toEqual([other]);

    const request = await prisma.assistantRequest.findFirstOrThrow({ where: { tripId } });
    await new UndoService(prisma, changes).undo(tripId, request.id, USER, true);
    const ids = (rows: Awaited<ReturnType<typeof everything>>) =>
      rows.slice(0, 4).map((list) => (list as { id: string }[]).map((row) => row.id));
    expect(ids(await everything())).toEqual(ids(before));
  });

  it('will not delete something that was attached after the question', async () => {
    const { id } = await hotel();
    const view = await ask('delete_items', { items: [{ type: 'booking', itemId: id }] });
    await notes.create(tripId, USER, { body: 'the late arrival number', bookingId: id });
    expect((await approvals.approve(USER, view.id, 'page')).status).toBe('stale');
    expect(await prisma.booking.count({ where: { id } })).toBe(1);
  });

  describe('an outdated request', () => {
    it('changes nothing, and says what it is now and who changed it', async () => {
      const { id } = await hotel();
      const view = await ask('change_bookings', moveCheckIn(id));
      await bookings.update(tripId, id, USER, {
        event: {
          date: '2099-04-03',
          startsAt: '2099-04-03T07:00:00.000Z',
          endsAt: '2099-04-06T02:00:00.000Z',
          endDate: '2099-04-06',
        },
      });
      const before = await everything();
      expect((await approvals.read(USER, view.id)).status).toBe('stale'); // before any press
      const answered = await approvals.approve(USER, view.id, 'page');
      expect(await everything()).toEqual(before);
      expect(answered.status).toBe('stale');
      expect(answered.items[0].fields[0]).toMatchObject({ now: '2099-04-03T07:00:00.000Z' });
      expect(answered.items[0].changedSince).toMatchObject({ deleted: false });
      expect(answered.items[0].changedSince!.by).toBeTruthy();
    });

    it('stops all of a request when one booking in it moved during the answer', async () => {
      const [a, b] = [await hotel(), await hotel()];
      const view = await ask('change_bookings', {
        changes: [
          { bookingId: a.id, provider: 'Agoda' },
          { bookingId: b.id, provider: 'Agoda' },
        ],
      });
      // The second write fails, after the first one has already been made.
      const update = vi
        .spyOn(bookings, 'update')
        .mockImplementationOnce((...args) => bookings.update(...args))
        .mockRejectedValueOnce(new NotFoundException());
      const before = await everything();
      expect((await approvals.approve(USER, view.id, 'page')).status).toBe('stale');
      expect(await everything()).toEqual(before);
      update.mockRestore();
    });

    it('says a deleted booking is gone', async () => {
      const { id } = await hotel();
      const view = await ask('change_bookings', moveCheckIn(id));
      await bookings.remove(tripId, id, USER, true, true);
      const { status, items } = await approvals.approve(USER, view.id, 'page');
      expect(status).toBe('stale');
      expect(items[0].changedSince).toMatchObject({ deleted: true });
    });
  });

  describe('one answer', () => {
    const waiting = async () => {
      const { id } = await hotel();
      return { id, view: await ask('change_bookings', moveCheckIn(id)) };
    };

    it('runs once when two approvals and a refusal arrive together', async () => {
      const { view } = await waiting();
      const count = await prisma.change.count({ where: { tripId } });
      const answers = await Promise.all([
        approvals.approve(USER, view.id, 'page'),
        approvals.approve(USER, view.id, 'assistant'),
      ]);
      expect(answers.map(({ status }) => status)).toEqual(['approved', 'approved']);
      expect(await prisma.change.count({ where: { tripId } })).toBe(count + 2);
      expect((await approvals.decline(USER, view.id, 'page')).status).toBe('approved');
    });

    it.each([
      ['declined', (id: string) => approvals.decline(USER, id, 'page')],
      [
        'expired',
        (id: string) =>
          prisma.pendingApproval.update({ where: { id }, data: { expiresAt: new Date() } }),
      ],
      [
        'cancelled',
        () =>
          prisma.assistantConnection.update({
            where: { id: caller.connectionId },
            data: { revokedAt: new Date() },
          }),
      ],
      [
        'cancelled',
        () => prisma.trip.update({ where: { id: tripId }, data: { assistantsAllowed: false } }),
      ],
      ['cancelled', async () => vi.stubEnv(ASSISTANT_ACCESS, 'plans')],
    ])('cannot approve once %s', async (status, end) => {
      const { view } = await waiting();
      await end(view.id);
      const before = await everything();
      expect((await approvals.approve(USER, view.id, 'page')).status).toBe(status);
      expect(await everything()).toEqual(before);
      expect(await waitingHere()).toEqual([]);
    });

    it('is the same 404 for another person, an unknown id and someone who left', async () => {
      const { view } = await waiting();
      for (const [user, id] of [
        ['u-noam', view.id],
        [USER, 'nope'],
      ]) {
        for (const act of [
          () => approvals.read(user, id),
          () => approvals.approve(user, id, 'page'),
          () => approvals.decline(user, id, 'page'),
        ]) {
          await expect(act()).rejects.toThrow(NotFoundException);
        }
      }
      await prisma.membership.deleteMany({ where: { tripId } });
      await expect(approvals.approve(USER, view.id, 'page')).rejects.toThrow(NotFoundException);
      expect((await prisma.pendingApproval.findFirstOrThrow({ where: { tripId } })).status).toBe(
        'pending',
      );
    });

    it('is paused while the trip has assistants off, and gone once disconnected', async () => {
      const { view } = await waiting();
      const { connectionId } = await prisma.pendingApproval.findUniqueOrThrow({
        where: { id: view.id },
      });
      const count = async () => (await approvals.waitingByConnection(USER)).get(connectionId) ?? 0;
      const allow = (assistantsAllowed: boolean) =>
        prisma.trip.update({ where: { id: tripId }, data: { assistantsAllowed } });
      expect(await count()).toBe(1);
      await allow(false);
      expect(await count()).toBe(0);
      expect((await approvals.read(USER, view.id)).status).toBe('cancelled');
      await allow(true);
      expect(await count()).toBe(1);
      await prisma.assistantConnection.update({
        where: { id: connectionId },
        data: { revokedAt: new Date() },
      });
      expect(await count()).toBe(0);
      expect((await approvals.read(USER, view.id)).status).toBe('cancelled');
    });

    it('is one question when the assistant sends the same request again', async () => {
      const { id, view } = await waiting();
      expect((await ask('change_bookings', moveCheckIn(id))).id).toBe(view.id);
      expect(await waitingHere()).toEqual([view.id]);
      await approvals.decline(USER, view.id, 'page');
      expect((await ask('change_bookings', moveCheckIn(id))).id).not.toBe(view.id);
    });
  });

  describe('the box in the chat', () => {
    it('hides the old code and what people typed codes into, and the page does not', async () => {
      const { id } = await hotel();
      const view = await ask('change_bookings', {
        changes: [{ bookingId: id, confirmationCode: 'NEW123', provider: 'Agoda' }],
      });
      const { message } = await box.question(caller, view.id);
      expect(message).toContain('NEW123');
      expect(message).not.toContain(CODE);
      expect(fieldsOf(view).confirmationCode).toEqual([CODE, 'NEW123']);
    });

    it('does not say whether a guessed code is the right one', async () => {
      const { id } = await hotel();
      const guess = (confirmationCode: string) =>
        call('change_bookings', { changes: [{ bookingId: id, confirmationCode }] });
      const [right, wrong] = [await guess(CODE), await guess('WRONG1')];
      expect(Object.keys(right)).toEqual(Object.keys(wrong));
      expect(right.items).toEqual(wrong.items);
      const { message } = await box.question(caller, right.approvalId);
      expect(message.split('\n').length).toBe(
        (await box.question(caller, wrong.approvalId)).message.split('\n').length,
      );
    });

    it('never names a document', async () => {
      const { id } = await hotel();
      const document = await prisma.document.create({
        data: {
          tripId,
          title: 'Passport of Noam',
          type: 'other',
          fileRef: 'x',
          mimeType: 'application/pdf',
          sizeBytes: 1,
          ownerUserId: USER,
          updatedBy: USER,
          attachments: { create: { tripId, bookingId: id, createdBy: USER } },
        },
      });
      const answer = await call('delete_items', { items: [{ type: 'booking', itemId: id }] });
      const { message } = await box.question(caller, answer.approvalId);
      expect(JSON.stringify(answer) + message).not.toContain('Passport');
      const view = await approvals.approve(USER, answer.approvalId, 'page');
      expect(view.items.map(({ title }) => title)).toContain(document.title);
      expect(view.status).toBe('approved');
      expect(await prisma.document.count({ where: { id: document.id } })).toBe(1);
    });

    it('says the same about a step of a task on a document as about one that is not there', async () => {
      const document = await prisma.document.create({
        data: {
          tripId,
          title: 'Passport',
          type: 'other',
          fileRef: 'x',
          mimeType: 'application/pdf',
          sizeBytes: 1,
          updatedBy: USER,
        },
      });
      const task = await tasks.create(tripId, USER, { title: 'Renew', documentId: document.id });
      const step = await tasks.create(tripId, USER, {
        title: 'Number 123',
        parentTaskId: task.id,
      });
      for (const itemId of [task.id, step.id, 'nope']) {
        const answer = await call('delete_items', { items: [{ type: 'task', itemId }] });
        expect(answer).toMatchObject({ problem: 'There is no such item in this trip.' });
      }
    });

    it('takes only a clear yes or no, and only for its own tool and connection', async () => {
      const { id } = await hotel();
      const view = await ask('change_bookings', moveCheckIn(id));
      const answer = (response: object, tool = 'change_bookings') =>
        box.answer(caller, tool, view.id, response as never);
      for (const response of [
        { kind: 'missing' },
        { kind: 'elicit', action: 'cancel' },
        { kind: 'elicit', action: 'accept', content: {} },
        { kind: 'elicit', action: 'accept', content: { answer: true } },
      ]) {
        expect(await answer(response)).toMatchObject({ status: 'pending' });
      }
      const yes = { kind: 'elicit', action: 'accept', content: { answer: 'approve' } };
      await expect(answer(yes, 'delete_items')).rejects.toThrow('no such request');
      await expect(
        box.answer({ ...caller, connectionId: 'other' }, 'change_bookings', view.id, yes as never),
      ).rejects.toThrow('no such request');
      expect(await answer(yes)).toMatchObject({ status: 'approved', items: [{ id }] });
      expect(
        (await prisma.pendingApproval.findUniqueOrThrow({ where: { id: view.id } })).answeredVia,
      ).toBe('assistant');
    });

    it('says that nothing was saved when saving fails, and keeps the request open', async () => {
      const { id } = await hotel();
      const view = await ask('change_bookings', { changes: [{ bookingId: id, provider: 'X' }] });
      const broken = vi.spyOn(bookings, 'update').mockRejectedValueOnce(new Error('down'));
      const yes = { kind: 'elicit', action: 'accept', content: { answer: 'approve' } };
      const answer = await box.answer(caller, 'change_bookings', view.id, yes as never);
      broken.mockRestore();
      expect(answer).toMatchObject({ status: 'pending' });
      expect(answer.message).toContain('could not save');
      expect((await approvals.read(USER, view.id)).status).toBe('pending');
    });
  });

  it('asks nothing until every place and time is settled', async () => {
    textSearch.mockResolvedValueOnce([
      PLACES['Sakura Hotel'],
      { ...PLACES['Sakura Hotel'], googlePlaceId: 'g-2', secondaryText: 'Ueno' },
    ]);
    const answer = await call('add_bookings', {
      bookings: [
        { type: 'hotel', place: { name: 'Sakura' }, startDate: '2099-04-02', startTime: '15:00' },
        { type: 'hotel', title: 'No hour', startDate: '2099-04-02' },
        { type: 'flight', title: 'No route' },
        { type: 'activity', title: 'Outside', startDate: '2099-05-02' },
        { type: 'restaurant', title: 'Fine', startDate: '2099-04-04' },
      ],
    });
    expect(answer.approvalId).toBeUndefined();
    expect(answer.notReady, JSON.stringify(answer)).toHaveLength(4);
    expect(answer.notReady![0].placeOptions).toHaveLength(2);
    expect(await prisma.pendingApproval.count({ where: { tripId } })).toBe(0);
    expect(await prisma.place.count({ where: { tripId } })).toBe(0);
  });
});
