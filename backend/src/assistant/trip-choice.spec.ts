import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../prisma/prisma.service';
import { assistantTrips, chooseTrip, type AssistantTrip } from './trip-choice';

const trip = (id: string, over: Partial<AssistantTrip> = {}): AssistantTrip => ({
  id,
  name: id,
  destination: '',
  startDate: '2027-04-10',
  endDate: '2027-04-20',
  timezone: 'UTC',
  ...over,
});
const NOW = new Date('2027-04-12T12:00:00Z');
const later = { startDate: '2027-06-01', endDate: '2027-06-05' };
const past = { startDate: '2026-01-01', endDate: '2026-01-05' };
const chosen = (id: string) => ({ kind: 'chosen', trip: { id } });
const ask = (reason: string, ...ids: string[]) => ({
  kind: 'ask',
  reason,
  trips: ids.map((id) => ({ id })),
});

describe('chooseTrip', () => {
  it('takes a named trip over the one happening now', () => {
    const trips = [trip('now'), trip('t2', { name: 'יפן ׳27', destination: 'Tokyo', ...later })];
    for (const named of ['t2', 'יפן 27', 'יפן', 'tokyo']) {
      expect(chooseTrip(trips, named, NOW)).toMatchObject(chosen('t2'));
    }
  });

  it('takes an exact name over a longer one that contains it, and asks about a tie', () => {
    const trips = [
      trip('a', { name: 'Japan' }),
      trip('b', { name: 'Japan again' }),
      trip('c', { name: 'Japan at last' }),
    ];
    expect(chooseTrip(trips, 'japan', NOW)).toMatchObject(chosen('a'));
    expect(chooseTrip(trips.slice(1), 'japan', NOW)).toMatchObject(ask('several', 'b', 'c'));
  });

  it('asks, and does not fall back, when the name matches nothing', () => {
    expect(chooseTrip([trip('now')], 'Iceland', NOW)).toMatchObject(ask('no-match', 'now'));
    expect(chooseTrip([trip('now')], '"', NOW)).toMatchObject(ask('no-match', 'now'));
  });

  it('takes the trip happening today, then the only upcoming one', () => {
    const upcoming = trip('upcoming', later);
    expect(chooseTrip([trip('now'), upcoming], undefined, NOW)).toMatchObject(chosen('now'));
    expect(chooseTrip([trip('past', past), upcoming], ' ', NOW)).toMatchObject(chosen('upcoming'));
  });

  it('asks when two fit, or when every trip is over', () => {
    expect(chooseTrip([trip('a'), trip('b')], undefined, NOW)).toMatchObject(
      ask('several', 'a', 'b'),
    );
    expect(chooseTrip([trip('a', later), trip('b', later)], undefined, NOW)).toMatchObject(
      ask('several', 'a', 'b'),
    );
    expect(chooseTrip([trip('old', past)], undefined, NOW)).toMatchObject(
      ask('none-current', 'old'),
    );
    expect(chooseTrip([], undefined, NOW)).toEqual({ kind: 'no-trips' });
  });

  it("reads today in each trip's own timezone", () => {
    const lastDay = { startDate: '2027-04-10', endDate: '2027-04-12' };
    const at = new Date('2027-04-12T20:00:00Z'); // already the 13th in Tokyo
    const tokyo = trip('tokyo', { ...lastDay, timezone: 'Asia/Tokyo' });
    const lisbon = trip('lisbon', { ...lastDay, timezone: 'Europe/Lisbon' });
    expect(chooseTrip([tokyo, lisbon], undefined, at)).toMatchObject(chosen('lisbon'));
  });
});

// Against the seeded dev Postgres: the filter is the query.
describe('assistantTrips', () => {
  const prisma = new PrismaService();
  const USER = 'u-assaf';
  const ids: string[] = [];

  const create = async (name: string, member: string, assistantsAllowed = true) => {
    const { id } = await prisma.trip.create({
      data: {
        name,
        destination: 'Testland',
        startDate: new Date('2027-01-01'),
        endDate: new Date('2027-01-07'),
        createdBy: member,
        updatedBy: member,
        assistantsAllowed,
        memberships: { create: { userId: member } },
      },
    });
    ids.push(id);
    return id;
  };
  let mine: string, second: string, off: string, foreign: string;

  beforeEach(async () => {
    mine = await create('Mine', USER);
    second = await create('Second', USER);
    off = await create('Off', USER, false);
    foreign = await create('Foreign', 'u-noam');
  });
  afterEach(() => prisma.trip.deleteMany({ where: { id: { in: ids.splice(0) } } }));
  afterAll(() => prisma.$disconnect());

  const seen = async (scope: { allTrips: boolean; tripIds: string[] }) =>
    (await assistantTrips(prisma, { userId: USER, ...scope }))
      .map((t) => t.id)
      .filter((id) => ids.includes(id))
      .sort();

  it('leaves out trips of other people and trips whose admin turned assistants off', async () => {
    expect(await seen({ allTrips: true, tripIds: [] })).toEqual([mine, second].sort());
  });

  it('keeps to the chosen trips, and choosing one adds no access to it', async () => {
    expect(await seen({ allTrips: false, tripIds: [mine, off, foreign] })).toEqual([mine]);
    expect(await seen({ allTrips: false, tripIds: [] })).toEqual([]);
  });
});
