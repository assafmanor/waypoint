import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODE } from '@waypoint/shared';
import { BookingsService } from '../../bookings/bookings.service';
import { ASSISTANT_ACCESS } from '../../common/env';
import { EventsService } from '../../events/events.service';
import { MaybeItemsService } from '../../maybe-items/maybe-items.service';
import { NotesService } from '../../notes/notes.service';
import { PlacesService } from '../../places/places.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ChangeService } from '../../sync/change.service';
import { SyncGateway } from '../../sync/sync.gateway';
import { TasksService } from '../../tasks/tasks.service';
import { TripsService } from '../../trips/trips.service';
import { runAsAssistant, type AssistantContext, type GrantItem } from '../assistant-context';
import { UndoService } from './undo.service';

// Integration test against the seeded dev Postgres, through the real services: what an undo
// restores is whatever THEY wrote.
const USER = 'u-assaf';

describe('undoing an assistant request (ADR-0245)', () => {
  const prisma = new PrismaService();
  const gateway = new SyncGateway(prisma);
  const changes = new ChangeService(prisma, gateway);
  const undos = new UndoService(prisma, changes);
  const events = new EventsService(prisma, changes);
  const bookings = new BookingsService(prisma, changes);
  const ideas = new MaybeItemsService(prisma, changes);
  const notes = new NotesService(prisma, changes);
  const tasks = new TasksService(prisma, changes);
  const none = undefined as never; // collaborators these writes never reach
  const places = new PlacesService(prisma, changes, none, none);
  const trips = new TripsService(prisma, changes, none, none, none, none);

  let tripId: string;
  let connectionId: string;
  let peer: string;

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const user = await prisma.user.create({
      data: { email: `${randomUUID()}@test.local`, displayName: 'Peer' },
    });
    peer = user.id;
    const trip = await prisma.trip.create({
      data: {
        name: 'Undo test',
        destination: 'Testland',
        startDate: new Date('2099-01-01'),
        endDate: new Date('2099-01-07'),
        createdBy: USER,
        updatedBy: USER,
        memberships: {
          create: [
            { userId: USER, role: 'admin' },
            { userId: peer, role: 'peer' },
          ],
        },
      },
    });
    tripId = trip.id;
    const connection = await prisma.assistantConnection.create({
      data: { userId: USER, clientId: 'test', name: 'Testbot', permissions: [], allTrips: true },
    });
    connectionId = connection.id;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: peer } });
  });

  afterAll(() => prisma.$disconnect());

  const context = (extra: Partial<AssistantContext> = {}): AssistantContext => ({
    connectionId,
    assistantName: 'Testbot',
    userId: USER,
    requestId: randomUUID(),
    tool: 'test',
    ...extra,
  });
  /** Runs one assistant request and returns its id. */
  async function request(fn: () => Promise<unknown>, approved?: GrantItem[]): Promise<string> {
    const grant = approved && { kind: 'approval' as const, tripId, items: approved };
    const ctx = context({ grant });
    await runAsAssistant(ctx, fn);
    return ctx.requestId;
  }
  const undo = (id: string, confirm = false) => undos.undo(tripId, id, USER, confirm);
  const fails = (code: string) => ({ response: { error: { code } } });
  const unavailable = fails(ERROR_CODE.ASSISTANT_UNDO_UNAVAILABLE);

  const event = (title = 'Museum', extra = {}) =>
    events.create(tripId, USER, {
      date: '2099-01-02',
      title,
      kind: 'soft',
      source: 'manual',
      ...extra,
    });
  const hotel = () =>
    bookings.create(tripId, USER, {
      type: 'hotel',
      title: 'Hotel',
      confirmationCode: 'X7K9QP',
      details: { b: 1, a: { d: 2, c: 3 } },
      event: { date: '2099-01-03', kind: 'hard' },
    });
  const versionOf = async (entityType: 'event' | 'booking' | 'place' | 'task', id: string) => {
    const where = { where: { id } };
    const row = await {
      event: () => prisma.event.findUniqueOrThrow(where),
      booking: () => prisma.booking.findUniqueOrThrow(where),
      place: () => prisma.place.findUniqueOrThrow(where),
      task: () => prisma.task.findUniqueOrThrow(where),
    }[entityType]();
    return { entityType, entityId: id, version: row.updatedAt.toISOString() } as GrantItem;
  };

  /** The whole trip, without the stamps an undo renews. */
  async function state() {
    const all = { where: { tripId }, orderBy: { id: 'asc' as const } };
    const rows = await Promise.all([
      prisma.trip.findMany({ where: { id: tripId } }),
      prisma.event.findMany(all),
      prisma.booking.findMany(all),
      prisma.maybeItem.findMany(all),
      prisma.place.findMany(all),
      prisma.note.findMany(all),
      prisma.task.findMany(all),
    ]);
    return rows.map((list) =>
      list.map((row) => ({ ...row, updatedAt: null, updatedBy: null, assignedAt: null })),
    );
  }
  const expectUntouched = async (attempt: () => Promise<unknown>, error: object) => {
    const [before, count] = [await state(), await prisma.change.count({ where: { tripId } })];
    await expect(attempt()).rejects.toMatchObject(error);
    expect(await state()).toEqual(before);
    expect(await prisma.change.count({ where: { tripId } })).toBe(count);
  };

  it('takes back everything one request added, and only that', async () => {
    await event('Mine');
    const before = await state();
    const id = await request(async () => {
      const place = await places.create(tripId, USER, { name: 'Ramen bar' });
      const dinner = await event('Dinner', { placeId: place.id });
      await notes.create(tripId, USER, { body: 'cash only', eventId: dinner.id });
      const task = await tasks.create(tripId, USER, { title: 'Book' });
      await tasks.create(tripId, USER, { title: 'Call', parentTaskId: task.id });
      await ideas.create(tripId, USER, { title: 'Karaoke' });
    });
    expect(await undos.status(tripId, id)).toBe('ready');

    const broadcast = vi.spyOn(gateway, 'broadcast');
    await undo(id);
    expect(await state()).toEqual(before);
    expect(broadcast.mock.calls.map((call) => call[1].action)).toEqual(Array(6).fill('delete'));
    expect(broadcast.mock.calls.every((call) => !call[1].assistant)).toBe(true);
    expect(await prisma.assistantRequest.findUnique({ where: { id } })).toMatchObject({
      undoneBy: USER,
    });

    // Repeating it is safe.
    expect(await undos.status(tripId, id)).toBe('undone');
    const count = await prisma.change.count({ where: { tripId } });
    await undo(id);
    expect(await prisma.change.count({ where: { tripId } })).toBe(count);
  });

  it('puts edited items back, with every kind of field', async () => {
    const soft = await event('Museum', {
      startsAt: '2099-01-02T09:00:00.000Z',
      endsAt: '2099-01-02T10:00:00.000Z',
    });
    const idea = await ideas.create(tripId, USER, { title: 'Onsen', targetDate: '2099-01-04' });
    const note = await notes.create(tripId, USER, { title: 'Entrance', body: 'round the back' });
    const place = await places.create(tripId, USER, { name: 'Shrine' });
    const task = await tasks.create(tripId, USER, {
      title: 'Tickets',
      dueAt: '2099-01-01T09:00:00.000Z',
      dueHasTime: true,
      displayTimezone: 'Asia/Tokyo',
      assigneeUserId: peer,
    });
    const before = await state();

    const id = await request(async () => {
      await events.move(tripId, soft.id, USER, { startsAt: '2099-01-02T12:00:00.000Z' }, false);
      await events.setStatus(tripId, soft.id, USER, 'done');
      await events.setStatus(tripId, soft.id, USER, 'skipped', 'end');
      await ideas.update(tripId, idea.id, {}, USER);
      await ideas.consume(tripId, idea.id, USER);
      await notes.update(tripId, note.id, { body: 'front door' }, USER);
      await places.update(tripId, place.id, USER, { name: 'Temple', lat: 35.6, lng: 139.7 });
      await tasks.update(
        tripId,
        task.id,
        { status: 'done', dueAt: null, displayTimezone: null, assigneeUserId: null },
        USER,
      );
      await trips.updateTrip(tripId, USER, { name: 'Renamed', endDate: '2099-01-09' });
    });
    expect(await state()).not.toEqual(before);
    await undo(id);
    expect(await state()).toEqual(before);
    // The peer was told of the assignment once already.
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).assignedAt).toBeNull();
  });

  it('brings back a deleted item with what the database deleted alongside it', async () => {
    const place = await places.create(tripId, USER, { name: 'Shrine' });
    await notes.create(tripId, USER, { body: 'closed Mondays', placeId: place.id });
    await event('Visit', { placeId: place.id });
    const task = await tasks.create(tripId, USER, { title: 'Pack' });
    await tasks.create(tripId, USER, { title: 'Socks', parentTaskId: task.id });
    const before = await state();

    const items = [await versionOf('place', place.id), await versionOf('task', task.id)];
    const id = await request(async () => {
      await places.remove(tripId, place.id, USER);
      await tasks.remove(tripId, task.id, USER);
    }, items);
    expect(await prisma.note.count({ where: { tripId } })).toBe(0);
    await undo(id);
    expect(await state()).toEqual(before);
  });

  it('gives an idea its notes back before removing the event they moved to', async () => {
    const idea = await ideas.create(tripId, USER, { title: 'Onsen' });
    const note = await notes.create(tripId, USER, { body: 'bring towels', maybeItemId: idea.id });
    const before = await state();
    const id = await request(async () => {
      const added = await event('Onsen');
      const move = { body: 'bring towels', maybeItemId: null, eventId: added.id };
      await notes.update(tripId, note.id, move, USER);
      await ideas.consume(tripId, idea.id, USER);
    });
    await undo(id);
    expect(await state()).toEqual(before);
  });

  describe('several requests on one item, newest first', () => {
    const byApp = (id: string) => undo(id);
    const byAssistant = (id: string) => undos.undoAsAssistant(context(), tripId, id);
    let plan: string;
    const add = () => request(async () => (plan = (await event()).id));
    const rename = (title: string) =>
      request(() => events.update(tripId, plan, USER, { title }, false));

    it.each([
      ['in the app', byApp, byApp],
      ['by the assistant', byAssistant, byAssistant],
      ['by both', byApp, byAssistant],
    ])('undoes them all %s', async (_name, first, then) => {
      const [added, second, third] = [await add(), await rename('B'), await rename('C')];
      await expectUntouched(() => then(added), unavailable);
      await first(third);
      await expectUntouched(() => then(added), unavailable); // the second still stands
      await then(second);
      expect(await undos.status(tripId, added)).toBe('ready');
      await then(added);
      expect(await prisma.event.count({ where: { tripId } })).toBe(0);
    });

    it('goes on after an approved deletion was undone', async () => {
      const added = await add();
      const items = [await versionOf('event', plan)];
      await undo(await request(() => events.remove(tripId, plan, USER, true), items));
      await undo(added);
      expect(await prisma.event.count({ where: { tripId } })).toBe(0);
    });

    it('undoes an edit after a later one was undone, and a new one in between', async () => {
      plan = (await event()).id;
      const before = await state();
      const first = await rename('A');
      await undo(await rename('B'));
      await undo(await rename('C'));
      await undo(first);
      expect(await state()).toEqual(before);
    });

    const edit = (title: string) => events.update(tripId, plan, peer, { title }, false);
    it.each<[string, () => Promise<unknown>]>([
      [
        'before the later request',
        async () => {
          await edit('Museum');
          await undo(await rename('B'));
        },
      ],
      [
        'after its undo',
        async () => {
          await undo(await rename('B'));
          await edit('Museum');
        },
      ],
      [
        'to another value and back',
        async () => {
          await undo(await rename('B'));
          await edit('Ours');
          await edit('Museum');
        },
      ],
    ])('still refuses after a person edited it %s', async (_name, meanwhile) => {
      const added = await add();
      await meanwhile();
      expect((await prisma.event.findUniqueOrThrow({ where: { id: plan } })).title).toBe('Museum');
      expect(await undos.status(tripId, added)).toBe('changed');
      await expectUntouched(() => undo(added), unavailable);
    });
  });

  describe('once something changed since', () => {
    it.each<[string, (ids: { event: string; idea: string }) => Promise<unknown>]>([
      ['edited', (ids) => events.update(tripId, ids.event, peer, { title: 'Ours' }, false)],
      ['marked done', (ids) => events.setStatus(tripId, ids.event, peer, 'done')],
      ['deleted', (ids) => ideas.remove(tripId, ids.idea, peer)],
      [
        'given a note',
        (ids) => notes.create(tripId, peer, { body: 'I booked it', eventId: ids.event }),
      ],
    ])('undoes nothing after an item was %s', async (_name, edit) => {
      const ids = { event: '', idea: '' };
      const id = await request(async () => {
        ids.event = (await event()).id;
        ids.idea = (await ideas.create(tripId, USER, { title: 'Onsen' })).id;
      });
      await edit(ids);
      expect(await undos.status(tripId, id)).toBe('changed');
      await expectUntouched(() => undo(id), unavailable);
    });

    it('undoes nothing when a person wrote between two changes of one request', async () => {
      const soft = await event();
      const ctx = context();
      const rename = (title: string, userId = USER) =>
        events.update(tripId, soft.id, userId, { title }, false);
      await runAsAssistant(ctx, () => rename('A'));
      await rename('Peer’s', peer);
      await runAsAssistant(ctx, () => rename('B'));
      await expectUntouched(() => undo(ctx.requestId), unavailable);
    });

    it('undoes nothing when the place to go back to is gone', async () => {
      const place = await places.create(tripId, USER, { name: 'Shrine' });
      const soft = await event('Visit', { placeId: place.id });
      const id = await request(() =>
        events.update(tripId, soft.id, USER, { placeId: null } as never, false),
      );
      await places.remove(tripId, place.id, peer);
      await expectUntouched(() => undo(id), unavailable);
    });

    it('leaves an added place that others now use, and takes back the rest', async () => {
      let placeId = '';
      const id = await request(async () => {
        placeId = (await places.create(tripId, USER, { name: 'Ramen bar' })).id;
        await event('Dinner', { placeId });
      });
      await ideas.create(tripId, peer, { title: 'Lunch there', placeId });
      await undo(id);
      expect(await prisma.event.count({ where: { tripId } })).toBe(0);
      expect(await prisma.maybeItem.findMany({ where: { tripId } })).toMatchObject([{ placeId }]);
    });
  });

  it('restores what was there under the lock when two requests run at once', async () => {
    const soft = await event('Museum', { startsAt: '2099-01-02T09:00:00.000Z' });
    // Both services read their `before` ahead of the lock.
    const [, second] = await Promise.all([
      request(() => events.update(tripId, soft.id, USER, { title: 'Gallery' }, false)),
      request(() => events.update(tripId, soft.id, USER, { sortOrder: 7 }, false)),
    ]);
    const last = await prisma.change.findFirstOrThrow({
      where: { tripId },
      orderBy: { seq: 'desc' },
    });
    await undo(last.assistantRequestId!);
    const row = await prisma.event.findUniqueOrThrow({ where: { id: soft.id } });
    expect(row).toMatchObject(
      last.assistantRequestId === second
        ? { title: 'Gallery', sortOrder: 0 }
        : { title: 'Museum', sortOrder: 7 },
    );
  });

  describe('bookings', () => {
    it('asks before undoing a booking change, then restores the booking and its event', async () => {
      const booking = await hotel();
      await notes.create(tripId, USER, { body: 'late check-in', bookingId: booking.id });
      const linked = await prisma.event.findUniqueOrThrow({ where: { bookingId: booking.id } });
      const before = await state();
      const id = await request(
        () => bookings.remove(tripId, booking.id, USER, true, true),
        [await versionOf('booking', booking.id), await versionOf('event', linked.id)],
      );
      expect(await undos.status(tripId, id)).toBe('needs_confirm');
      await expectUntouched(() => undo(id), fails(ERROR_CODE.HARD_EVENT_REQUIRES_CONFIRM));
      await undo(id, true);
      expect(await state()).toEqual(before);
    });

    it('is refused to an assistant', async () => {
      const booking = await hotel();
      const id = await request(
        () => bookings.update(tripId, booking.id, USER, { title: 'Other' }),
        [await versionOf('booking', booking.id)],
      );
      await expectUntouched(
        () => undos.undoAsAssistant(context(), tripId, id),
        fails(ERROR_CODE.ASSISTANT_APPROVAL_REQUIRED),
      );
    });
  });

  describe('from the assistant', () => {
    it('takes back its own request, once', async () => {
      const soft = await event();
      const before = await state();
      const id = await request(async () => {
        await events.update(tripId, soft.id, USER, { title: 'Gallery' }, false);
        await ideas.create(tripId, USER, { title: 'Onsen' });
      });
      const undoing = context();
      await undos.undoAsAssistant(undoing, tripId, id);
      expect(await state()).toEqual(before);
      // The undo is a request too, but not one that can be undone back.
      expect(await undos.status(tripId, undoing.requestId)).toBe('changed');
    });

    it('cannot reach another person’s request', async () => {
      const id = await request(() => event());
      await expectUntouched(() => undos.undoAsAssistant(context({ userId: peer }), tripId, id), {
        status: 404,
      });
    });
  });

  describe('who', () => {
    it('any member, with assistant access switched off', async () => {
      const id = await request(() => event());
      vi.stubEnv(ASSISTANT_ACCESS, 'off');
      await undos.undo(tripId, id, peer, false);
      expect(await prisma.event.count({ where: { tripId } })).toBe(0);
    });

    it('only an admin when the trip itself was changed', async () => {
      const id = await request(() => trips.updateTrip(tripId, USER, { name: 'Renamed' }));
      await expectUntouched(() => undos.undo(tripId, id, peer, false), { status: 403 });
    });

    it('not through another trip', async () => {
      const id = await request(() => event());
      const other = await prisma.trip.findFirstOrThrow({ where: { id: { not: tripId } } });
      await expectUntouched(() => undos.undo(other.id, id, USER, false), { status: 404 });
    });
  });
});
