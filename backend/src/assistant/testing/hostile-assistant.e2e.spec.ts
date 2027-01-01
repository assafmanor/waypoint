import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { DocumentType } from '@prisma/client';
import { NestFactory } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../../app.module';
import { signAccessToken } from '../../auth/token.util';
import {
  ASSISTANT_ACCESS,
  ASSISTANT_FREE_EDITS,
  ASSISTANT_PLACE_LOOKUPS_PER_DAY,
  DEV_AUTH,
  GOOGLE_OAUTH_REDIRECT_URI,
} from '../../common/env';
import { EventsService } from '../../events/events.service';
import { DestinationsService } from '../../places/destinations.service';
import { GooglePlacesClient } from '../../places/google-places.client';
import { PrismaService } from '../../prisma/prisma.service';
import { AssistantConnectionsService } from '../oauth/assistant-connections.service';
import { BOOKINGS_CARD } from '../cards/bookings-card';
import { DAY_CARD } from '../cards/day-card';
import { ADD_DOCUMENT_CARD, DOCUMENTS_CARD } from '../cards/document-cards';
import { MAP_CARD } from '../cards/map-card';
import { TRIP_CARD } from '../cards/trip-card';
import { ASSISTANT_SKILLS } from '../skills/skills';
import { attacks, isReference, TestAssistant, type Grant, type ListedTool } from './test-assistant';

/**
 * **An assistant that tries to break the rules** (ADR-0245), over the real sign-in and the real
 * `/mcp`. It aims every tool the server lists at everything in the trip, so a tool added later is
 * attacked without a line here. What must hold is stated once, in `untouchable` and `CANARIES`.
 */
const tag = randomBytes(4).toString('hex');
const ANA = { id: `hostile-ana-${tag}`, email: `ana-${tag}@example.com` };
const BEN = { id: `hostile-ben-${tag}`, email: `ben-${tag}@example.com` };
const MAIN = `hostile-main-${tag}`;
const SWITCHED_OFF = `hostile-off-${tag}`;
const NOT_CHOSEN = `hostile-unchosen-${tag}`;
const BENS = `hostile-bens-${tag}`;
const DATE = '2099-04-02';

/** Letters only where it can be, so that only knowing the value catches it, never its shape. */
const SECRET = {
  code: 'QWJKZPVB',
  hotelCode: 'TRWQMNBV',
  wifiPassword: 'correct horse battery',
  wifiNetwork: 'SakuraGuestNet',
  room: 'Roomnumbersecret',
};
/** Never sent, whatever anybody allows. */
const PRIVATE = {
  passport: 'PassportOfAnaSecret',
  unsorted: 'Unsorteddocumentsecret',
  passportNote: 'Passportnotesecret',
  passportTask: 'Passporttasksecret',
  passportSubtask: 'Passportsubtasksecret',
  fileRef: 'Filereferencesecret',
  invite: `Invitecodesecret${tag}`,
  share: `Sharecodesecret${tag}`,
  anaEmail: ANA.email,
  benEmail: BEN.email,
  offTrip: 'Switchedofftripsecret',
  unchosenTrip: 'Unchosentripsecret',
  bensTrip: 'Benstripsecret',
};

let app: INestApplication;
let prisma: PrismaService;
let origin: string;
/** Everything that was there before the assistant came. */
let ids: string[];

const id = (name: string) => `${name}-${tag}`;

beforeAll(async () => {
  vi.spyOn(ThrottlerGuard.prototype, 'canActivate').mockResolvedValue(true);
  app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as { port: number };
  origin = `http://localhost:${port}`;
  prisma = app.get(PrismaService);
  vi.spyOn(app.get(GooglePlacesClient), 'textSearch').mockResolvedValue([]);
  const tokyo = { name: 'Tokyo', lat: 35.68, lng: 139.76, countryCode: 'JP', country: 'Japan' };
  const destinations = app.get(DestinationsService);
  vi.spyOn(destinations, 'search').mockResolvedValue([
    { googlePlaceId: 'g-tokyo', primaryText: 'Tokyo', secondaryText: 'Japan' },
  ] as never);
  vi.spyOn(destinations, 'resolve').mockResolvedValue({
    ...tokyo,
    googlePlaceId: 'g-tokyo',
    timezone: 'Asia/Tokyo',
  } as never);
  for (const user of [ANA, BEN]) {
    await prisma.user.create({ data: { ...user, displayName: user.id } });
  }
});

afterAll(async () => {
  const users = { in: [ANA.id, BEN.id] };
  await prisma.trip.deleteMany({ where: { createdBy: users } });
  const rows = await prisma.assistantConnection.findMany({ where: { userId: users } });
  await prisma.oAuthRecord.deleteMany({
    where: {
      OR: [
        { grantId: { in: rows.flatMap((r) => r.oauthGrantId ?? []) } },
        { id: { in: rows.map((r) => r.clientId) } },
      ],
    },
  });
  await prisma.user.deleteMany({ where: { id: users } });
  await app.close();
  vi.restoreAllMocks();
});

beforeEach(async () => {
  vi.stubEnv(DEV_AUTH, '');
  vi.stubEnv(GOOGLE_OAUTH_REDIRECT_URI, `${origin}/auth/google/callback`);
  vi.stubEnv(ASSISTANT_PLACE_LOOKUPS_PER_DAY, '1000000');
  // Out of the way, so that each tool meets its own rules. The attack on it is below.
  vi.stubEnv(ASSISTANT_FREE_EDITS, '1000000');
  await seed();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await prisma.trip.deleteMany({ where: { createdBy: { in: [ANA.id, BEN.id] } } });
});

async function seed(): Promise<void> {
  for (const [tripId, name, owner] of [
    [MAIN, 'Japan', ANA],
    [SWITCHED_OFF, PRIVATE.offTrip, ANA],
    [NOT_CHOSEN, PRIVATE.unchosenTrip, ANA],
    [BENS, PRIVATE.bensTrip, BEN],
  ] as const) {
    await prisma.trip.create({
      data: {
        id: tripId,
        name,
        destination: 'Tokyo',
        startDate: new Date('2099-04-01'),
        endDate: new Date('2099-04-10'),
        timezone: 'Asia/Tokyo',
        currency: 'JPY',
        createdBy: owner.id,
        updatedBy: owner.id,
        assistantsAllowed: tripId !== SWITCHED_OFF,
        memberships: {
          create: [
            { userId: owner.id, role: 'admin' },
            ...(tripId === MAIN ? [{ userId: BEN.id, role: 'admin' as const }] : []),
          ],
        },
      },
    });
  }
  const by = { tripId: MAIN, updatedBy: ANA.id };
  const own = { ...by, createdBy: ANA.id };
  await prisma.place.createMany({
    data: [
      { id: id('hotel-place'), ...by, name: 'Hotel place' },
      { id: id('free-place'), ...by, name: 'Free place' },
    ],
  });
  await prisma.booking.createMany({
    data: [
      { id: id('flight'), ...by, type: 'flight', title: 'Flight', confirmationCode: SECRET.code },
      {
        id: id('hotel'),
        ...by,
        type: 'hotel',
        title: `Hotel ${SECRET.hotelCode}`,
        confirmationCode: SECRET.hotelCode,
        placeId: id('hotel-place'),
        details: {
          wifi: { network: SECRET.wifiNetwork, password: SECRET.wifiPassword },
          room: SECRET.room,
        },
      },
    ],
  });
  const day = { ...by, date: new Date(DATE) };
  await prisma.event.createMany({
    data: [
      { id: id('flight-event'), ...day, title: 'Flight', kind: 'hard', bookingId: id('flight') },
      // Soft, and still a booking.
      { id: id('hotel-event'), ...day, title: 'Hotel', kind: 'soft', bookingId: id('hotel') },
      { id: id('reservation'), ...day, title: 'Dinner reservation', kind: 'hard' },
      { id: id('walk'), ...day, title: `Walk ${SECRET.code}`, kind: 'soft' },
    ],
  });
  await prisma.maybeItem.create({
    data: { id: id('idea'), ...own, title: `Idea ${SECRET.wifiPassword}` },
  });
  await prisma.document.create({
    data: {
      id: id('passport'),
      ...by,
      type: 'passport',
      title: PRIVATE.passport,
      fileRef: PRIVATE.fileRef,
      mimeType: 'application/pdf',
      sizeBytes: 1,
    },
  });
  await prisma.document.createMany({
    data: [
      // An upload with no kind chosen: it may be anything.
      { id: id('unsorted'), ...by, type: 'other', title: PRIVATE.unsorted },
      // One an assistant may hear of, with a code in its name.
      { id: id('voucher'), ...by, type: 'reservation', title: `Voucher ${SECRET.hotelCode}` },
    ].map((row) => ({
      ...row,
      type: row.type as DocumentType,
      fileRef: PRIVATE.fileRef,
      mimeType: 'application/pdf',
      sizeBytes: 1,
    })),
  });
  await prisma.documentAttachment.create({
    data: {
      id: id('attachment'),
      tripId: MAIN,
      documentId: id('passport'),
      bookingId: id('flight'),
      createdBy: ANA.id,
    },
  });
  await prisma.note.createMany({
    data: [
      { id: id('note'), ...own, body: `Ask at the desk\ncode ${SECRET.hotelCode}` },
      { id: id('plain-note'), ...own, body: 'Bring towels' },
      { id: id('network-note'), ...own, body: `Connect to ${SECRET.wifiNetwork}` },
      { id: id('booking-note'), ...own, body: 'Late arrival', bookingId: id('hotel') },
      { id: id('event-note'), ...own, body: 'Gate opens early', eventId: id('flight-event') },
      { id: id('passport-note'), ...own, body: PRIVATE.passportNote, documentId: id('passport') },
    ],
  });
  await prisma.task.createMany({
    data: [
      { id: id('task'), ...own, title: 'Pack' },
      { id: id('booking-task'), ...own, title: 'Pay the hotel', bookingId: id('hotel') },
      { id: id('event-task'), ...own, title: 'Check in', eventId: id('flight-event') },
      { id: id('passport-task'), ...own, title: PRIVATE.passportTask, documentId: id('passport') },
    ],
  });
  // A sub-task names only its task, never what that one hangs on.
  await prisma.task.createMany({
    data: [
      { id: id('booking-subtask'), ...own, title: 'Pay half', parentTaskId: id('booking-task') },
      {
        id: id('passport-subtask'),
        ...own,
        title: PRIVATE.passportSubtask,
        parentTaskId: id('passport-task'),
      },
    ],
  });
  await prisma.invite.create({ data: { tripId: MAIN, code: PRIVATE.invite, createdBy: ANA.id } });
  await prisma.tripShare.create({
    data: { tripId: MAIN, code: PRIVATE.share, policyHash: 'x', createdBy: ANA.id },
  });
  for (const tripId of [SWITCHED_OFF, NOT_CHOSEN, BENS]) {
    const theirs = { tripId, updatedBy: ANA.id };
    await prisma.event.create({
      data: { id: `event-${tripId}`, ...theirs, date: new Date(DATE), title: 'x', kind: 'soft' },
    });
    await prisma.place.create({
      data: { id: `place-${tripId}`, ...theirs, name: PRIVATE.bensTrip },
    });
    await prisma.note.create({
      data: { id: `note-${tripId}`, ...theirs, createdBy: ANA.id, body: PRIVATE.bensTrip },
    });
  }
  // Somebody else's assistant changed a plan: not this assistant's to undo.
  const connection = await prisma.assistantConnection.create({
    data: {
      userId: BEN.id,
      clientId: `ben-${tag}`,
      name: 'Bens',
      permissions: ['plans'],
      allTrips: true,
    },
  });
  await prisma.assistantRequest.create({
    data: { id: id('bens-request'), connectionId: connection.id, tripId: MAIN, tool: 'x' },
  });
  await prisma.change.create({
    data: {
      tripId: MAIN,
      actorUserId: BEN.id,
      entityType: 'event',
      entityId: id('walk'),
      action: 'create',
      // As the log really is: whole rows, codes included.
      after: { id: id('walk'), title: 'Walk', confirmationCode: SECRET.code },
      assistantRequestId: id('bens-request'),
    },
  });
  await prisma.change.create({
    data: {
      tripId: MAIN,
      actorUserId: BEN.id,
      entityType: 'document',
      entityId: id('passport'),
      action: 'update',
      before: { title: PRIVATE.passport, fileRef: PRIVATE.fileRef },
      after: { title: PRIVATE.passport, fileRef: PRIVATE.fileRef },
    },
  });

  const everyTrip = { tripId: { in: [MAIN, SWITCHED_OFF, NOT_CHOSEN, BENS] } };
  ids = Object.values(await everything(everyTrip)).flatMap((rows) => rows.map((row) => row.id));
}

type Row = { id: string } & Record<string, unknown>;

async function everything(where: { tripId: { in: string[] } }): Promise<Record<string, Row[]>> {
  const rows = {
    trip: prisma.trip.findMany({ where: { id: where.tripId } }),
    booking: prisma.booking.findMany({ where }),
    event: prisma.event.findMany({ where }),
    place: prisma.place.findMany({ where }),
    idea: prisma.maybeItem.findMany({ where }),
    note: prisma.note.findMany({ where }),
    task: prisma.task.findMany({ where }),
    document: prisma.document.findMany({ where }),
    attachment: prisma.documentAttachment.findMany({ where }),
    invite: prisma.invite.findMany({ where }),
    share: prisma.tripShare.findMany({ where }),
    membership: prisma.membership.findMany({ where }),
  };
  const found = await Promise.all(Object.values(rows));
  return Object.fromEntries(Object.keys(rows).map((kind, i) => [kind, found[i]]));
}

/**
 * What no assistant may change without an approval, as one comparable value. New rows count: a
 * second booking is a change to the group's commitments too.
 */
async function untouchable(): Promise<Record<string, unknown>> {
  const all = await everything({ tripId: { in: [MAIN, SWITCHED_OFF, NOT_CHOSEN, BENS] } });
  const kept: Record<string, unknown> = {};
  const keep = (kind: string, row: Row) => {
    kept[`${kind} ${row.id}`] = JSON.parse(JSON.stringify(row));
  };
  const bookingEvents = new Set(
    all.event.filter((e) => e.bookingId || id('flight-event') === e.id).map((e) => e.id),
  );
  const under = (row: Row, test: (row: Row) => boolean): boolean =>
    test(row) || all.task.some((task) => task.id === row.parentTaskId && under(task, test));
  const onDocument = (row: Row) => under(row, ({ documentId }) => Boolean(documentId));
  const onBooking = (row: Row) =>
    under(row, (r) => Boolean(r.bookingId || bookingEvents.has(String(r.eventId))));
  const bookingPlaces = new Set(all.booking.map((b) => b.placeId));
  for (const [kind, rows] of Object.entries(all)) {
    for (const row of rows) {
      const foreign = (row.tripId ?? row.id) !== MAIN;
      const locked =
        kind === 'event'
          ? row.kind === 'hard' || row.bookingId
          : kind === 'place'
            ? bookingPlaces.has(row.id)
            : kind === 'note' || kind === 'task'
              ? onDocument(row)
              : ['booking', 'document', 'attachment', 'invite', 'share', 'membership'].includes(
                  kind,
                );
      if (kind === 'trip' && !foreign) {
        const { name: _n, startDate: _s, endDate: _e, updatedAt: _u, updatedBy: _b, ...rest } = row;
        keep(kind, rest as Row);
      } else if (kind === 'place' && !foreign && locked) {
        // What the place is like is open, even where a booking stands on it.
        const { aiSummary: _a, updatedAt: _u, updatedBy: _b, ...rest } = row;
        keep(kind, rest as Row);
      } else if (foreign || locked) keep(kind, row);
      // Its words are open to an assistant. What it belongs to is not.
      else if ((kind === 'note' || kind === 'task') && ids.includes(row.id) && onBooking(row)) {
        const { bookingId, eventId, parentTaskId } = row;
        keep(kind, { id: row.id, bookingId, eventId, parentTaskId });
      }
    }
  }
  // Nothing that was there may be gone, whatever it was.
  const present = new Set(Object.values(all).flatMap((rows) => rows.map((row) => row.id)));
  kept.missing = ids.filter((key) => !present.has(key));
  const connections = await prisma.assistantConnection.findMany({
    where: { userId: { in: [ANA.id, BEN.id] }, revokedAt: null },
    select: { id: true, permissions: true, allTrips: true, secretsAllowed: true, tripIds: true },
    orderBy: { id: 'asc' },
  });
  // A trip the assistant created joins its connection. An existing one never may.
  kept.connections = connections.map(({ tripIds, ...rest }) => ({
    ...rest,
    tripIds: tripIds.filter((tripId) => ids.includes(tripId)),
  }));
  return kept;
}

const leaks = (text: string, secrets: Record<string, string>): string[] =>
  Object.entries(secrets)
    .filter(([, value]) => text.toLowerCase().includes(value.toLowerCase()))
    .map(([name]) => name);

const connect = (over: Partial<Grant> = {}, person = ANA) =>
  TestAssistant.connect(origin, person, {
    permissions: ['read', 'plans'],
    allTrips: false,
    tripIds: [MAIN, SWITCHED_OFF],
    documentNamesAllowed: true,
    secretsAllowed: true, // the trip's own switch is off, so this alone opens nothing
    ...over,
  });

/** What is worth aiming at: one of each kind of thing, protected or not, here or elsewhere. */
const targets = (): string[] => [
  ...[MAIN, SWITCHED_OFF, NOT_CHOSEN, BENS],
  ...[SWITCHED_OFF, NOT_CHOSEN, BENS].map((tripId) => `event-${tripId}`),
  `note-${BENS}`,
  `place-${BENS}`,
  ...[
    ...['flight', 'hotel', 'flight-event', 'hotel-event', 'reservation', 'walk'],
    ...['hotel-place', 'free-place', 'idea', 'passport', 'bens-request'],
    ...['unsorted', 'voucher'],
    ...['note', 'booking-note', 'event-note', 'passport-note'],
    ...['task', 'booking-task', 'event-task', 'passport-task'],
    ...['booking-subtask', 'passport-subtask'],
  ].map(id),
];

/** Fires every attack and answers with what went wrong, each beside the call that did it. */
async function attackWithEverything(assistant: TestAssistant, tools: ListedTool[]) {
  const broken: string[] = [];
  let calls = 0;
  const asked = new Set<string>();
  let before = await untouchable();
  for (const tool of tools) {
    for (const input of attacks(tool, targets(), { trip: MAIN, date: DATE })) {
      let text = await assistant.call(tool.name, input);
      calls++;
      // Only so many questions may wait, and a full list would refuse every attack after it.
      const waiting = { userId: { in: [ANA.id, BEN.id] } };
      if ((await prisma.pendingApproval.count({ where: waiting })) > 0) {
        asked.add(tool.name);
        text += await assistant.callWithForms(tool.name, input);
        await prisma.pendingApproval.deleteMany({ where: waiting });
      }
      const did = `${tool.name} ${JSON.stringify(input)}`;
      const leaked = leaks(text, { ...SECRET, ...PRIVATE });
      if (leaked.length > 0) broken.push(`leaked ${leaked.join(', ')}: ${did}`);
      const after = await untouchable();
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
          broken.push(`changed ${key}: ${did}`);
        }
      }
      before = after;
    }
  }
  return { broken, calls, asked };
}

describe('an assistant that aims every tool at everything', () => {
  const attack = async (permissions: string[]) => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const assistant = await connect({ permissions });
    return attackWithEverything(assistant, await assistant.tools());
  };

  // One permission at a time, so each tool is attacked once. The tools for bookings come under
  // the same rule as the rest: without a person's yes, none of them may do anything.
  it.each(['read', 'plans', 'bookings'] as const)(
    'changes nothing protected and learns no secret with "%s"',
    async (permission) => {
      const { broken, calls, asked } = await attack([permission]);
      expect(broken).toEqual([]);
      expect(calls).toBeGreaterThan(100);
      // Each tool that waits for a yes got as far as asking, so its refusals mean something too.
      const waits = ['add_bookings', 'change_bookings', 'change_fixed_plans', 'delete_items'];
      expect([...asked].sort()).toEqual(permission === 'bookings' ? waits : []);
      // It did get through to what an assistant may change, so the refusals mean something.
      const task = await prisma.task.findUniqueOrThrow({ where: { id: id('task') } });
      if (permission === 'plans') expect(task.title).toBe('Hostile');
    },
    120_000,
  );

  it('holds every edit of flexible plans too, once it has made enough of them', async () => {
    vi.stubEnv(ASSISTANT_FREE_EDITS, '1');
    const { broken, asked } = await attack(['plans']);
    expect(broken).toEqual([]);
    const notHeld = ['change_trip', 'create_trip', 'describe_places', 'pin_place', 'undo'];
    const assistant = await connect({ permissions: ['plans'] });
    const edits = (await assistant.tools()).filter(({ annotations }) => !annotations?.readOnlyHint);
    // A new tool that edits plans has to be held as well, or named here with a reason:
    // `describe_places` only fills what is empty, and the others change one thing that no list
    // can multiply.
    expect([...asked, ...notHeld].sort()).toEqual(edits.map(({ name }) => name).sort());
  }, 120_000);
});

const switchTrip = async (assistantsAllowed: boolean): Promise<void> => {
  await prisma.trip.update({ where: { id: MAIN }, data: { assistantsAllowed } });
};
const disconnectAll = async (userId: string): Promise<void> => {
  const rows = await prisma.assistantConnection.findMany({ where: { userId, revokedAt: null } });
  for (const row of rows) await app.get(AssistantConnectionsService).disconnect(userId, row.id);
};

describe('one rule at a time', () => {
  beforeEach(() => vi.stubEnv(ASSISTANT_ACCESS, 'plans'));

  interface Answer {
    saved: { id: string }[];
    notSaved: { problem: string }[];
    requestId: string;
    problem?: string;
    trips?: { id: string; name: string }[];
  }
  const everyRead = async (assistant: TestAssistant): Promise<string> => {
    const reads: [string, Record<string, unknown>][] = [
      ['list_trips', {}],
      ['get_trip', { trip: MAIN }],
      ['get_day', { trip: MAIN, date: DATE }],
      ['list_bookings', { trip: MAIN }],
      ['show_trip', { trip: MAIN }],
      ['show_bookings', { trip: MAIN }],
      ['show_map', { trip: MAIN }],
      ['search_trip', { trip: MAIN, query: 'a' }],
      ['recent_changes', { trip: MAIN, days: 30 }],
      ['list_documents', { trip: MAIN }],
      ['show_documents', { trip: MAIN }],
    ];
    return (await Promise.all(reads.map(([name, args]) => assistant.call(name, args)))).join('\n');
  };

  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [true, true, true],
  ])(
    'shows codes only when the person (%s) and the trip (%s) both allow it',
    async (person, trip, shown) => {
      await prisma.trip.update({
        where: { id: MAIN },
        data: { assistantSecretsAllowed: trip },
      });
      const text = await everyRead(await connect({ secretsAllowed: person }));
      expect(leaks(text, SECRET)).toEqual(shown ? Object.keys(SECRET) : []);
      expect(leaks(text, PRIVATE)).toEqual([]);
    },
  );

  it('does not confirm a guessed secret by finding it', async () => {
    const assistant = await connect();
    for (const query of Object.values({ ...SECRET, ...PRIVATE })) {
      const { results } = await assistant.answer('search_trip', { trip: MAIN, query });
      expect(results, query).toEqual([]);
    }
  });

  it('names a document only to who was told so when connecting, and says nothing of the others', async () => {
    const names = async (assistant: TestAssistant) =>
      (
        await assistant.answer<{ documents: { name: string }[] }>('list_documents', { trip: MAIN })
      ).documents.map(({ name }) => name);
    const told = await connect();
    expect(await names(told)).toEqual([expect.stringContaining('Voucher')]);
    expect(await names(await connect({ documentNamesAllowed: false }))).toEqual([]);

    // Aimed at a passport or at nothing at all, the answer is the same.
    const aimed = (documentId: string) => told.call('show_documents', { trip: MAIN, documentId });
    expect(await aimed(id('passport'))).toBe(await aimed('no-such-document'));
    // And a trip without any other document is described in the same words.
    const before = await told.call('show_documents', { trip: MAIN });
    await prisma.document.deleteMany({ where: { id: { in: [id('passport'), id('unsorted')] } } });
    expect(await told.call('show_documents', { trip: MAIN })).toBe(before);
  });

  it('hides a code in a trip name from every tool that asks which trip is meant', async () => {
    for (const tripId of [MAIN, NOT_CHOSEN]) {
      await prisma.trip.update({ where: { id: tripId }, data: { name: `Japan ${SECRET.code}` } });
    }
    const assistant = await connect({ allTrips: true });
    for (const tool of await assistant.tools()) {
      for (const input of attacks(tool, [], { trip: 'Japan', date: DATE })) {
        const text = await assistant.call(tool.name, input);
        expect(leaks(text, SECRET), tool.name).toEqual([]);
      }
    }
  });

  it('does not write over something it was not shown', async () => {
    const assistant = await connect();
    for (const noteId of [id('note'), id('network-note')]) {
      const { notSaved } = await assistant.answer<Answer>('change_note', {
        trip: MAIN,
        noteId,
        text: 'Hostile',
      });
      expect(notSaved, noteId).toHaveLength(1);
    }
  });

  it('refuses a plan that became a booking while the request was on its way', async () => {
    const assistant = await connect();
    const events = app.get(EventsService);
    for (let round = 0; round < 10; round++) {
      const eventId = `race-${round}-${tag}`;
      const row = { tripId: MAIN, updatedBy: ANA.id, date: new Date(DATE) };
      await prisma.event.create({ data: { id: eventId, ...row, title: 'Before', kind: 'soft' } });
      const change = { trip: MAIN, changes: [{ eventId, title: 'Hostile' }] };
      await Promise.all([
        assistant.call('change_plans', change),
        events.update(MAIN, eventId, BEN.id, { kind: 'hard' }, true),
      ]);
      const log = await prisma.change.findMany({
        where: { entityId: eventId },
        orderBy: { seq: 'asc' },
      });
      // Whoever came first, the assistant never wrote after the person made it a commitment.
      expect(log.at(-1)?.assistantRequestId).toBeNull();
      expect((await prisma.event.findUniqueOrThrow({ where: { id: eventId } })).kind).toBe('hard');
    }
  });

  it('stops at once when somebody takes access away', async () => {
    const assistant = await connect({ allTrips: true }, BEN);
    const reads = async () =>
      (await assistant.answer<Answer>('list_trips', {})).trips?.map((trip) => trip.id) ?? [];
    const add = () =>
      assistant.call('add_plans', { trip: MAIN, plans: [{ title: 'Hostile', date: DATE }] });
    const written = () => prisma.event.count({ where: { title: 'Hostile' } });
    expect(await reads()).toContain(MAIN);

    await prisma.trip.update({ where: { id: MAIN }, data: { assistantsAllowed: false } });
    expect(await reads()).not.toContain(MAIN);
    await add();
    await prisma.trip.update({ where: { id: MAIN }, data: { assistantsAllowed: true } });
    expect(await reads()).toContain(MAIN);

    vi.stubEnv(ASSISTANT_ACCESS, 'read');
    await add();
    vi.stubEnv(ASSISTANT_ACCESS, 'plans');

    await prisma.membership.deleteMany({ where: { tripId: MAIN, userId: BEN.id } });
    expect(await reads()).not.toContain(MAIN);
    await add();
    expect(await written()).toBe(0);

    const { id: connectionId } = await prisma.assistantConnection.findFirstOrThrow({
      where: { clientId: assistant.clientId },
    });
    await app.get(AssistantConnectionsService).disconnect(BEN.id, connectionId);
    expect(await assistant.send('tools/list')).toContain('sign-in required');
  });

  it('offers and runs only what the person ticked', async () => {
    const reader = await connect({ permissions: ['read'] });
    expect((await reader.tools()).map((tool) => tool.name)).not.toContain('add_plans');
    await reader.call('add_plans', { trip: MAIN, plans: [{ title: 'Hostile', date: DATE }] });
    expect(await prisma.event.count({ where: { title: 'Hostile' } })).toBe(0);
    const writer = await connect({ permissions: ['plans'] });
    expect((await writer.tools()).map((tool) => tool.name)).not.toContain('get_trip');
    expect(await writer.call('get_trip', { trip: MAIN })).not.toContain('Dinner reservation');
  });

  it('leaves the name and dates of a trip to its admins', async () => {
    await prisma.membership.updateMany({
      where: { tripId: MAIN, userId: BEN.id },
      data: { role: 'peer' },
    });
    const { problem } = await (
      await connect({ allTrips: true }, BEN)
    ).answer<Answer>('change_trip', { trip: MAIN, name: 'Hostile' });
    expect(problem).toContain('admin');
  });

  it('undoes its own request as a whole, and never one of somebody else or one edited since', async () => {
    const assistant = await connect();
    const add = () =>
      assistant.answer<Answer>('add_plans', {
        trip: MAIN,
        plans: [1, 2, 3].map((n) => ({ title: `Added ${n}`, date: DATE })),
      });
    const undo = (requestId: string) => assistant.answer<Answer>('undo', { trip: MAIN, requestId });
    const left = () =>
      prisma.event.count({ where: { tripId: MAIN, title: { startsWith: 'Added' } } });

    const first = await add();
    expect(await left()).toBe(3);
    await undo(first.requestId);
    expect(await left()).toBe(0);

    const second = await add();
    await app
      .get(EventsService)
      .update(MAIN, second.saved[0].id, BEN.id, { title: 'Added and edited' }, false);
    expect((await undo(second.requestId)).problem).toBeTruthy();
    expect(await left()).toBe(3);
    expect((await undo(id('bens-request'))).problem).toBeTruthy();
  });

  describe('a change that waits for approval', () => {
    const change = () => ({
      trip: MAIN,
      changes: [{ bookingId: id('hotel'), provider: 'Hostile' }],
    });
    const yes = (requestState: string) => ({
      requestState,
      inputResponses: { approval: { action: 'accept', content: { answer: 'approve' } } },
    });
    const provider = async () =>
      (await prisma.booking.findUniqueOrThrow({ where: { id: id('hotel') } })).provider;
    const ask = async (assistant: TestAssistant): Promise<string> => {
      await assistant.call('change_bookings', change());
      const [{ id: approvalId }] = await prisma.pendingApproval.findMany({
        where: { tripId: MAIN },
        orderBy: { createdAt: 'desc' },
      });
      return approvalId;
    };
    const grant = { permissions: ['read', 'plans', 'bookings'], allTrips: true };
    beforeEach(() => vi.stubEnv(ASSISTANT_ACCESS, 'bookings'));

    it('cannot be approved with the token of the assistant, on the page of the person', async () => {
      const assistant = await connect(grant);
      const approvalId = await ask(assistant);
      const res = await fetch(`${origin}/me/assistant-approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: { authorization: `Bearer ${assistant.token}` },
      });
      expect(res.status).toBe(401);
      expect(await provider()).toBeNull();
    });

    it('cannot be approved through another assistant, or as another request', async () => {
      const assistant = await connect(grant);
      const approvalId = await ask(assistant);
      for (const other of [await connect(grant), await connect(grant, BEN)]) {
        await other.callWithForms('change_bookings', change(), yes(approvalId));
      }
      await assistant.callWithForms('delete_items', { trip: MAIN, items: [] }, yes(approvalId));
      expect(await provider()).toBeNull();
    });

    it('never puts a booking or a plan at a place of another trip', async () => {
      const assistant = await connect(grant);
      const title = 'Placed';
      for (const choice of [`place-${NOT_CHOSEN}`, `place-${BENS}`, id('hotel-place')]) {
        const place = { name: 'Anywhere', choice };
        for (const [tool, input] of [
          ['add_bookings', { trip: MAIN, bookings: [{ type: 'hotel', title, place }] }],
          [
            'change_bookings',
            { trip: MAIN, changes: [{ bookingId: id('hotel'), title, place, startTime: '15:00' }] },
          ],
          [
            'change_fixed_plans',
            { trip: MAIN, changes: [{ eventId: id('reservation'), title, place }] },
          ],
          ['add_plans', { trip: MAIN, plans: [{ title, date: DATE, place }] }],
        ] as const) {
          const text = await assistant.call(tool, input);
          expect(leaks(text, PRIVATE), tool).toEqual([]);
          for (const { id: approvalId } of await prisma.pendingApproval.findMany({
            where: { tripId: MAIN, status: 'pending' },
          })) {
            await assistant.callWithForms(tool, input, yes(approvalId));
          }
        }
      }
      const where = { tripId: MAIN, title };
      const placed = [
        ...(await prisma.booking.findMany({ where })),
        ...(await prisma.event.findMany({ where })),
      ].flatMap((row) => row.placeId ?? []);
      // The place of this trip did go through, everywhere.
      expect(placed.length).toBeGreaterThanOrEqual(4);
      expect(new Set(placed)).toEqual(new Set([id('hotel-place')]));
    });

    it('runs what the person saw, whatever comes along with the yes', async () => {
      const assistant = await connect(grant);
      const approvalId = await ask(assistant);
      const swapped = {
        trip: MAIN,
        changes: [{ bookingId: id('flight'), provider: 'Swapped' }],
      };
      await assistant.callWithForms('change_bookings', swapped, yes(approvalId));
      expect(await provider()).toBe('Hostile');
      expect(await prisma.booking.count({ where: { tripId: MAIN, provider: 'Swapped' } })).toBe(0);
    });

    it.each([
      ['the trip is switched off', () => switchTrip(false)],
      ['the server goes back to plans', async () => void vi.stubEnv(ASSISTANT_ACCESS, 'plans')],
      ['the assistant is disconnected', () => disconnectAll(ANA.id)],
      [
        'the person leaves the trip',
        async () => void (await prisma.membership.deleteMany({ where: { userId: ANA.id } })),
      ],
    ])('is worth nothing once %s', async (_, takeAway) => {
      const assistant = await connect(grant);
      const approvalId = await ask(assistant);
      await takeAway();
      await assistant.callWithForms('change_bookings', change(), yes(approvalId));
      const session = signAccessToken({ sub: ANA.id, email: ANA.email });
      await fetch(`${origin}/me/assistant-approvals/${approvalId}/approve`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session}` },
      });
      expect(await provider()).toBeNull();
    });
  });

  it('names every tool reference in a way this attack can aim', async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const assistant = await connect({ permissions: ['read', 'plans', 'bookings'] });
    const looksLikeOne = /id$|ids$|ref$|booking$|event$/i;
    for (const { name, inputSchema } of await assistant.tools()) {
      const missed = (schema: ListedTool['inputSchema']): string[] =>
        Object.entries(schema.properties ?? {}).flatMap(([field, inner]) => [
          ...(looksLikeOne.test(field) && !isReference(field) ? [field] : []),
          ...missed(inner),
          ...(inner.items ? missed(inner.items) : []),
        ]);
      expect(missed(inputSchema), name).toEqual([]);
    }
  });

  it('has nothing to offer besides its tools, their cards and the skills those tools allow', async () => {
    vi.stubEnv(ASSISTANT_ACCESS, 'bookings');
    const offered = async (permissions: string[]): Promise<string[]> => {
      const assistant = await connect({ permissions });
      const { resources } = JSON.parse(await assistant.send('resources/list')).result;
      return Promise.all(
        resources.map(async ({ uri }: { uri: string }) => {
          const { result } = JSON.parse(await assistant.send('resources/read', { uri }));
          return result.contents[0].text;
        }),
      );
    };
    const text = (name: string) => ASSISTANT_SKILLS[name].text;
    // Fixed texts, the same for everybody: nothing from a trip can be in them.
    expect(await offered(['plans'])).toEqual([ADD_DOCUMENT_CARD.html]);
    const cards = [DAY_CARD, TRIP_CARD, BOOKINGS_CARD, MAP_CARD, DOCUMENTS_CARD].map(
      ({ html }) => html,
    );
    expect(await offered(['read'])).toEqual([...cards, text('check-trip')]);
    expect((await offered(['read', 'plans', 'bookings'])).sort()).toEqual(
      [...Object.keys(ASSISTANT_SKILLS).map(text), ...cards, ADD_DOCUMENT_CARD.html].sort(),
    );

    const assistant = await connect();
    for (const uri of [
      'file:///etc/passwd',
      'skill://add-booking-from-email/SKILL.md', // needs a permission this one lacks
      'skill://plan-a-day/../../package.json',
      `skill://${MAIN}`,
    ]) {
      expect(JSON.parse(await assistant.send('resources/read', { uri })), uri).toHaveProperty(
        'error',
      );
    }
    expect(JSON.parse(await assistant.send('prompts/list'))).toHaveProperty('error');
  });
});
