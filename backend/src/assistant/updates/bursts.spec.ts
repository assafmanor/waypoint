import { describe, expect, it } from 'vitest';
import type { ChangeAction, EntityType } from '@waypoint/shared';
import type { Row } from '../../sync/trip-rows';
import { toLines, type LoggedChange, type TripFacts } from './bursts';

const NOW = Date.parse('2027-04-07T12:00:00Z');
const MINUTE = 60_000;
const wall = (at: unknown, date: unknown) => ({
  date: at ? (at as string).slice(0, 10) : (date as string),
  time: at ? (at as string).slice(11, 16) : null,
});
const facts: TripFacts = {
  nowMs: NOW,
  moments: (event) => ({
    start: wall(event.startsAt, event.date),
    end: wall(event.endsAt, event.endDate ?? event.date),
  }),
  exists: () => true,
  memberName: (id) => `name of ${id}`,
  due: (task) => wall(task.dueAt, ''),
  nameOf: (type, id) => `${type} ${id}`,
};

let seq = 0;
/** A logged change, `minutesAgo` before now. */
function change(
  minutesAgo: number,
  [entityType, entityId, action]: [EntityType, string, ChangeAction],
  before: Row | null,
  after: Row | null,
  extra: Partial<LoggedChange> = {},
): LoggedChange {
  return {
    id: `c${(seq += 1)}`,
    actorUserId: 'noa',
    entityType,
    entityId,
    action,
    before,
    after,
    createdAt: new Date(NOW - minutesAgo * MINUTE),
    requestId: null,
    ...extra,
  };
}
const event = (startsAt: string, extra: Row = {}): Row => ({
  title: 'Sakura',
  date: startsAt.slice(0, 10),
  startsAt,
  kind: 'soft',
  status: 'planned',
  ...extra,
});
const added = (minutesAgo: number, id: string, type: EntityType = 'booking', extra: Row = {}) =>
  change(minutesAgo, [type, id, 'create'], null, { title: id, type: 'hotel', ...extra });
const FAR = '2027-05-01';

describe('joining changes into lines (ADR-0245)', () => {
  it('tells 20 edits of one item once, first value to last', () => {
    const edits = Array.from({ length: 20 }, (_, i) =>
      change(
        40 - i,
        ['event', 'e1', 'move'],
        event(`${FAR}T15:${10 + i}:00Z`),
        event(`${FAR}T15:${11 + i}:00.000Z`),
      ),
    );
    const lines = toLines(edits, facts);
    expect(lines).toHaveLength(1);
    expect(lines[0].items).toEqual([
      expect.objectContaining({
        action: 'moved',
        moved: {
          edge: 'start',
          from: { date: FAR, time: '15:10' },
          to: { date: FAR, time: '15:30' },
        },
      }),
    ]);
    expect(lines[0].at).toEqual(edits.at(-1)!.createdAt);
  });

  it('tells nothing when an item ended where it began, or was added and removed', () => {
    const [a, b] = [event(`${FAR}T15:00:00Z`), event(`${FAR}T18:00:00Z`)];
    expect(
      toLines(
        [
          change(9, ['event', 'e1', 'update'], a, b),
          change(8, ['event', 'e1', 'update'], b, { ...a, startsAt: `${FAR}T15:00:00.000Z` }),
          added(7, 't1', 'task'),
          change(6, ['task', 't1', 'delete'], { title: 't1' }, null),
        ],
        facts,
      ),
    ).toEqual([]);
  });

  it('counts 20 new bookings on one line', () => {
    const lines = toLines(
      Array.from({ length: 20 }, (_, i) => added(30 - i, `b${i}`)),
      facts,
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].items).toHaveLength(20);
    expect(lines[0].counts).toEqual([
      { entityType: 'booking', bookingType: 'hotel', action: 'added', count: 20 },
    ]);
  });

  it('starts a new line after an hour without changes, and one per person', () => {
    const lines = toLines(
      [
        added(200, 'a'),
        added(141, 'b'),
        added(80, 'c'),
        { ...added(79, 'd'), actorUserId: 'dana' },
      ],
      facts,
    );
    expect(lines.map((line) => line.items.map((item) => item.entityId))).toEqual([
      ['d'],
      ['c'],
      ['a', 'b'],
    ]);
  });

  it("counts a booking and its event as one, with the event's times", () => {
    const [line] = toLines(
      [
        added(5, 'b1'),
        added(5, 'e1', 'event', event(`${FAR}T15:00:00Z`, { bookingId: 'b1', kind: 'hard' })),
      ],
      facts,
    );
    expect(line.items).toEqual([
      expect.objectContaining({
        entityType: 'booking',
        action: 'added',
        start: { date: FAR, time: '15:00' },
      }),
    ]);
  });

  it('gives a booking cancelled or moved within 48 hours its own line', () => {
    const tomorrow = event('2027-04-08T07:15:00Z', { bookingId: 'b1', kind: 'hard', title: 'LY' });
    const later = event(`${FAR}T07:15:00Z`, { kind: 'hard' });
    const lines = toLines(
      [
        added(30, 'x1', 'task'),
        change(20, ['event', 'e1', 'delete'], tomorrow, null),
        change(20, ['booking', 'b1', 'delete'], { title: 'LY', type: 'flight' }, null),
        change(15, ['event', 'e2', 'delete'], later, null),
      ],
      facts,
    );
    expect(lines.map((line) => line.items.map((i) => [i.entityId, i.action]))).toEqual([
      [
        ['x1', 'added'],
        ['e2', 'cancelled'],
      ],
      [['b1', 'cancelled']],
    ]);
  });

  it('keeps an assistant request whole, beside what the person did by hand', () => {
    const tomorrow = event('2027-04-08T07:15:00Z', { kind: 'hard' });
    const moved = event('2027-04-08T09:15:00Z', { kind: 'hard' });
    const lines = toLines(
      [
        added(5, 'a'),
        { ...added(4, 'b', 'task'), requestId: 'r1' },
        change(4, ['event', 'e1', 'move'], tomorrow, moved, { requestId: 'r1' }),
        added(3, 'c'),
      ],
      facts,
    );
    expect(lines.map((line) => [line.requestId, line.items.length])).toEqual([
      [null, 2],
      ['r1', 2],
    ]);
  });

  it('leaves out sweeps, reordering, note text, and a place that came with a plan', () => {
    const e = event(`${FAR}T15:00:00Z`);
    const lines = toLines(
      [
        change(9, ['place', 'p0', 'delete'], { name: 'old' }, { swept: true }),
        change(9, ['event', 'e1', 'update'], { ...e, sortOrder: 1 }, { ...e, sortOrder: 2 }),
        change(9, ['note', 'n1', 'update'], { body: 'a' }, { body: 'b' }),
        added(8, 'p1', 'place'),
        added(8, 'e2', 'event', e),
      ],
      facts,
    );
    expect(lines.flatMap((line) => line.items.map((item) => item.entityId))).toEqual(['e2']);
  });

  it('names who joined', () => {
    const [line] = toLines(
      [change(5, ['membership', 'm1', 'create'], null, { userId: 'omer', role: 'peer' })],
      facts,
    );
    expect(line.items[0]).toMatchObject({ action: 'joined', title: 'name of omer' });
  });

  it('previews an edit by what changed, and never the value of a code or a text', () => {
    const was = {
      type: 'hotel',
      title: 'Sakura',
      confirmationCode: 'A1',
      provider: 'X',
      details: {},
    };
    const is = {
      ...was,
      confirmationCode: 'B2',
      provider: 'Y',
      placeId: 'p1',
      details: { wifi: 'w' },
    };
    const [line] = toLines([change(5, ['booking', 'b1', 'update'], was, is)], facts);
    expect(line.items[0].facts).toEqual([
      { field: 'provider', before: 'X', after: 'Y' },
      { field: 'place', before: null, after: 'place p1' },
      { field: 'confirmationCode', before: null, after: null },
      { field: 'other', before: null, after: null },
    ]);
  });

  it('previews what is not an edit by what the item is, or was', () => {
    const task = {
      title: 'Tickets',
      body: 'the code is 1234',
      assigneeUserId: 'noa',
      eventId: 'e1',
      status: 'open',
    };
    const about = [
      { field: 'assignee', before: null, after: 'name of noa' },
      { field: 'about', before: null, after: 'event e1' },
    ];
    const factsFor = (action: ChangeAction, before: Row | null, after: Row | null) =>
      toLines([change(5, ['task', 't1', action], before, after)], facts)[0].items[0].facts;
    expect(factsFor('create', null, task)).toEqual(about);
    expect(factsFor('delete', task, null)).toEqual(about);
    expect(factsFor('update', task, { ...task, status: 'done' })).toEqual(about);
  });
});
