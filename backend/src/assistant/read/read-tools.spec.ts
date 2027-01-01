import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AssistantCaller } from '../assistant-tool';
import { CARD_DATA } from '../assistant-tool';
import type { MapPicture } from '../cards/map-picture';
import { AssistantReadTools } from './read-tools';

vi.mock('../../map/planet', () => ({
  livePlanetBuild: () => null,
  resolveLivePlanetBuild: async () => null,
}));

// Integration tests against the seeded dev Postgres. "Today" is 12 April 2031 in Tokyo.
const USER = 'u-assaf';
const FRIEND = 'u-dana';
const NOW = new Date('2031-04-12T03:00:00Z');

const CODE = 'QWXYZP'; // letters only, so no pattern can catch it: only knowing it can
const OLD_CODE = 'HJKLMN';
const WIFI = 'correct horse battery';
const NETWORK = 'SakuraGuest';
const ROOM = '1408B';
const SECRETS = [CODE, OLD_CODE, WIFI, NETWORK, ROOM, 'TR7788123', 'dana@example.com'];

describe('assistant read tools (ADR-0245)', () => {
  const prisma = new PrismaService();
  const tools = new AssistantReadTools(prisma);
  let tripId: string;
  const trips: string[] = [];

  const caller = (over: Partial<AssistantCaller> = {}): AssistantCaller => ({
    connectionId: 'c',
    assistantName: 'Testbot',
    userId: USER,
    permissions: ['read'],
    allTrips: false,
    tripIds: trips,
    secretsAllowed: false,
    documentNamesAllowed: true,
    ...over,
  });
  const run = async (name: string, input: Record<string, unknown> = {}, who = caller()) => {
    const tool = tools.tools().find((t) => t.name === name)!;
    // Through JSON, as the assistant gets it.
    return JSON.parse(JSON.stringify(await tool.run(who, tool.input.parse(input))));
  };

  const createTrip = async (data: Partial<Prisma.TripUncheckedCreateInput> = {}) => {
    const trip = await prisma.trip.create({
      data: {
        name: 'Japan 31',
        destination: 'Tokyo',
        startDate: new Date('2031-04-10'),
        endDate: new Date('2031-04-14'),
        timezone: 'Asia/Tokyo',
        createdBy: USER,
        updatedBy: USER,
        memberships: { create: [{ userId: USER, role: 'admin' }, { userId: FRIEND }] },
        ...data,
      },
    });
    trips.push(trip.id);
    return trip.id;
  };

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    tripId = await createTrip();
    const by = { tripId, updatedBy: USER };
    const own = { ...by, createdBy: USER };
    await prisma.place.createMany({
      data: [
        { id: `${tripId}-tlv`, ...by, name: 'Ben Gurion Airport', timezone: 'Asia/Jerusalem' },
        { id: `${tripId}-nrt`, ...by, name: 'Narita Airport', timezone: 'Asia/Tokyo' },
        {
          id: `${tripId}-inn`,
          ...by,
          name: 'Sakura Inn',
          lat: 35.7,
          lng: 139.7,
          address: '1-2-3 Ueno, Tokyo',
          timezone: 'Asia/Tokyo',
        },
      ],
    });
    await prisma.booking.createMany({
      data: [
        {
          id: `${tripId}-flight`,
          ...by,
          type: 'flight',
          title: 'TLV → NRT',
          confirmationCode: CODE,
          flightNumber: 'LY91',
          fromPlaceId: `${tripId}-tlv`,
          toPlaceId: `${tripId}-nrt`,
        },
        {
          id: `${tripId}-hotel`,
          ...by,
          type: 'hotel',
          title: `Sakura Inn ${CODE}`,
          placeId: `${tripId}-inn`,
          details: { wifi: { network: NETWORK, password: WIFI }, room: ROOM, internal: 'x' },
        },
        { id: `${tripId}-loose`, ...by, type: 'activity', title: 'teamLab tickets' },
      ],
    });
    await prisma.event.createMany({
      data: [
        {
          id: `${tripId}-fly`,
          ...by,
          date: new Date('2031-04-10'),
          title: 'Flight to Japan',
          kind: 'hard',
          startsAt: '2031-04-10T09:00:00Z',
          endsAt: '2031-04-10T21:00:00Z',
          bookingId: `${tripId}-flight`,
        },
        {
          id: `${tripId}-stay`,
          ...by,
          date: new Date('2031-04-11'),
          endDate: new Date('2031-04-14'),
          title: 'Sakura Inn',
          kind: 'hard',
          startsAt: '2031-04-11T06:00:00Z',
          bookingId: `${tripId}-hotel`,
        },
        {
          id: `${tripId}-ramen`,
          ...by,
          date: new Date('2031-04-12'),
          title: 'Ramen',
          kind: 'soft',
          startsAt: '2031-04-12T10:00:00Z',
        },
        { id: `${tripId}-walk`, ...by, date: new Date('2031-04-12'), title: 'Walk', kind: 'soft' },
      ],
    });
    await prisma.document.create({
      data: {
        id: `${tripId}-passport`,
        ...by,
        type: 'passport',
        title: 'Passport of Dana',
        fileRef: 'secret-ref',
        mimeType: 'image/png',
        sizeBytes: 1,
      },
    });
    await prisma.note.createMany({
      data: [
        { ...own, title: 'Door', body: `Ask at the desk. Code ${CODE}`, eventId: `${tripId}-stay` },
        { ...own, title: 'Money', body: `Write to dana@example.com, ref TR7788123` },
        { ...own, body: 'Number 12345678 expires in May', documentId: `${tripId}-passport` },
      ],
    });
    await prisma.task.createMany({
      data: [
        {
          ...own,
          title: 'Buy train passes',
          dueAt: '2031-04-12T14:59:00Z',
          assigneeUserId: FRIEND,
        },
        {
          ...own,
          id: `${tripId}-renew`,
          title: 'Renew it',
          documentId: `${tripId}-passport`,
        },
        {
          ...own,
          id: `${tripId}-renew-step`,
          title: 'Number 87654321',
          parentTaskId: `${tripId}-renew`,
        },
        { ...own, id: `${tripId}-pack`, title: 'Pack', status: 'done' },
      ],
    });
    await prisma.maybeItem.create({
      data: { ...own, title: 'Ghibli museum', targetDate: '2031-04-13' },
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    await prisma.trip.deleteMany({ where: { id: { in: trips.splice(0) } } });
  });
  afterAll(() => prisma.$disconnect());

  const ASKED: [string, Record<string, unknown>][] = [
    ['list_trips', {}],
    ['get_trip', {}],
    ['get_day', { date: '2031-04-10' }],
    ['get_day', { date: '2031-04-11' }],
    ['get_day', {}],
    ['search_trip', { query: 'a' }],
    ['search_trip', { query: 'code' }],
    ['list_bookings', {}],
    ['recent_changes', { days: 30 }],
    ['show_trip', {}],
    ['show_bookings', {}],
    ['show_map', {}],
    ['show_map', { date: '2031-04-12' }],
  ];

  it('never sends a secret, a document or an id of either, whatever is asked', async () => {
    const by = { tripId, actorUserId: USER };
    await prisma.change.createMany({
      data: [
        {
          ...by,
          entityType: 'booking',
          entityId: 'gone',
          action: 'delete',
          before: { title: `Old hotel ${OLD_CODE}`, confirmationCode: OLD_CODE },
        },
        { ...by, entityType: 'document', entityId: `${tripId}-passport`, action: 'create' },
      ],
    });
    for (const [name, input] of ASKED) {
      const answer = JSON.stringify(await run(name, input));
      for (const secret of [
        ...SECRETS,
        'assport',
        '12345678',
        'Renew it',
        '87654321',
        'internal',
      ]) {
        expect(answer, `${name} ${JSON.stringify(input)}`).not.toContain(secret);
      }
    }
  });

  it('does not confirm a guessed secret through search', async () => {
    for (const query of SECRETS) {
      expect(await run('search_trip', { query }), query).toMatchObject({ results: [] });
    }
  });

  it('shows codes only when the person AND a trip admin allowed them', async () => {
    const flight = async (secretsAllowed: boolean) =>
      (await run('list_bookings', { type: 'flight' }, caller({ secretsAllowed }))).bookings[0];
    const hidden = { hiddenFromAssistants: ['confirmationCode'] };
    expect(await flight(true)).toMatchObject(hidden);
    await prisma.trip.update({ where: { id: tripId }, data: { assistantSecretsAllowed: true } });
    expect(await flight(false)).toMatchObject(hidden);
    expect(await flight(true)).toMatchObject({ confirmationCode: CODE });
    const { bookings } = await run(
      'list_bookings',
      { type: 'hotel' },
      caller({ secretsAllowed: true }),
    );
    expect(bookings[0]).toMatchObject({ wifi: { network: NETWORK, password: WIFI }, room: ROOM });
  });

  it('reads nothing from a trip the connection may not see', async () => {
    await prisma.trip.update({ where: { id: tripId }, data: { assistantsAllowed: false } });
    for (const [name, input] of ASKED) {
      const answer = await run(name, { ...input, ...(name !== 'list_trips' && { trip: tripId }) });
      expect(Object.keys(answer), name).toEqual(['message']);
    }
  });

  it("answers today in the trip's zone, with each end of a flight on its own clock", async () => {
    const today = await run('get_day');
    expect(today).toMatchObject({
      trip: { id: tripId, name: 'Japan 31' },
      date: '2031-04-12',
      insideTrip: true,
      tasksDue: [{ title: 'Buy train passes', due: '2031-04-12', for: 'דנה' }],
    });
    expect(today.plans.map((p: { title: string }) => p.title)).toEqual([
      'Sakura Inn', // the stay it is in the middle of
      'Ramen',
      'Walk',
    ]);
    expect(today.plans[1]).toMatchObject({ start: '2031-04-12T19:00+09:00', fixed: false });

    const { plans } = await run('get_day', { date: '2031-04-10' });
    expect(plans[0]).toMatchObject({
      fixed: true,
      start: '2031-04-10T12:00+03:00',
      end: '2031-04-11T06:00+09:00',
      booking: { flightNumber: 'LY91', from: { name: 'Ben Gurion Airport' } },
    });
    expect(await run('get_day', { date: 'tomorrow' })).toMatchObject({
      date: '2031-04-13',
      ideasForThisDay: [{ title: 'Ghibli museum' }],
    });
  });

  it('shows the same facts as the tool an assistant reads with', async () => {
    for (const [show, read, link] of [
      ['show_trip', 'get_trip', `/?trip=${tripId}`],
      ['show_bookings', 'list_bookings', `/?trip=${tripId}&tab=index&focus=bookings`],
    ]) {
      const { openInTravelive, ...shown } = await run(show);
      expect(shown, show).toEqual(await run(read));
      expect(openInTravelive.endsWith(link), openInTravelive).toBe(true);
    }
  });

  it('maps a day in order and a trip by its days, and keeps the picture for the card', async () => {
    const place = { tripId, updatedBy: USER, timezone: 'Asia/Tokyo' };
    await prisma.place.create({
      data: { ...place, id: `${tripId}-bar`, name: 'Ramen Bar', lat: 35.66, lng: 139.7 },
    });
    await prisma.place.update({
      where: { id: `${tripId}-tlv` },
      data: { lat: 32.0055, lng: 34.8854 },
    });
    await prisma.event.update({
      where: { id: `${tripId}-ramen` },
      data: { placeId: `${tripId}-bar` },
    });
    const day = await run('show_map', { date: 'today' });
    expect(day).toMatchObject({
      date: '2031-04-12',
      stops: [
        { number: '1', title: 'Ramen', at: '2031-04-12T19:00+09:00', place: { name: 'Ramen Bar' } },
        {
          number: '2',
          title: 'Sakura Inn',
          edge: 'night',
          place: { address: '1-2-3 Ueno, Tokyo' },
        },
      ],
      openInTravelive: expect.stringContaining('tab=map&day=2031-04-12'),
    });

    const whole = await run('show_map');
    expect(whole.stops.map((s: { places: { name: string }[] }) => s.places[0].name)).toEqual([
      'Sakura Inn',
      'Ramen Bar',
    ]);
    expect(whole.stops[1].number).toBe('3');
    // One airport is half the world away, the other has no position.
    expect(whole.notOnMap).toEqual(['Ben Gurion Airport', 'Narita Airport']);

    const tool = tools.tools().find((t) => t.name === 'show_map')!;
    const answer = await tool.run(caller(), {});
    const { pins, ground } = (answer as { [CARD_DATA]: MapPicture })[CARD_DATA];
    expect(pins.map(({ label }) => label)).toEqual(
      whole.stops.map((s: { number: string }) => s.number),
    );
    expect(ground).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain('"pins"');
  });

  it("reads a deadline in the zone it was pinned to, not the trip's", async () => {
    await prisma.task.updateMany({
      where: { tripId, title: 'Buy train passes' },
      data: { dueHasTime: true, displayTimezone: 'Europe/Lisbon' },
    });
    expect((await run('get_trip')).openTasks[0].due).toBe('2031-04-12T15:59+01:00');
  });

  it('gives an overview with free days, loose bookings and open tasks', async () => {
    const trip = await run('get_trip');
    expect(
      trip.days.map((d: { date: string; plans: unknown[] }) => [d.date, d.plans.length]),
    ).toEqual([
      ['2031-04-10', 1],
      ['2031-04-11', 1],
      ['2031-04-12', 2],
      ['2031-04-13', 0],
      ['2031-04-14', 0],
    ]);
    expect(trip).toMatchObject({
      travellers: ['אסף', 'דנה'],
      bookingsWithoutDate: [{ title: 'teamLab tickets', scheduled: false }],
      openTasks: [{ title: 'Buy train passes' }],
      generalNotes: [{ title: 'Money' }],
    });
  });

  it('finds by every word, across titles, places and notes', async () => {
    const found = async (query: string) =>
      (await run('search_trip', { query })).results.map((r: { kind: string }) => r.kind);
    expect(await found('ueno inn')).toEqual(['plan', 'place']);
    const { results } = await run('search_trip', { query: 'narita' });
    expect(results.at(-1)).toMatchObject({ id: `${tripId}-nrt`, kind: 'place', mapPin: false });
    expect((await run('search_trip', { query: 'ueno' })).results.at(-1).mapPin).toBe(true);
    expect(await found('desk')).toEqual(['plan', 'note']);
    expect(await found('ramen ueno')).toEqual([]);
  });

  it('asks which trip when two fit', async () => {
    const other = await createTrip({ name: 'Work trip' });
    expect(await run('get_day')).toMatchObject({
      needsTrip: true,
      trips: expect.arrayContaining([
        { id: other, name: 'Work trip', startDate: '2031-04-10', endDate: '2031-04-14' },
      ]),
    });
    expect(await run('get_day', { trip: 'work' })).toMatchObject({ trip: { id: other } });
  });

  describe('recent_changes', () => {
    const log = (over: Partial<Prisma.ChangeUncheckedCreateInput>) =>
      prisma.change.create({
        data: {
          tripId,
          actorUserId: USER,
          entityType: 'event',
          entityId: `${tripId}-ramen`,
          action: 'update',
          createdAt: new Date(NOW.getTime() - 60_000),
          ...over,
        },
      });

    it('says who changed which fields, and through which assistant', async () => {
      const connection = await prisma.assistantConnection.create({
        data: {
          userId: FRIEND,
          clientId: 't',
          name: 'Claude',
          permissions: ['plans'],
          allTrips: true,
        },
      });
      const request = await prisma.assistantRequest.create({
        data: { connectionId: connection.id, tripId, tool: 'x' },
      });
      await log({ createdAt: new Date(NOW.getTime() - 4 * 86_400_000) }); // too old
      await log({ before: { title: 'Sushi' }, after: { title: 'Ramen' } });
      await log({
        before: { startsAt: '2031-04-12T09:00:00Z', endsAt: '2031-04-12T11:00:00.000Z' },
        after: { startsAt: '2031-04-12T10:00:00Z', endsAt: '2031-04-12T20:00:00+09:00' },
      });
      await log({ actorUserId: FRIEND, action: 'status', assistantRequestId: request.id });
      const { changes, more } = await run('recent_changes');
      await prisma.assistantConnection.delete({ where: { id: connection.id } });
      expect(more).toBe(false);
      expect(changes).toMatchObject([
        {
          action: 'changed',
          kind: 'event',
          title: 'Ramen',
          fields: ['status'],
          by: 'דנה',
          byThisPerson: false,
          throughAssistant: 'Claude',
        },
        { fields: ['time', 'title'], by: 'אסף', byThisPerson: true },
      ]);
      expect(changes[1]).not.toHaveProperty('throughAssistant');
      expect(JSON.stringify(changes)).not.toContain('Sushi');
    });

    it('reports a booking and its event as one item, added or deleted', async () => {
      const event = { entityId: `${tripId}-stay` };
      const booking = { entityType: 'booking', entityId: `${tripId}-hotel` };
      await log({ ...booking, action: 'create' });
      await log({ ...event, action: 'create' });
      await log({ ...booking, before: { gate: '1' }, after: { gate: '2' } });
      const old = { bookingId: 'old', title: 'Old hotel' };
      await log({ entityId: 'old-event', action: 'delete', before: old });
      await log({ ...booking, entityId: 'old', action: 'delete', before: { title: 'Old hotel' } });
      expect((await run('recent_changes')).changes).toMatchObject([
        { action: 'deleted', kind: 'booking', id: 'old', title: 'Old hotel' },
        { action: 'added', kind: 'booking', id: `${tripId}-hotel`, title: 'Sakura Inn' },
      ]);
    });

    it('leaves out documents and anything that was attached to one', async () => {
      await log({ entityType: 'document', entityId: `${tripId}-passport`, action: 'create' });
      const before = { title: 'Expires soon', documentId: `${tripId}-passport` };
      await log({ entityType: 'note', entityId: 'old-note', action: 'delete', before });
      await log({ entityType: 'note', entityId: 'old-note', after: { title: 'Expires soon' } });
      const step = { entityType: 'task', action: 'create' as const };
      await log({ ...step, entityId: `${tripId}-renew-step`, after: { title: 'Number' } });
      const orphan = { title: 'Number', parentTaskId: 'went-with-its-document' };
      await log({ ...step, entityId: 'gone-step', after: orphan });
      expect((await run('recent_changes')).changes).toEqual([]);

      const socks = { title: 'Socks', parentTaskId: `${tripId}-pack` };
      await log({ ...step, entityId: `${tripId}-pack-step`, after: socks });
      expect((await run('recent_changes')).changes).toMatchObject([{ title: 'Socks' }]);
    });
  });
});
