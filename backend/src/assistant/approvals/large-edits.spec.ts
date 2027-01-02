import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { ApprovalView, PlaceResult } from '@waypoint/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module';
import { ASSISTANT_ACCESS } from '../../common/env';
import { EventsService } from '../../events/events.service';
import { DestinationsService } from '../../places/destinations.service';
import { GooglePlacesClient } from '../../places/google-places.client';
import { PrismaService } from '../../prisma/prisma.service';
import { runAsAssistant } from '../assistant-context';
import type { AssistantCaller } from '../assistant-tool';
import { ListToolsService } from '../write/list-tools.service';
import { PlanToolsService } from '../write/plan-tools.service';
import { ApprovalsService } from './approvals.service';
import { LargeEditsService } from './large-edits.service';

// Not the person the other specs use: they count what waits for that one.
const USER = 'u-dana';
const TOKYO = { lat: 35.68, lng: 139.76 };
const museum: PlaceResult = {
  googlePlaceId: 'g-museum',
  primaryText: 'Sumida Museum',
  secondaryText: 'Sumida, Tokyo',
  ...TOKYO,
};

interface Answer extends Record<string, unknown> {
  saved?: { id: string }[];
  approvalId?: string;
  notReady?: { problem: string }[];
}

describe('large edits of flexible plans (ADR-0245)', () => {
  let app: INestApplicationContext;
  let prisma: PrismaService;
  let approvals: ApprovalsService;
  let tripId: string;
  let caller: AssistantCaller;
  const textSearch = vi.fn<(input: string) => Promise<PlaceResult[]>>();

  beforeAll(async () => {
    app = await NestFactory.createApplicationContext(AppModule, { logger: false });
    prisma = app.get(PrismaService);
    approvals = app.get(ApprovalsService);
    vi.spyOn(app.get(GooglePlacesClient), 'textSearch').mockImplementation(textSearch);
    vi.spyOn(app.get(DestinationsService), 'extent').mockResolvedValue({
      isCountry: false,
      bounds: { south: 35.5, west: 139.5, north: 35.9, east: 139.9 },
    });
  });
  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'plans');
    textSearch.mockReset().mockResolvedValue([]);
    const trip = await prisma.trip.create({
      data: {
        name: 'Large edits',
        destination: 'Tokyo',
        destinationLat: TOKYO.lat,
        destinationLng: TOKYO.lng,
        destinationGooglePlaceId: 'g-tokyo',
        timezone: 'Asia/Tokyo',
        startDate: new Date('2099-04-01'),
        endDate: new Date('2099-04-10'),
        createdAt: new Date('2026-01-01'),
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
    vi.useRealTimers();
    await prisma.trip.deleteMany({ where: { id: tripId } });
    await prisma.assistantConnection.deleteMany({ where: { id: caller.connectionId } });
  });

  async function call(name: string, input: Record<string, unknown>): Promise<Answer> {
    const tools = [...app.get(PlanToolsService).tools(), ...app.get(ListToolsService).tools()];
    const tool = tools.find((t) => t.name === name)!;
    const { connectionId, assistantName, userId } = caller;
    const context = { connectionId, assistantName, userId, requestId: randomUUID(), tool: name };
    return runAsAssistant(context, () =>
      app.get(LargeEditsService).run(tool, caller, tool.input.parse(input)),
    );
  }
  const plans = (count: number, more: object = {}) => ({
    plans: Array.from({ length: count }, (_, i) => ({
      title: `Plan ${i}`,
      date: '2099-04-02',
      startTime: `1${i}:00`,
      ...more,
    })),
  });
  const eventCount = () => prisma.event.count({ where: { tripId } });
  const waiting = async (answer: Answer): Promise<ApprovalView> => {
    expect(answer.approvalId, JSON.stringify(answer)).toBeTruthy();
    return approvals.read(USER, answer.approvalId!);
  };
  const yes = (view: ApprovalView) => approvals.approve(USER, view.id, 'page');

  it('saves a small edit at once, and holds one item more', async () => {
    expect((await call('add_plans', plans(5))).saved).toHaveLength(5);
    const view = await waiting(await call('add_plans', plans(1)));
    expect(view.status).toBe('pending');
    expect(await eventCount()).toBe(5);
  });

  it('holds many small calls, also when they are sent together', async () => {
    const answers = await Promise.all(Array.from({ length: 8 }, () => call('add_plans', plans(1))));
    expect(answers.filter(({ saved }) => saved)).toHaveLength(5);
    expect(await eventCount()).toBe(5);
  });

  it('counts afresh after a while', async () => {
    await call('add_plans', plans(5));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60 * 1000 });
    expect((await call('add_plans', plans(5))).saved).toHaveLength(5);
  });

  it('lets a trip nobody else is in yet be filled on its first day', async () => {
    await prisma.trip.update({ where: { id: tripId }, data: { createdAt: new Date() } });
    expect((await call('add_plans', plans(9))).saved).toHaveLength(9);
    await prisma.membership.create({ data: { tripId, userId: 'u-assaf', role: 'peer' } });
    expect((await waiting(await call('add_plans', plans(1)))).status).toBe('pending');
  });

  it('shows what it will do, then does exactly that as one request', async () => {
    textSearch.mockResolvedValue([museum]);
    const added = await call('add_plans', plans(3));
    const [first] = added.saved!;
    const input = {
      changes: [
        { eventId: first.id, date: '2099-04-03', status: 'skipped', category: 'food' },
        { eventId: added.saved![1].id, place: { name: 'Sumida Museum' } },
        { eventId: added.saved![2].id, title: 'Renamed' },
      ],
    };
    const view = await waiting(await call('change_plans', input));
    expect(await prisma.place.count({ where: { tripId } })).toBe(0);
    const fields = (i: number) => view.items[i].fields.map(({ field, after }) => [field, after]);
    expect(fields(0)).toEqual([
      ['status', 'skipped'],
      ['startsAt', '2099-04-03T01:00:00.000Z'],
      ['category', 'food'],
    ]);
    expect(fields(1)).toEqual([['placeId', 'Sumida Museum, Sumida, Tokyo']]);
    expect(fields(2)).toEqual([['title', 'Renamed']]);

    const lookups = textSearch.mock.calls.length;
    expect((await yes(view)).status).toBe('approved');
    expect(textSearch).toHaveBeenCalledTimes(lookups);
    const row = await prisma.event.findUniqueOrThrow({ where: { id: first.id } });
    expect(row).toMatchObject({ status: 'skipped', category: 'food', kind: 'soft' });
    expect(row.startsAt?.toISOString()).toBe('2099-04-03T01:00:00.000Z');
    const moved = await prisma.event.findUniqueOrThrow({
      where: { id: added.saved![1].id },
      include: { place: true },
    });
    expect(moved.place?.googlePlaceId).toBe('g-museum');
    const requests = await prisma.assistantRequest.findMany({ where: { tripId } });
    expect(requests.map(({ tool }) => tool).sort()).toEqual(['add_plans', 'change_plans']);

    await yes(view); // a second tap
    expect(await prisma.assistantRequest.count({ where: { tripId } })).toBe(2);
  });

  it('lets small edits go on after a yes', async () => {
    await yes(await waiting(await call('add_plans', plans(9))));
    expect(await eventCount()).toBe(9);
    expect((await call('add_plans', plans(1))).saved).toHaveLength(1);
  });

  it('holds ideas, tasks and notes, and does them all on a yes', async () => {
    const { saved } = await call('add_ideas', { ideas: [{ title: 'Onsen' }] });
    const [idea] = saved!;
    const task = (await call('add_tasks', { tasks: [{ title: 'Pack' }] })).saved![0];
    const note = (await call('add_notes', { notes: [{ text: 'Cash' }] })).saved![0];
    await call('add_ideas', { ideas: [{ title: 'a' }, { title: 'b' }] });

    const views = [
      await waiting(await call('change_idea_day', { ideaId: idea.id, day: '2099-04-05' })),
      await waiting(
        await call('change_tasks', {
          changes: [{ taskId: task.id, dueDate: '2099-04-01', important: true, done: true }],
        }),
      ),
      await waiting(await call('change_note', { noteId: note.id, text: 'Cash only' })),
      await waiting(await call('add_ideas', { ideas: [{ title: 'New', day: '2099-04-06' }] })),
      await waiting(
        await call('add_tasks', {
          tasks: [{ title: 'Bring towels', ideaId: idea.id, forMe: true }],
        }),
      ),
      await waiting(await call('add_notes', { notes: [{ text: 'Closed', ideaId: idea.id }] })),
    ];
    const shown = views.map(({ items }) =>
      items[0].fields.map(({ field, after }) => [field, after]),
    );
    expect(shown).toEqual([
      [['date', '2099-04-05']],
      [
        ['status', 'done'],
        ['dueAt', '2099-04-01'],
        ['important', 'yes'],
      ],
      [['body', 'Cash only']],
      [['date', '2099-04-06']],
      [
        ['host', 'Onsen'],
        ['assignee', 'me'],
      ],
      [
        ['body', 'Closed'],
        ['host', 'Onsen'],
      ],
    ]);
    for (const view of views) expect((await yes(view)).status).toBe('approved');
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'done',
      important: true,
    });
    expect(await prisma.note.count({ where: { tripId, maybeItemId: idea.id } })).toBe(1);
    expect(await prisma.maybeItem.count({ where: { tripId } })).toBe(4);
  });

  it('schedules a held idea with its notes', async () => {
    const [idea] = (await call('add_ideas', { ideas: [{ title: 'Onsen' }] })).saved!;
    await call('add_notes', { notes: [{ text: 'Towels', ideaId: idea.id }] });
    const { plans: others } = plans(5);
    const view = await waiting(
      await call('add_plans', { plans: [{ ideaId: idea.id, date: '2099-04-04' }, ...others] }),
    );
    expect(view.items[0].title).toBe('Onsen');
    await yes(view);
    const note = await prisma.note.findFirstOrThrow({ where: { tripId } });
    expect(note.eventId).toBeTruthy();
  });

  it('asks nothing while one item is unclear', async () => {
    const two = [museum, { ...museum, googlePlaceId: 'g-2', primaryText: 'Sumida Museum Annex' }];
    textSearch.mockResolvedValue(two);
    const answer = await call('add_plans', plans(6, { place: { name: 'Sumida' } }));
    expect(answer.notReady).toHaveLength(6);
    expect(await prisma.pendingApproval.count({ where: { tripId } })).toBe(0);
    expect(await eventCount()).toBe(0);
  });

  it('leaves out what would stay the same, and asks nothing when that is all of it', async () => {
    const { saved } = await call('add_plans', plans(5));
    const same = { eventId: saved![0].id, title: 'Plan 0' };
    const view = await waiting(
      await call('change_plans', { changes: [same, { eventId: saved![1].id, title: 'Other' }] }),
    );
    expect(view.items.map(({ entityId }) => entityId)).toEqual([saved![1].id]);
    expect((await call('change_plans', { changes: [same] })).problem).toBe('Nothing would change.');
  });

  it('is outdated once somebody edits one of its plans', async () => {
    const { saved } = await call('add_plans', plans(5));
    const changes = saved!.map(({ id }) => ({ eventId: id, date: '2099-04-07' }));
    const view = await waiting(await call('change_plans', { changes }));
    await prisma.event.update({ where: { id: saved![0].id }, data: { title: 'By hand' } });
    expect((await yes(view)).status).toBe('stale');
    expect(await prisma.event.count({ where: { tripId, date: new Date('2099-04-07') } })).toBe(0);
  });

  it('never lets a yes reach a plan that became a booking', async () => {
    const { saved } = await call('add_plans', plans(5));
    const changes = saved!.map(({ id }) => ({ eventId: id, date: '2099-04-07' }));
    const view = await waiting(await call('change_plans', { changes }));
    // Keeps its version, so only the rules at the time of the yes can tell.
    const { updatedAt } = await prisma.event.findUniqueOrThrow({ where: { id: saved![0].id } });
    await prisma.event.update({
      where: { id: saved![0].id },
      data: { kind: 'hard', updatedAt },
    });
    const answered = await yes(view);
    expect(await prisma.event.findUniqueOrThrow({ where: { id: saved![0].id } })).toMatchObject({
      date: new Date('2099-04-02'),
    });
    expect(answered.status).toBe('not_saved');
    expect(answered.items.map((item) => item.saved)).toEqual([false, true, true, true, true]);
  });

  it('gives new items the ids the person was shown', async () => {
    const view = await waiting(await call('add_plans', plans(6)));
    await yes(view);
    const events = await prisma.event.findMany({ where: { tripId }, select: { id: true } });
    expect(events.map(({ id }) => id).sort()).toEqual(
      view.items.map(({ entityId }) => entityId).sort(),
    );
  });

  it('tells what was saved when a restart cut the run short', async () => {
    const view = await waiting(await call('add_plans', plans(6)));
    const events = app.get(EventsService);
    const create = events.create.bind(events);
    let saved = 0;
    let cut!: () => void;
    const reached = new Promise<void>((resolve) => (cut = resolve));
    const spy = vi.spyOn(events, 'create').mockImplementation(async (...args) => {
      if (saved === 2) {
        cut();
        return new Promise(() => undefined); // the process that ran this is gone
      }
      saved += 1;
      return create(...args);
    });
    void yes(view);
    await reached;
    spy.mockRestore();
    expect((await approvals.read(USER, view.id)).status).toBe('saving');

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3 * 60 * 1000 });
    const late = await approvals.read(USER, view.id);
    expect(late.status).toBe('not_saved');
    expect(late.items.map((item) => item.saved)).toEqual([true, true, false, false, false, false]);
  });

  it('asks again when nothing could be saved', async () => {
    const view = await waiting(await call('add_plans', plans(6)));
    const spy = vi.spyOn(app.get(EventsService), 'create').mockRejectedValue(new Error('down'));
    await expect(yes(view)).rejects.toThrow();
    spy.mockRestore();
    expect((await approvals.read(USER, view.id)).status).toBe('pending');
    expect((await yes(view)).status).toBe('approved');
    expect(await eventCount()).toBe(6);
  });
});
