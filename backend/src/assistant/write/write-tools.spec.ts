import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { ThrottlerStorageService } from '@nestjs/throttler';
import type { PlaceResult } from '@waypoint/shared';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BookingsService } from '../../bookings/bookings.service';
import { ASSISTANT_ACCESS, ASSISTANT_PLACE_LOOKUPS_PER_DAY } from '../../common/env';
import type { EnrichmentScheduler } from '../../enrichment/enrichment.scheduler';
import { EventsService } from '../../events/events.service';
import { MaybeItemsService } from '../../maybe-items/maybe-items.service';
import { NotesService } from '../../notes/notes.service';
import type { GooglePlacesClient } from '../../places/google-places.client';
import { PlacesService } from '../../places/places.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ChangeService } from '../../sync/change.service';
import { SyncGateway } from '../../sync/sync.gateway';
import { TasksService } from '../../tasks/tasks.service';
import { TripsService } from '../../trips/trips.service';
import { runAsAssistant } from '../assistant-context';
import type { AssistantCaller } from '../assistant-tool';
import { ListToolsService } from './list-tools.service';
import { PlaceFinderService } from './place-finder.service';
import { PlanToolsService } from './plan-tools.service';
import { TripToolsService } from './trip-tools.service';
import { WriteTripService } from './write-trip.service';

// Integration test against the seeded dev Postgres, through the real services. Only Google is
// a stand-in.
const USER = 'u-assaf';
const TOKYO = { lat: 35.68, lng: 139.76 };
const CODE = 'X7K9QP';

const result = (id: string, name: string, at = TOKYO, address = 'Tokyo'): PlaceResult => ({
  googlePlaceId: id,
  primaryText: name,
  secondaryText: address,
  ...at,
});

describe('assistant tools for flexible plans (ADR-0245)', () => {
  const prisma = new PrismaService();
  const changes = new ChangeService(prisma, new SyncGateway(prisma));
  const textSearch = vi.fn<(input: string) => Promise<PlaceResult[]>>();
  const google = { textSearch } as unknown as GooglePlacesClient;
  const scheduler = { schedule: () => {} } as unknown as EnrichmentScheduler;
  const events = new EventsService(prisma, changes);
  const ideas = new MaybeItemsService(prisma, changes);
  const notes = new NotesService(prisma, changes);
  const tasks = new TasksService(prisma, changes);
  const bookings = new BookingsService(prisma, changes);
  const places = new PlacesService(prisma, changes, google, scheduler);
  // `updateTrip` uses the first two alone.
  const tripsService = new TripsService(
    prisma,
    changes,
    ...([] as unknown as [never, never, never, never]),
  );

  let storage: ThrottlerStorageService;
  let tools: Map<string, ReturnType<PlanToolsService['tools']>[number]>;
  let tripId: string;
  let caller: AssistantCaller;

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'plans');
    textSearch.mockReset().mockResolvedValue([]);
    storage = new ThrottlerStorageService();
    const trips = new WriteTripService(prisma);
    const finder = new PlaceFinderService(prisma, places, storage);
    tools = new Map(
      [
        new PlanToolsService(prisma, trips, finder, events, ideas, notes),
        new ListToolsService(prisma, trips, tasks, notes),
        new TripToolsService(prisma, trips, finder, tripsService),
      ]
        .flatMap((source) => source.tools())
        .map((tool) => [tool.name, tool]),
    );
    const trip = await prisma.trip.create({
      data: {
        name: 'Tools test',
        destination: 'Tokyo',
        destinationLat: TOKYO.lat,
        destinationLng: TOKYO.lng,
        timezone: 'Asia/Tokyo',
        startDate: new Date('2027-04-01'),
        endDate: new Date('2027-04-10'),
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
        permissions: ['read', 'plans'],
        allTrips: false,
        tripIds: [tripId],
      },
    });
    caller = { ...connection, connectionId: connection.id, assistantName: connection.name };
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    storage.onApplicationShutdown();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: caller.connectionId } });
  });
  afterAll(() => prisma.$disconnect());

  type Row = Record<string, unknown> & { id: string; place?: Record<string, unknown> };
  interface Answer extends Record<string, unknown> {
    saved: Row[];
    notSaved: (Row & { problem: string; placeOptions?: Record<string, unknown>[] })[];
    requestId?: string;
  }
  /** As the `/mcp` handler will: input through the schema, then the call under its own id. */
  async function call(name: string, input: Record<string, unknown>): Promise<Answer> {
    const tool = tools.get(name)!;
    const requestId = randomUUID();
    const { connectionId, assistantName, userId } = caller;
    return runAsAssistant({ connectionId, assistantName, userId, requestId, tool: name }, () =>
      tool.run(caller, tool.input.parse(input)),
    ) as Promise<Answer>;
  }
  const addPlan = (plan: Record<string, unknown>) =>
    call('add_plans', { plans: [{ title: 'Lunch', date: '2027-04-02', ...plan }] });
  const hotel = () =>
    bookings.create(tripId, USER, {
      type: 'hotel',
      title: 'Hotel',
      confirmationCode: CODE,
      event: { date: '2027-04-03', kind: 'hard' },
    });
  const changeCount = () => prisma.change.count({ where: { tripId } });

  it('adds several plans under one request, always flexible', async () => {
    const answer = await call('add_plans', {
      plans: [
        { title: 'Museum', date: '2027-04-02', startTime: '10:00', endTime: '12:00' },
        { title: 'Dinner', date: '2027-04-02', kind: 'hard' },
        { title: 'Too late', date: '2027-05-02' },
      ],
    });
    expect(answer.trip).toEqual({ id: tripId, name: 'Tools test' });
    expect(answer.saved).toHaveLength(2);
    expect(answer.notSaved).toMatchObject([{ title: 'Too late' }]);

    const rows = await prisma.event.findMany({ where: { tripId }, orderBy: { title: 'asc' } });
    expect(rows.map(({ title, kind }) => [title, kind])).toEqual([
      ['Dinner', 'soft'],
      ['Museum', 'soft'],
    ]);
    expect(rows[1].startsAt?.toISOString()).toBe('2027-04-02T01:00:00.000Z');
    const log = await prisma.change.findMany({ where: { tripId } });
    expect(new Set(log.map((row) => row.assistantRequestId))).toEqual(new Set([answer.requestId]));
  });

  it('schedules an idea the way the app does', async () => {
    const idea = await ideas.create(tripId, USER, { title: 'Onsen', category: 'activity' });
    const note = await notes.create(tripId, USER, { body: 'Bring towels', maybeItemId: idea.id });
    const { saved } = await call('add_plans', { plans: [{ ideaId: idea.id, date: '2027-04-04' }] });
    expect(saved).toMatchObject([{ title: 'Onsen', date: '2027-04-04' }]);
    expect(await prisma.maybeItem.findUnique({ where: { id: idea.id } })).toMatchObject({
      consumed: true,
    });
    expect(await prisma.note.findUnique({ where: { id: note.id } })).toMatchObject({
      eventId: saved[0].id,
      maybeItemId: null,
      body: 'Bring towels',
    });
    const again = await call('add_plans', { plans: [{ ideaId: idea.id, date: '2027-04-05' }] });
    expect(again.notSaved[0].problem).toContain('already in the plan');
  });

  it('turns away every way into a booking, without its code and without a write', async () => {
    const booking = await hotel();
    const { id: eventId } = await prisma.event.findUniqueOrThrow({
      where: { bookingId: booking.id },
    });
    const note = await notes.create(tripId, USER, { body: 'Late arrival', bookingId: booking.id });
    const task = await tasks.create(tripId, USER, { title: 'Pay', eventId });
    const before = await changeCount();
    const answers = [
      await call('change_plans', { changes: [{ eventId, date: '2027-04-05' }] }),
      await call('change_plans', { changes: [{ eventId, status: 'skipped' }] }),
      await call('add_notes', { notes: [{ text: 'Cancelled', eventId }] }),
      await call('change_note', { noteId: note.id, text: 'Cancelled' }),
      await call('change_tasks', { changes: [{ taskId: task.id, done: true }] }),
    ];
    for (const { saved, notSaved, requestId } of answers) {
      expect(saved).toEqual([]);
      expect(requestId).toBeUndefined();
      expect(notSaved[0].problem).toContain('booking or a fixed event');
    }
    expect(JSON.stringify(answers)).not.toContain(CODE);
    expect(await changeCount()).toBe(before);
  });

  it('changes a plan and leaves the rest of it alone', async () => {
    const { saved } = await addPlan({ startTime: '12:00', endTime: '13:00' });
    const answer = await call('change_plans', {
      changes: [{ eventId: saved[0].id, startTime: '14:00', status: 'done' }],
    });
    expect(answer.saved).toMatchObject([{ title: 'Lunch', startTime: '14:00', status: 'done' }]);
    const row = await prisma.event.findUniqueOrThrow({ where: { id: saved[0].id } });
    expect(row.endsAt?.toISOString()).toBe('2027-04-02T06:00:00.000Z');
    const nothing = await call('change_plans', { changes: [{ eventId: saved[0].id }] });
    expect(nothing.notSaved[0].problem).toContain('Nothing to change');
  });

  describe('places', () => {
    const place = { name: 'Ichiran, Shibuya' };

    it('pins one clear match, and reuses it without another lookup', async () => {
      textSearch.mockResolvedValue([result('g1', 'Ichiran Shibuya')]);
      const first = await addPlan({ place });
      expect(first.saved[0].place).toMatchObject({ name: 'Ichiran Shibuya', onMap: true });
      const second = await addPlan({ place: { name: 'ichiran shibuya' } });
      expect(second.saved[0].place?.id).toBe(first.saved[0].place?.id);
      expect(textSearch).toHaveBeenCalledTimes(1);
      const row = await prisma.place.findFirstOrThrow({ where: { tripId } });
      expect(row).toMatchObject({ googlePlaceId: 'g1', timezone: 'Asia/Tokyo' });
    });

    it('asks when several fit, saves nothing, and takes the pick for free', async () => {
      textSearch.mockResolvedValue([
        result('g1', 'Ichiran Shibuya'),
        result('g2', 'Ichiran Shinjuku'),
      ]);
      const asked = await addPlan({ place: { name: 'Ichiran' } });
      expect(asked.saved).toEqual([]);
      expect(asked.notSaved[0].placeOptions).toMatchObject([{ choice: 'g1' }, { choice: 'g2' }]);
      expect(await changeCount()).toBe(0);

      const picked = await addPlan({ place: { name: 'Ichiran', choice: 'g2' } });
      expect(picked.saved[0].place).toMatchObject({ name: 'Ichiran Shinjuku', onMap: true });
      expect(textSearch).toHaveBeenCalledTimes(1);
      const invented = await addPlan({ place: { name: 'Ichiran', choice: 'g3' } });
      expect(invented.notSaved[0].problem).toContain('no longer available');
    });

    it('asks about a single match that is far away or has another name', async () => {
      textSearch.mockResolvedValue([result('far', 'Ichiran Shibuya', { lat: 32.08, lng: 34.78 })]);
      const far = await addPlan({ place });
      expect(far.notSaved[0].placeOptions).toMatchObject([{ choice: 'far', farFromTrip: true }]);
      textSearch.mockResolvedValue([
        result('other', 'Blue Bottle Shibuya', TOKYO, 'Shibuya, Tokyo'),
      ]);
      expect((await addPlan({ place })).notSaved[0].placeOptions).toHaveLength(1);
      expect(await prisma.event.count({ where: { tripId } })).toBe(0);
    });

    it('does not count the airport at home as near the trip', async () => {
      const home = await places.create(tripId, USER, { name: 'Ben Gurion', lat: 32, lng: 34.87 });
      const away = await places.create(tripId, USER, { name: 'Narita', lat: 35.77, lng: 140.39 });
      await bookings.create(tripId, USER, {
        type: 'flight',
        title: 'Flight',
        fromPlaceId: home.id,
        toPlaceId: away.id,
      });
      textSearch.mockResolvedValue([result('tlv', 'Ichiran', { lat: 32.08, lng: 34.78 })]);
      expect((await addPlan({ place })).notSaved[0].placeOptions).toHaveLength(1);
    });

    it('saves without a pin when nothing is found or Google is down', async () => {
      const none = await addPlan({ place: { name: 'Dana’s secret spot' } });
      expect(none.saved[0].place).toMatchObject({ name: 'Dana’s secret spot', onMap: false });
      textSearch.mockRejectedValue(new ServiceUnavailableException());
      expect((await addPlan({ place })).saved[0].place).toMatchObject({ onMap: false });
    });

    it('stops looking up at the daily limit and still saves', async () => {
      vi.stubEnv(ASSISTANT_PLACE_LOOKUPS_PER_DAY, '2');
      for (const name of ['One', 'Two', 'Three']) await addPlan({ place: { name } });
      expect(textSearch).toHaveBeenCalledTimes(2);
      const last = await addPlan({ place: { name: 'Four' } });
      expect(last.saved[0].place).toMatchObject({ onMap: false });
      expect(last.saved[0].place?.note).toContain('limit');
    });

    it('gives a saved place its pin later, but not the place of a booking', async () => {
      const { saved } = await addPlan({ place });
      const placeId = saved[0].place!.id;
      textSearch.mockResolvedValue([result('g1', 'Ichiran Shibuya')]);
      expect(await call('pin_place', { placeId, place })).toMatchObject({
        place: { id: placeId, onMap: true },
      });

      const inn = await places.create(tripId, USER, { name: 'Inn' });
      await bookings.create(tripId, USER, { type: 'hotel', title: 'Inn', placeId: inn.id });
      textSearch.mockResolvedValue([result('g9', 'Inn')]);
      const refused = await call('pin_place', { placeId: inn.id, place: { name: 'Inn' } });
      expect(refused.problem).toContain('booking or a fixed event');
      expect(await prisma.place.findUnique({ where: { id: inn.id } })).toMatchObject({ lat: null });
    });
  });

  it('keeps the parts of a task and a note it was not asked about', async () => {
    const added = await call('add_tasks', {
      tasks: [{ title: 'Pack', dueDate: '2027-04-01', dueTime: '18:00', forMe: true }],
    });
    const taskId = added.saved[0].id;
    await call('change_tasks', { changes: [{ taskId, dueDate: '2027-04-02', done: true }] });
    const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
    expect(task).toMatchObject({ title: 'Pack', status: 'done', dueHasTime: true });
    expect(task).toMatchObject({ assigneeUserId: USER, assignedAt: null });
    expect(task.dueAt?.toISOString()).toBe('2027-04-02T09:00:00.000Z');

    const { saved } = await call('add_notes', { notes: [{ title: 'Tip', text: 'Cash only' }] });
    await call('change_note', { noteId: saved[0].id, title: 'Money' });
    expect(await prisma.note.findUnique({ where: { id: saved[0].id } })).toMatchObject({
      title: 'Money',
      body: 'Cash only',
    });
  });

  it('will not write over a code it could not see', async () => {
    const note = await notes.create(tripId, USER, { title: 'Flat', body: `Door code ${CODE}` });
    const answer = await call('change_note', { noteId: note.id, text: 'Door code' });
    expect(answer.notSaved[0].problem).toContain('hidden from assistants');
    expect(JSON.stringify(answer)).not.toContain(CODE);
    expect((await call('change_note', { noteId: note.id, title: 'The flat' })).saved).toHaveLength(
      1,
    );
  });

  it('refuses a link that is not a web address', async () => {
    const link = { notes: [{ url: 'javascript:alert(1)' }] };
    await expect(call('add_notes', link)).rejects.toThrow();
  });

  it("changes a trip's dates for an admin and lists what they leave out", async () => {
    await hotel();
    await addPlan({ date: '2027-04-09' });
    const answer = await call('change_trip', { name: 'Japan', endDate: '2027-04-05' });
    expect(answer).toMatchObject({
      trip: { name: 'Japan', startDate: '2027-04-01', endDate: '2027-04-05' },
      outsideNewDates: [{ title: 'Lunch', date: '2027-04-09', type: 'plan' }],
    });
    expect(answer.requestId).toBeDefined();
    expect(await prisma.event.count({ where: { tripId } })).toBe(2);

    const where = { tripId_userId: { tripId, userId: USER } };
    await prisma.membership.update({ where, data: { role: 'peer' } });
    expect((await call('change_trip', { name: 'Mine' })).problem).toContain('Only an admin');
  });

  it('reaches only the trips this connection may change', async () => {
    const named = await call('add_ideas', { trip: 'Somewhere else', ideas: [{ title: 'x' }] });
    expect(named.trips).toMatchObject([{ id: tripId }]);
    await prisma.trip.update({ where: { id: tripId }, data: { assistantsAllowed: false } });
    expect((await call('add_ideas', { ideas: [{ title: 'x' }] })).problem).toContain('no trips');
    expect(await changeCount()).toBe(0);
  });
});
