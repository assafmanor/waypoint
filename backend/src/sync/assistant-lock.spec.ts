import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODE } from '@waypoint/shared';
import {
  runAsAssistant,
  type AssistantContext,
  type AssistantGrant,
  type GrantItem,
} from '../assistant/assistant-context';
import { assistantMarksQuery } from '../assistant/assistant-marks';
import { BookingsService } from '../bookings/bookings.service';
import { ASSISTANT_ACCESS } from '../common/env';
import { EventsService } from '../events/events.service';
import { MaybeItemsService } from '../maybe-items/maybe-items.service';
import { NotesService } from '../notes/notes.service';
import { PrismaService } from '../prisma/prisma.service';
import { ChangeService } from './change.service';
import { SyncGateway } from './sync.gateway';

// Integration test against the seeded dev Postgres. Driven through the real services, because
// the claim is that THEY cannot reach a booking, whatever a tool asks of them.
const USER = 'u-assaf';

describe('the booking lock (ADR-0245)', () => {
  const prisma = new PrismaService();
  const gateway = new SyncGateway(prisma);
  const changes = new ChangeService(prisma, gateway);
  const events = new EventsService(prisma, changes);
  const bookings = new BookingsService(prisma, changes);
  const notes = new NotesService(prisma, changes);
  const ideas = new MaybeItemsService(prisma, changes);

  let tripId: string;
  let connectionId: string;

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const trip = await prisma.trip.create({
      data: {
        name: 'Lock test',
        destination: 'Testland',
        startDate: new Date('2027-01-01'),
        endDate: new Date('2027-01-07'),
        createdBy: USER,
        updatedBy: USER,
      },
    });
    tripId = trip.id;
    const connection = await prisma.assistantConnection.create({
      data: {
        userId: USER,
        clientId: 'test',
        name: 'Testbot',
        permissions: ['read', 'plans', 'bookings'],
        allTrips: true,
      },
    });
    connectionId = connection.id;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: connectionId } });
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
  const approval = (items: GrantItem[]): AssistantGrant => ({ kind: 'approval', tripId, items });
  const refusedWith = (code: string) => ({ response: { error: { code } } });
  const needsApproval = refusedWith(ERROR_CODE.ASSISTANT_APPROVAL_REQUIRED);

  const soft = (title = 'Museum') =>
    events.create(tripId, USER, { date: '2027-01-02', title, kind: 'soft', source: 'manual' });
  const hard = () =>
    events.create(tripId, USER, {
      date: '2027-01-02',
      title: 'Flight',
      kind: 'hard',
      source: 'manual',
    });
  const hotel = () =>
    bookings.create(tripId, USER, {
      type: 'hotel',
      title: 'Hotel',
      confirmationCode: 'X7K9QP',
      event: { date: '2027-01-03', kind: 'hard' },
    });
  const versionOf = async (entityType: 'booking' | 'event', id: string): Promise<GrantItem> => {
    const row =
      entityType === 'booking'
        ? await prisma.booking.findUniqueOrThrow({ where: { id } })
        : await prisma.event.findUniqueOrThrow({ where: { id } });
    return { entityType, entityId: id, version: row.updatedAt.toISOString() };
  };
  const linkedEvent = (bookingId: string) =>
    prisma.event.findUniqueOrThrow({ where: { bookingId } });

  /** The write is refused AND leaves the trip exactly as it was. */
  async function expectRefused(write: () => Promise<unknown>, expected: object = needsApproval) {
    const state = () =>
      Promise.all([
        prisma.booking.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
        prisma.event.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
        prisma.note.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
        prisma.maybeItem.findMany({ where: { tripId }, orderBy: { id: 'asc' } }),
        prisma.change.count({ where: { tripId } }),
        prisma.assistantRequest.count({ where: { tripId } }),
      ]);
    const before = await state();
    const broadcast = vi.spyOn(gateway, 'broadcast');
    await expect(write()).rejects.toMatchObject(expected);
    expect(await state()).toEqual(before);
    expect(broadcast).not.toHaveBeenCalled();
    broadcast.mockRestore();
  }

  it('lets an assistant add and edit flexible plans, under its own name', async () => {
    const broadcast = vi.spyOn(gateway, 'broadcast');
    const ctx = context();
    const event = await runAsAssistant(ctx, async () => {
      const created = await soft();
      return events.update(tripId, created.id, USER, { title: 'Gallery' }, false);
    });

    const rows = await prisma.change.findMany({ where: { tripId } });
    expect(rows.map((row) => row.assistantRequestId)).toEqual([ctx.requestId, ctx.requestId]);
    expect(broadcast.mock.calls.map((call) => call[1].assistant)).toEqual([
      { requestId: ctx.requestId, name: 'Testbot' },
      { requestId: ctx.requestId, name: 'Testbot' },
    ]);
    expect(await prisma.assistantRequest.findMany({ where: { tripId } })).toMatchObject([
      { id: ctx.requestId, connectionId, tool: 'test' },
    ]);

    // The label follows the last change, so a person's edit takes it off.
    expect(await assistantMarksQuery(prisma, tripId)).toMatchObject([
      { entityId: event.id, name: 'Testbot', requestId: ctx.requestId },
    ]);
    await events.update(tripId, event.id, USER, { title: 'Mine now' }, false);
    expect(await assistantMarksQuery(prisma, tripId)).toEqual([]);
  });

  it('leaves a person alone: nothing is locked or labelled', async () => {
    const booking = await hotel();
    await bookings.update(tripId, booking.id, USER, { title: 'Other hotel' });
    await events.setStatus(tripId, (await hard()).id, USER, 'done');
    const rows = await prisma.change.findMany({ where: { tripId } });
    expect(rows.every((row) => row.assistantRequestId === null)).toBe(true);
  });

  // `confirm: true` throughout: it is a flag the caller sends, so it must count for nothing.
  it.each<[string, (ids: { hard: string; soft: string; booking: string }) => Promise<unknown>]>([
    ['add a booking', () => bookings.create(tripId, USER, { type: 'hotel', title: 'New' })],
    ['edit a booking', (ids) => bookings.update(tripId, ids.booking, USER, { title: 'x' })],
    [
      "edit a booking's hard event through the booking",
      (ids) => bookings.update(tripId, ids.booking, USER, { event: { date: '2027-01-05' } }),
    ],
    ['delete a booking', (ids) => bookings.remove(tripId, ids.booking, USER, true, true)],
    ['edit a hard event', (ids) => events.update(tripId, ids.hard, USER, { title: 'x' }, true)],
    ['mark a hard event done', (ids) => events.setStatus(tripId, ids.hard, USER, 'done')],
    ['move a hard event', (ids) => events.move(tripId, ids.hard, USER, { sortOrder: 5 }, true)],
    [
      'turn a hard event soft',
      (ids) => events.update(tripId, ids.hard, USER, { kind: 'soft' }, true),
    ],
    [
      'turn a soft event hard',
      (ids) => events.update(tripId, ids.soft, USER, { kind: 'hard' }, true),
    ],
    ['add a hard event', () => hard()],
    ['delete a soft event', (ids) => events.remove(tripId, ids.soft, USER, true)],
  ])('refuses to %s', async (_name, write) => {
    const ids = {
      hard: (await hard()).id,
      soft: (await soft()).id,
      booking: (await hotel()).id,
    };
    await expectRefused(() => runAsAssistant(context(), () => write(ids)));
  });

  it('lets an assistant add and edit a note on a booking, not delete or move one', async () => {
    const booking = await hotel();
    const note = await runAsAssistant(context(), async () => {
      const created = await notes.create(tripId, USER, { body: 'Late', bookingId: booking.id });
      return notes.update(tripId, created.id, { body: 'Very late' }, USER);
    });
    expect(note).toMatchObject({ body: 'Very late', bookingId: booking.id });
    await expectRefused(() => runAsAssistant(context(), () => notes.remove(tripId, note.id, USER)));

    const free = await notes.create(tripId, USER, { body: 'Free' });
    for (const [id, bookingId] of [
      [note.id, null],
      [free.id, booking.id],
    ] as const) {
      await expectRefused(() =>
        runAsAssistant(context(), () =>
          changes.mutate({
            tripId,
            actorUserId: USER,
            entityType: 'note',
            entityId: id,
            action: 'update',
            apply: (tx) => tx.note.update({ where: { id }, data: { bookingId } }),
          }),
        ),
      );
    }
  });

  it('refuses to link a soft event to a booking', async () => {
    const event = await soft();
    const booking = await bookings.create(tripId, USER, { type: 'hotel', title: 'Untimed' });
    await expectRefused(() =>
      runAsAssistant(context(), () =>
        events.update(tripId, event.id, USER, { bookingId: booking.id }, true),
      ),
    );
  });

  it('refuses a booking write the caller did not declare', async () => {
    const booking = await hotel();
    await expectRefused(() =>
      runAsAssistant(context(), () =>
        changes.mutate({
          tripId,
          actorUserId: USER,
          entityType: 'maybeItem',
          entityId: 'innocent',
          action: 'update',
          apply: (tx) =>
            tx.booking.update({ where: { id: booking.id }, data: { confirmationCode: 'STOLEN' } }),
        }),
      ),
    );
  });

  it('refuses to edit the place a booking stands on', async () => {
    const place = await prisma.place.create({ data: { tripId, name: 'Hotel', updatedBy: USER } });
    await bookings.create(tripId, USER, { type: 'hotel', title: 'Hotel', placeId: place.id });
    await expectRefused(() =>
      runAsAssistant(context(), () =>
        changes.mutate({
          tripId,
          actorUserId: USER,
          entityType: 'place',
          entityId: place.id,
          action: 'update',
          apply: (tx) => tx.place.update({ where: { id: place.id }, data: { name: 'Elsewhere' } }),
        }),
      ),
    );
  });

  describe('with an approval', () => {
    it('writes the approved items, across several calls', async () => {
      const booking = await hotel();
      const event = await linkedEvent(booking.id);
      const grant = approval([
        await versionOf('booking', booking.id),
        await versionOf('event', event.id),
      ]);
      await runAsAssistant(context({ grant }), async () => {
        await bookings.update(tripId, booking.id, USER, { event: { date: '2027-01-05' } });
        await bookings.update(tripId, booking.id, USER, { title: 'Approved' });
      });
      expect((await linkedEvent(booking.id)).date).toEqual(new Date('2027-01-05'));
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).title).toBe(
        'Approved',
      );
    });

    it('adds a booking and its event under the approved ids', async () => {
      const [id, eventId] = [randomUUID(), randomUUID()];
      const grant = approval([
        { entityType: 'booking', entityId: id, version: null },
        { entityType: 'event', entityId: eventId, version: null },
      ]);
      const place = await prisma.place.create({ data: { tripId, name: 'H', updatedBy: USER } });
      await runAsAssistant(context({ grant }), () =>
        bookings.create(tripId, USER, {
          id,
          type: 'hotel',
          title: 'New',
          placeId: place.id,
          event: { id: eventId, date: '2027-01-03', kind: 'hard' },
        }),
      );
      expect((await linkedEvent(id)).id).toBe(eventId);
    });

    it('deletes a booking together with the notes on it', async () => {
      const booking = await hotel();
      await notes.create(tripId, USER, { body: 'late check-in', bookingId: booking.id });
      const event = await linkedEvent(booking.id);
      const grant = approval([
        await versionOf('booking', booking.id),
        await versionOf('event', event.id),
      ]);
      await runAsAssistant(context({ grant }), () =>
        bookings.remove(tripId, booking.id, USER, true, true),
      );
      expect(await prisma.booking.count({ where: { tripId } })).toBe(0);
      expect(await prisma.note.count({ where: { tripId } })).toBe(0);
    });

    it('covers only the items it names', async () => {
      const [approved, other] = [await hotel(), await hotel()];
      const grant = approval([await versionOf('booking', approved.id)]);
      await expectRefused(() =>
        runAsAssistant(context({ grant }), () =>
          bookings.update(tripId, other.id, USER, { title: 'x' }),
        ),
      );
      // Its linked hard event is an item of its own.
      await expectRefused(() =>
        runAsAssistant(context({ grant }), () =>
          bookings.update(tripId, approved.id, USER, { event: { date: '2027-01-05' } }),
        ),
      );
    });

    it('can name the trip itself, and no other trip', async () => {
      const trip = await prisma.trip.findUniqueOrThrow({ where: { id: tripId } });
      const item = { entityType: 'trip', version: trip.updatedAt.toISOString() } as const;
      const add = (entityId: string) => () =>
        runAsAssistant(context({ grant: approval([{ ...item, entityId }]) }), () => soft());
      await add(tripId)();
      const seeded = await prisma.trip.findFirstOrThrow({ where: { id: { not: tripId } } });
      await expectRefused(add(seeded.id), refusedWith(ERROR_CODE.ASSISTANT_APPROVAL_STALE));
    });

    it('is refused once the item changed, or is gone', async () => {
      const booking = await hotel();
      const grant = () => versionOf('booking', booking.id).then((item) => approval([item]));
      const stale = refusedWith(ERROR_CODE.ASSISTANT_APPROVAL_STALE);
      const edit = (g: AssistantGrant) => () =>
        runAsAssistant(context({ grant: g }), () =>
          bookings.update(tripId, booking.id, USER, { title: 'x' }),
        );

      const asked = await grant();
      await new Promise((resolve) => setTimeout(resolve, 5)); // `updatedAt` is in milliseconds
      await bookings.update(tripId, booking.id, USER, { title: 'Edited since' });
      await expectRefused(edit(asked), stale);

      const askedAgain = await grant();
      await bookings.remove(tripId, booking.id, USER, true, true);
      // Through a write that would otherwise succeed, so the refusal is the approval's own.
      await expectRefused(
        () => runAsAssistant(context({ grant: askedAgain }), () => soft()),
        stale,
      );
    });
  });

  describe('undo', () => {
    it('may delete what the undone request created, and nothing else', async () => {
      const request = context();
      const idea = await runAsAssistant(request, () =>
        ideas.create(tripId, USER, { title: 'Ramen' }),
      );
      const mine = await ideas.create(tripId, USER, { title: 'My own' });
      const undo = async (id: string): Promise<AssistantGrant> => {
        const row = await prisma.maybeItem.findUniqueOrThrow({ where: { id } });
        return {
          kind: 'undo',
          tripId,
          undoesRequestId: request.requestId,
          items: [{ entityType: 'maybeItem', entityId: id, version: row.updatedAt.toISOString() }],
        };
      };

      const wrong = await undo(mine.id);
      await expectRefused(() =>
        runAsAssistant(context({ grant: wrong }), () => ideas.remove(tripId, mine.id, USER)),
      );
      const right = await undo(idea.id);
      await runAsAssistant(context({ grant: right }), () => ideas.remove(tripId, idea.id, USER));
      expect(await prisma.maybeItem.findMany({ where: { tripId } })).toMatchObject([
        { id: mine.id },
      ]);
    });

    it('never reaches a booking', async () => {
      const booking = await hotel();
      const item = await versionOf('booking', booking.id);
      const grant: AssistantGrant = {
        kind: 'undo',
        tripId,
        undoesRequestId: randomUUID(),
        items: [item],
      };
      await expectRefused(() =>
        runAsAssistant(context({ grant }), () =>
          bookings.update(tripId, booking.id, USER, { title: 'x' }),
        ),
      );
    });
  });

  describe('who and how far', () => {
    const notAllowed = refusedWith(ERROR_CODE.ASSISTANT_NOT_ALLOWED);

    it.each(['', 'off', 'read', 'nonsense'])(
      'writes nothing with the switch at "%s"',
      async (v) => {
        vi.stubEnv(ASSISTANT_ACCESS, v);
        await expectRefused(() => runAsAssistant(context(), () => soft()), notAllowed);
      },
    );

    it('takes no approval below "bookings"', async () => {
      vi.stubEnv(ASSISTANT_ACCESS, 'plans');
      const booking = await hotel();
      const grant = approval([await versionOf('booking', booking.id)]);
      await expectRefused(
        () =>
          runAsAssistant(context({ grant }), () =>
            bookings.update(tripId, booking.id, USER, { title: 'x' }),
          ),
        notAllowed,
      );
    });

    it('acts only as the person who connected it', async () => {
      await expectRefused(
        () => runAsAssistant(context({ userId: 'someone-else' }), () => soft()),
        notAllowed,
      );
    });
  });
});
