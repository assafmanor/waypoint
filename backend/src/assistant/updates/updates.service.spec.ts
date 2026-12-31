import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updatesSchema } from '@waypoint/shared';
import { BookingsService } from '../../bookings/bookings.service';
import { ASSISTANT_ACCESS } from '../../common/env';
import { EventsService } from '../../events/events.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ChangeService } from '../../sync/change.service';
import { SyncGateway } from '../../sync/sync.gateway';
import { runAsAssistant } from '../assistant-context';
import type { ApprovalsService } from '../approvals/approvals.service';
import { UndoService } from '../undo/undo.service';
import { UpdatesService } from './updates.service';

// Integration test against the dev Postgres, through the real services: what the page can say
// depends on what THEY log.
describe('the updates page (ADR-0245)', () => {
  const prisma = new PrismaService();
  const changes = new ChangeService(prisma, new SyncGateway(prisma));
  const undos = new UndoService(prisma, changes);
  const events = new EventsService(prisma, changes);
  const bookings = new BookingsService(prisma, changes);
  const updates = new UpdatesService(prisma, undos, {
    waitingFor: async () => [],
  } as unknown as ApprovalsService);

  let tripId: string;
  let connectionId: string;
  let dana: string;
  let noa: string;

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const user = (displayName: string) =>
      prisma.user.create({ data: { email: `${randomUUID()}@test.local`, displayName } });
    dana = (await user('Dana')).id;
    noa = (await user('Noa')).id;
    const joinedAt = new Date('2026-01-01');
    const trip = await prisma.trip.create({
      data: {
        name: 'Updates test',
        destination: 'Testland',
        startDate: new Date('2027-01-01'),
        endDate: new Date('2027-01-07'),
        timezone: 'Asia/Tokyo',
        createdBy: dana,
        updatedBy: dana,
        memberships: {
          create: [
            { userId: dana, role: 'admin', joinedAt },
            { userId: noa, role: 'peer', joinedAt },
          ],
        },
      },
    });
    tripId = trip.id;
    const connection = await prisma.assistantConnection.create({
      data: { userId: dana, clientId: 'test', name: 'Testbot', permissions: [], allTrips: true },
    });
    connectionId = connection.id;
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: connectionId } });
    await prisma.user.deleteMany({ where: { id: { in: [dana, noa] } } });
  });
  afterAll(() => prisma.$disconnect());

  const plan = (title: string) => ({
    title,
    date: '2027-01-02',
    kind: 'soft' as const,
    startsAt: '2027-01-02T10:00:00.000Z',
  });

  it("shows other people's changes and your assistant's, not what you did by hand", async () => {
    await events.create(tripId, dana, plan('By hand') as never);
    await runAsAssistant(
      {
        connectionId,
        assistantName: 'Testbot',
        userId: dana,
        requestId: randomUUID(),
        tool: 'test',
      },
      () => events.create(tripId, dana, plan('By assistant') as never),
    );

    const titles = async (userId: string) =>
      (await updates.read(userId)).lines.map((line) => [
        line.assistant?.name ?? null,
        line.assistant?.undo ?? null,
        line.items.map((item) => item.title),
      ]);
    expect(await titles(dana)).toEqual([['Testbot', 'ready', ['By assistant']]]);
    expect(await titles(noa)).toEqual([
      ['Testbot', 'ready', ['By assistant']],
      [null, null, ['By hand']],
    ]);
  });

  it('says an undone request was undone, and does not tell the undo as deletions', async () => {
    const requestId = randomUUID();
    await runAsAssistant(
      { connectionId, assistantName: 'Testbot', userId: dana, requestId, tool: 'test' },
      () => events.create(tripId, dana, plan('Taken back') as never),
    );
    await undos.undo(tripId, requestId, dana, false);

    const { lines } = await updates.read(noa);
    expect(lines).toHaveLength(1);
    expect(lines[0].assistant?.undo).toBe('undone');
    expect(lines[0].items[0]).toMatchObject({ action: 'added', exists: false });
  });

  it('never carries a confirmation code or an email', async () => {
    const { id } = await bookings.create(tripId, dana, {
      type: 'hotel',
      title: 'Sakura',
      confirmationCode: 'SECRET1',
    } as never);
    await bookings.update(tripId, id, dana, { confirmationCode: 'SECRET2' } as never);

    const result = await updates.read(noa);
    expect(updatesSchema.parse(result)).toEqual(result);
    expect(result.lines[0].items).toEqual([
      expect.objectContaining({ entityType: 'booking', action: 'added', title: 'Sakura' }),
    ]);
    expect(JSON.stringify(result)).not.toMatch(/SECRET|@test\.local/);
  });

  it('previews a move from one clock to the other', async () => {
    const { id } = await events.create(tripId, dana, plan('Museum') as never);
    await prisma.change.updateMany({
      where: { tripId, entityId: id },
      data: { createdAt: new Date(Date.now() - 3 * 60 * 60_000) },
    });
    await events.update(tripId, id, dana, { startsAt: '2027-01-02T09:00:00.000Z' } as never, false);
    const [line] = (await updates.read(noa)).lines;
    expect(line.items[0].facts).toEqual([
      {
        field: 'start',
        before: { date: '2027-01-02', time: '19:00' },
        after: { date: '2027-01-02', time: '18:00' },
      },
    ]);
  });

  it('tells a newcomer nothing from before they came', async () => {
    await events.create(tripId, dana, plan('Before') as never);
    await prisma.membership.updateMany({
      where: { tripId, userId: noa },
      data: { joinedAt: new Date() },
    });
    expect((await updates.read(noa)).lines).toEqual([]);
  });

  it('still opens when a trip is deleted while it loads', async () => {
    await events.create(tripId, dana, plan('Museum') as never);
    const start = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(prisma, '$transaction').mockImplementationOnce((async (...args: unknown[]) => {
      await prisma.trip.delete({ where: { id: tripId } });
      return start(...args);
    }) as never);
    expect(await updates.read(noa)).toEqual({ waiting: [], lines: [] });
  });
});
