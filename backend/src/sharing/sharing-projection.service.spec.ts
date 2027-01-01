import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import {
  NARRATIVE_TENSE,
  EVENT_CATEGORY,
  iconForCategory,
  NO_SENSITIVE_FIELDS,
  SHARE_DAY_KIND,
  SHARE_DAY_SUMMARY_KIND,
  SHARE_DAYPART,
  SHARE_DETAIL_LEVEL,
  SHARE_OP_KIND,
  TIME_MEANING,
  TRAVEL_MODE,
  routeLegKey,
  type ShareDetailLevel,
} from '@waypoint/shared';
import { EnrichmentService } from '../enrichment/enrichment.service';
import { PrismaService } from '../prisma/prisma.service';
import { generatePublicCode } from '../common/public-code.util';
import { sharePolicyHash } from './share-policy';
import { SharingProjectionService } from './sharing-projection.service';
import { ItineraryNarrativeService } from './itinerary-narrative.service';
import {
  DisabledItineraryNarrativeGenerator,
  type ItineraryNarrativeGenerator,
} from './itinerary-narrative.generator';

/**
 * The leak fixture, and the point of this whole file.
 *
 * Every value below is something an anonymous reader must never see unless the owner
 * explicitly published it, and each is planted where a lazy projection would pick it up: an
 * email on the member, a confirmation code on the booking, coordinates and a `googlePlaceId`
 * on the place, a note body, a task body, entity ids everywhere. The tests then assert
 * against the SERIALISED projection, because that is the only thing that actually crosses
 * the wire — a mapper that "doesn't read" a field but passes the row through fails here.
 */
const OWNER = 'u-assaf';
const PEER = 'u-noam';
/** The trip's own name, which is now its title — so the assertion and the fixture cannot
 *  drift apart the way a repeated literal would. */
const TRIP_NAME = 'איסלנד עם המשפחה';

const SECRET = {
  email: 'assaf@example.com',
  confirmationCode: 'KEF-4821',
  googlePlaceId: 'ChIJ_secret_place_id',
  noteBody: 'קוד הכספת בדירה 7731',
  taskBody: 'לאסוף את המפתח מהשכנה',
  lat: 64.1355,
  lng: -21.8954,
} as const;

/** U+2068 FIRST STRONG ISOLATE / U+2069 POP DIRECTIONAL ISOLATE — invisible in a rendered
 *  string, which is exactly why they are asserted by codepoint here. */
const FSI = '\u2068';
const PDI = '\u2069';

/** The words, with the bidi controls taken back off. */
const plain = (value: string): string => value.replace(/[\u2066-\u2069]/g, '');

/** **A trip whose places carry no enrichment**, which is what every fixture below is and
 *  what a freshly picked place is until a pass runs. The projection reads the store to
 *  reach rung 2 of the place-label chain (the city an airport serves) and takes rung 3 —
 *  the stripped name — when there is nothing there, so this stub exercises the fallback
 *  rather than skipping the chain. `readForPlaces` is the only method it calls, and it
 *  ignores the `stale` half deliberately: a public read must never trigger a fetch. */
const noEnrichment = () =>
  ({ readForPlaces: async () => ({ enrichments: {}, stale: [] }) }) as unknown as EnrichmentService;

/** A store that answers with exactly what a test hands it, keyed by place id. `readForPlaces`
 *  is the only method the projection calls, and it drops the `stale` half deliberately — a
 *  public read must never trigger a fetch. */
const enrichmentOf = (byPlaceId: Record<string, unknown>) =>
  ({
    readForPlaces: async () => ({ enrichments: byPlaceId, stale: [] }),
  }) as unknown as EnrichmentService;

/** The provenance a delivered value carries. `confidence` is the field under test; the rest
 *  is the shape `deliveredImageValueSchema` requires. */
const imageValue = (confidence: number, extra: Record<string, unknown> = {}) => ({
  url: '/enrichment/images/abc',
  mimeType: 'image/jpeg',
  width: 1200,
  height: 800,
  sizeBytes: 90_000,
  source: 'commons',
  license: 'CC BY-SA 4.0',
  attribution: 'A. Photographer',
  fetchedAt: '2026-08-01T00:00:00.000Z',
  method: 'name_proximity',
  ref: 'Q38519',
  confidence,
  ...extra,
});

describe('SharingProjectionService', () => {
  const prisma = new PrismaService();
  const service = new SharingProjectionService(
    prisma,
    // The narrative that actually ships: no provider, so every projection below reads the
    // deterministic strings — which is also the state a provider outage produces.
    new ItineraryNarrativeService(prisma, new DisabledItineraryNarrativeGenerator()),
    noEnrichment(),
  );
  const tripIds: string[] = [];
  let tripId: string;
  let documentId: string;
  let otherDocumentId: string;

  async function seedTrip(): Promise<string> {
    const trip = await prisma.trip.create({
      data: {
        name: TRIP_NAME,
        destination: 'Iceland',
        icon: '🇮🇸',
        startDate: new Date('2026-08-29'),
        endDate: new Date('2026-08-31'),
        timezone: 'Atlantic/Reykjavik',
        createdBy: OWNER,
        updatedBy: OWNER,
        memberships: {
          create: [
            { userId: OWNER, role: 'admin' },
            { userId: PEER, role: 'peer' },
          ],
        },
      },
    });
    tripIds.push(trip.id);

    const [kef, apartment] = await Promise.all([
      prisma.place.create({
        data: {
          tripId: trip.id,
          name: 'Keflavík',
          address: 'Keflavíkurflugvöllur',
          googlePlaceId: SECRET.googlePlaceId,
          lat: SECRET.lat,
          lng: SECRET.lng,
          timezone: 'Atlantic/Reykjavik',
          updatedBy: OWNER,
        },
      }),
      prisma.place.create({
        data: {
          tripId: trip.id,
          name: 'Reykjavík',
          nickname: 'רייקיאוויק',
          address: 'Laugavegur 22',
          lat: 64.1466,
          lng: -21.9426,
          timezone: 'Atlantic/Reykjavik',
          updatedBy: OWNER,
        },
      }),
    ]);

    // **A booked stop, seeded the way ADR-0048 stores one**: the place is on the BOOKING and
    // the event's own column is null. Nothing in this fixture was shaped that way before, which
    // is why the projection could read `event.placeId` alone and lose every booked stop on the
    // trip without a single spec noticing.
    const zip = await prisma.place.create({
      data: {
        tripId: trip.id,
        name: 'Zip line',
        lat: 64.05,
        lng: -21.8,
        timezone: 'Atlantic/Reykjavik',
        updatedBy: OWNER,
      },
    });
    const zipBooking = await prisma.booking.create({
      data: {
        tripId: trip.id,
        type: 'activity',
        title: 'אומגה',
        placeId: zip.id,
        updatedBy: OWNER,
      },
    });

    const booking = await prisma.booking.create({
      data: {
        tripId: trip.id,
        type: 'flight',
        title: 'טיסה לאיסלנד',
        confirmationCode: SECRET.confirmationCode,
        provider: 'Icelandair',
        fromPlaceId: apartment.id,
        toPlaceId: kef.id,
        updatedBy: OWNER,
      },
    });

    await prisma.event.createMany({
      data: [
        {
          tripId: trip.id,
          date: new Date('2026-08-29'),
          title: 'נחיתה בקפלוויק',
          icon: '✈️',
          kind: 'hard',
          startsAt: new Date('2026-08-29T09:20:00Z'),
          placeId: null,
          bookingId: booking.id,
          updatedBy: OWNER,
        },
        {
          tripId: trip.id,
          date: new Date('2026-08-29'),
          title: 'כניסה לדירה',
          // **`lodging` is what makes this a HELD edge** (ADR-0063 / ADR-0184). The profile
          // resolves from the CATEGORY, with the glyph only refining it — so a check-in with
          // no category is an ordinary point, and one with `lodging` has `midSpan.kind:
          // 'held'`, which is what makes `edgeMeaning` answer `not-before` for its start: a
          // room you may take FROM 15:00, never an appointment at 15:00.
          category: 'lodging',
          icon: '🏨',
          kind: 'soft',
          startsAt: new Date('2026-08-29T15:00:00Z'),
          // Three days later: the far end of a held span, and the reason a "print both ends"
          // rule reads `15:00–11:00` on a row like this.
          endsAt: new Date('2026-09-01T11:00:00Z'),
          placeId: apartment.id,
          updatedBy: OWNER,
        },
        {
          // **01:10 on the 30th is the night of the 29th** (`sharePreviousNight`). Seeded
          // here rather than in a spec of its own because the defect is in the GROUPING,
          // and grouping only exists once there is a day spine to group into.
          tripId: trip.id,
          date: new Date('2026-08-30'),
          title: 'אורות הצפון',
          kind: 'soft',
          startsAt: new Date('2026-08-30T01:10:00Z'),
          // **A SOFT span with two ends** (2026-08-31). The row ADR-0213 §6's `hard` gate
          // truncated on paper while the reader page printed it whole — the disagreement
          // that report is about, seeded so a spec can name it.
          endsAt: new Date('2026-08-30T02:40:00Z'),
          placeId: apartment.id,
          updatedBy: OWNER,
        },
        {
          tripId: trip.id,
          date: new Date('2026-08-30'),
          title: 'הליכה לאורך החוף',
          kind: 'soft',
          startsAt: null, // no time at all -> flexible
          placeId: apartment.id,
          updatedBy: OWNER,
        },
        {
          // Late in the day on purpose: the day's PRINCIPAL stop is its first settled one, so
          // this joins the day's route without moving the trip's masthead — the fixture gains
          // a shape it lacked rather than restating what the specs above already pin.
          tripId: trip.id,
          date: new Date('2026-08-30'),
          title: 'אומגה',
          kind: 'hard',
          startsAt: new Date('2026-08-30T20:00:00Z'),
          endsAt: new Date('2026-08-30T21:00:00Z'),
          placeId: null,
          bookingId: zipBooking.id,
          updatedBy: OWNER,
        },
      ],
    });

    await prisma.note.create({
      data: {
        tripId: trip.id,
        title: 'פתק',
        body: SECRET.noteBody,
        createdBy: OWNER,
        updatedBy: OWNER,
      },
    });
    await prisma.task.create({
      data: {
        tripId: trip.id,
        title: 'משימה',
        body: SECRET.taskBody,
        createdBy: OWNER,
        updatedBy: OWNER,
      },
    });

    const [mine, theirs] = await Promise.all([
      prisma.document.create({
        data: {
          tripId: trip.id,
          type: 'other',
          title: 'הזמנת הדירה.pdf',
          fileRef: 'ref-shared',
          mimeType: 'application/pdf',
          sizeBytes: 10,
          updatedBy: OWNER,
        },
      }),
      prisma.document.create({
        data: {
          tripId: trip.id,
          type: 'other',
          title: 'דרכון.pdf',
          fileRef: 'ref-private',
          mimeType: 'application/pdf',
          sizeBytes: 10,
          updatedBy: OWNER,
        },
      }),
    ]);
    documentId = mine.id;
    otherDocumentId = theirs.id;
    return trip.id;
  }

  async function shareAt(
    detailLevel: ShareDetailLevel,
    sensitive: Partial<{
      includeBookingSecrets: boolean;
      includeNotesAndTasks: boolean;
      includeTravelerIdentity: boolean;
      withDocument: boolean;
    }> = {},
  ): Promise<string> {
    const code = generatePublicCode();
    await prisma.tripShare.deleteMany({ where: { tripId } });
    await prisma.tripShare.create({
      data: {
        tripId,
        code,
        policyHash: sharePolicyHash({
          detailLevel,
          sensitive: {
            bookingSecrets: sensitive.includeBookingSecrets ?? false,
            notesAndTasks: sensitive.includeNotesAndTasks ?? false,
            travelerIdentity: sensitive.includeTravelerIdentity ?? false,
          },
          documentIds: sensitive.withDocument ? [documentId] : [],
        }),
        detailLevel,
        includeBookingSecrets: sensitive.includeBookingSecrets ?? false,
        includeNotesAndTasks: sensitive.includeNotesAndTasks ?? false,
        includeTravelerIdentity: sensitive.includeTravelerIdentity ?? false,
        createdBy: OWNER,
        documents: sensitive.withDocument ? { create: { documentId } } : undefined,
      },
    });
    return code;
  }

  beforeAll(async () => {
    tripId = await seedTrip();
  });

  afterEach(async () => {
    await prisma.tripShare.deleteMany({ where: { tripId } });
  });

  afterAll(async () => {
    await prisma.trip.deleteMany({ where: { id: { in: tripIds.splice(0) } } });
    await prisma.$disconnect();
  });

  it.each([SHARE_DETAIL_LEVEL.SUMMARY, SHARE_DETAIL_LEVEL.FULL, SHARE_DETAIL_LEVEL.EVERYTHING])(
    'never leaks identifiers, emails, coordinates or provider keys in %s',
    async (detailLevel) => {
      const json = JSON.stringify(await service.tripByCode(await shareAt(detailLevel)));
      expect(json).not.toContain(tripId);
      expect(json).not.toContain(OWNER);
      expect(json).not.toContain(SECRET.email);
      expect(json).not.toContain(SECRET.googlePlaceId);
      expect(json).not.toContain(String(SECRET.lat));
      expect(json).not.toContain(String(SECRET.lng));
      expect(json).not.toContain('fileRef');
      expect(json).not.toContain('ref-private');
    },
  );

  it.each([SHARE_DETAIL_LEVEL.SUMMARY, SHARE_DETAIL_LEVEL.FULL])(
    'withholds every sensitive family below Everything in %s',
    async (detailLevel) => {
      const projection = await service.tripByCode(await shareAt(detailLevel));
      const json = JSON.stringify(projection);
      expect(projection.appendix).toBeUndefined();
      expect(json).not.toContain(SECRET.confirmationCode);
      expect(json).not.toContain(SECRET.noteBody);
      expect(json).not.toContain(SECRET.taskBody);
      expect(json).not.toContain('אסף');
    },
  );

  it('keeps Summary identity while removing every exact orientation fact', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    const events = projection.days.flatMap((day) => day.sections).flatMap((s) => s.events);

    expect(events[0]).toEqual(
      expect.objectContaining({ title: 'נחיתה בקפלוויק', daypart: SHARE_DAYPART.MORNING }),
    );
    for (const event of events) {
      expect(event.startLabel).toBeUndefined();
      // …including the meaning-bearing one, which is the same rule and a second field to
      // forget (ADR-0213's 2026-08-31 amendment §1).
      expect(event.time).toBeUndefined();
      expect(event.address).toBeUndefined();
      expect(event.mapUrl).toBeUndefined();
      expect(event.journey).toBeUndefined();
    }
    // **Searched over the DAYS, not the whole projection** (2026-08-31). Stringifying the
    // whole thing includes `generatedAt`, a real server stamp — so this assertion failed on
    // CI the moment a run happened to land in the second `10:09:20`, and the received blob in
    // that log reads `"generatedAt":"2026-08-31T10:09:20.560Z"`. A latent time bomb rather
    // than a defect: `09:20` matches any stamp carrying that substring, which is several
    // minutes of every day. The exact facts this test is about live in `days`, and the server
    // metadata around them was never its subject.
    expect(JSON.stringify(projection.days)).not.toContain('09:20');
  });

  /** **And the assertion above is not vacuous**, which is the failure mode an absence test
   *  has: the SAME literal in the SAME place is present at Full, so Summary's silence is a
   *  real difference rather than an empty search. */
  it('proves that absence by finding the same time at Full', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    expect(JSON.stringify(projection.days)).toContain('09:20');
  });

  it('adds times, addresses and map links at Full', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const events = projection.days.flatMap((day) => day.sections).flatMap((s) => s.events);
    const arrival = events.find((event) => event.title === 'נחיתה בקפלוויק');
    const checkin = events.find((event) => event.title === 'כניסה לדירה');

    expect(arrival?.startLabel).toBe('09:20');
    expect(checkin?.placeName).toBe('רייקיאוויק'); // the chosen nickname, not the official name
    expect(checkin?.address).toBe('Laugavegur 22');
    expect(checkin?.mapUrl).toContain('google.com/maps');
    // The map link is built from the public label, so it carries no coordinate.
    expect(checkin?.mapUrl).not.toContain(String(SECRET.lat));
  });

  /**
   * **WHAT A ROW'S CLOCK MEANS** (ADR-0213's 2026-08-31 amendment §1; owner: _"whenever
   * there's a time range, we should display it. That also includes flexible times like
   * starting from.. Or until..."_).
   *
   * The rule this replaced was `event.hard`, ADR-0011's COMMITMENT axis answering a question
   * about MEANING — which is why paper withheld a soft span's end while the reader page
   * printed it, and why a booking-backed `held` span printed its far end as though the two
   * were one afternoon.
   */
  it('says what each clock means, off `edgeMeaning` rather than off `hard`', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const events = projection.days.flatMap((day) => day.sections).flatMap((s) => s.events);

    // An ordinary point: one clock, and nothing invented beside it.
    const arrival = events.find((event) => event.title === 'נחיתה בקפלוויק');
    expect(arrival?.time).toEqual({ label: '09:20', meaning: 'exact' });

    // **A SOFT span keeps both ends** — the row the two renderers disagreed about, since
    // §6's `hard` gate withheld it on paper and never on the phone.
    const lights = events.find((event) => event.title === 'אורות הצפון');
    expect(lights?.hard).toBeFalsy();
    expect(lights?.time).toEqual({ label: '01:10', endLabel: '02:40', meaning: 'exact' });

    // **A held resource's start is a FLOOR, never half a range.** Its `endsAt` is three days
    // later, so a rule that printed "both ends whenever there are two" would read
    // `15:00–11:00` here — the exact reversed range the fourth amendment pulled stays out of
    // the schedule over, and which survived in every other `held` row until this change.
    const checkin = events.find((event) => event.title === 'כניסה לדירה');
    expect(checkin?.time).toEqual({ label: '15:00', meaning: 'not-before' });
    // The raw pair is still projected — the journey header and its legs read it — and this
    // row deliberately does not print it.
    expect(checkin?.endLabel).toBe('11:00');
  });

  it('groups by daypart, in order, and renders no empty section', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const firstDay = projection.days[0];

    // `night` is here because the 01:10 event on the 30th belongs to this day's night —
    // and it is LAST, which is the order that made the rollback necessary in the first
    // place: rendered on its own date it would have sat under an evening that had not
    // happened yet.
    expect(firstDay.sections.map((section) => section.daypart)).toEqual([
      SHARE_DAYPART.MORNING,
      SHARE_DAYPART.AFTERNOON,
      SHARE_DAYPART.NIGHT,
    ]);
    for (const section of projection.days.flatMap((day) => day.sections)) {
      expect(section.events.length).toBeGreaterThan(0);
    }
  });

  it('puts an event with no start time in flexible', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const walk = projection.days
      .flatMap((day) => day.sections)
      .find((section) => section.daypart === SHARE_DAYPART.FLEXIBLE);
    expect(walk?.events[0].title).toBe('הליכה לאורך החוף');
  });

  it('keeps the day spine complete, including a day with nothing on it', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    expect(projection.days.map((day) => day.date)).toEqual([
      '2026-08-29',
      '2026-08-30',
      '2026-08-31',
    ]);
    expect(projection.days[2].sections).toEqual([]);
    expect(projection.trip.dayCount).toBe(3);
  });

  /**
   * **The zone travels; "today" does not** (ADR-0213's eleventh amendment §6). Every other
   * time on this contract is pre-formatted so two renderers cannot format one instant two
   * ways — but a stamped calendar day would be stale a minute after it was sent, on a page
   * that holds its projection in memory for as long as the tab is open. So the reader's own
   * device resolves the day, from the trip's primary zone, at every level: it is implied by
   * the destination the masthead already prints and reveals nothing the link did not.
   */
  it('ships the trip zone at every level, and never a stamped today', async () => {
    for (const level of [
      SHARE_DETAIL_LEVEL.SUMMARY,
      SHARE_DETAIL_LEVEL.FULL,
      SHARE_DETAIL_LEVEL.EVERYTHING,
    ]) {
      const projection = await service.tripByCode(await shareAt(level));
      expect(projection.trip.timezone).toBe('Atlantic/Reykjavik');
      // No zone crossing on this trip, so home is wherever the primary zone is.
      expect(projection.trip.homeZone).toBe('Atlantic/Reykjavik');
      // Strict schemas make this an assertion about the CONTRACT and not just this response:
      // an added `today` would have to be declared, and declaring it is what this refuses.
      expect(Object.keys(projection.trip)).not.toContain('today');
    }
  });

  it('includes only the Everything families that are switched on', async () => {
    const projection = await service.tripByCode(
      await shareAt(SHARE_DETAIL_LEVEL.EVERYTHING, { includeBookingSecrets: true }),
    );
    // **The code travels on its row now, not in an appendix** (ADR-0213's 2026-08-30
    // amendment). The toggle is unchanged and still governs whether it exists at all —
    // what changed is where it lands, which is the row whose booking carries it.
    const ops = projection.days.flatMap((day) =>
      day.sections.flatMap((section) => section.events.flatMap((event) => event.ops ?? [])),
    );
    expect(ops).toContainEqual(
      expect.objectContaining({ kind: SHARE_OP_KIND.CODE, code: SECRET.confirmationCode }),
    );
    expect(projection.appendix?.ops).toBeUndefined();
    expect(projection.trip.travelers).toBeUndefined();
    expect(JSON.stringify(projection)).not.toContain(SECRET.noteBody);
  });

  it('publishes traveller names and never an email, even at Everything', async () => {
    const projection = await service.tripByCode(
      await shareAt(SHARE_DETAIL_LEVEL.EVERYTHING, { includeTravelerIdentity: true }),
    );
    // On the trip, not in a block at the foot: who is going is part of the trip's identity.
    expect(projection.trip.travelers).toEqual(expect.arrayContaining(['אסף']));
    expect(projection.appendix?.ops).toBeUndefined();
    expect(JSON.stringify(projection)).not.toContain(SECRET.email);
  });

  it('publishes only the documents chosen for this share', async () => {
    const projection = await service.tripByCode(
      await shareAt(SHARE_DETAIL_LEVEL.EVERYTHING, { withDocument: true }),
    );
    // Attached to no event, so it rides the appendix — as a `FILE` op, the same shape the
    // rows carry, rather than a per-family list of its own.
    expect(projection.appendix?.ops).toEqual([
      {
        kind: SHARE_OP_KIND.FILE,
        handle: documentId,
        title: 'הזמנת הדירה.pdf',
        mimeType: 'application/pdf',
      },
    ]);
    expect(JSON.stringify(projection)).not.toContain(otherDocumentId);
  });

  it('derives a route and a day title from real places, with no authored title anywhere', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    expect(projection.trip.routeLabels).toEqual(['רייקיאוויק', 'Zip line']);
    // **The kind and its values, never a sentence** (ADR-0213's 2026-08-30 amendment). The
    // words are each renderer's, so what the projection owes is the shape they key off.
    // Day one holds the trip's only flight and is its first day with anything on it, so it
    // is the way out — named by where the trip is GOING, not by the airport it lands at.
    expect(projection.days[0].title).toEqual({
      kind: SHARE_DAY_KIND.FLIGHT_OUT,
      to: 'Iceland',
    });
    expect(projection.days[0].summary).toEqual({
      kind: SHARE_DAY_SUMMARY_KIND.EVENTS,
      titles: ['נחיתה בקפלוויק', 'כניסה לדירה'],
    });
    expect(projection.narrative.source).toBe('deterministic');
  });

  // **The record is what happened** (ADR-0241 §6 and 6A.1; spec 3b). The fixture's two hard
  // rows count (nobody skipped them) and its soft rows were never marked `היינו`, so the record,
  // and the past-tense narrative written from it, hold the landing and the zip line alone.
  it('projects the record, and tells its narrative in the past tense', async () => {
    const generate = vi.fn().mockResolvedValue(null);
    const generator: ItineraryNarrativeGenerator = {
      provider: 'test',
      model: 'test',
      skillVersions: { planned: 'v1', retrospective: 'v1-past' },
      generate,
    };
    const withModel = new SharingProjectionService(
      prisma,
      new ItineraryNarrativeService(prisma, generator),
      noEnrichment(),
    );
    const share = await withModel.requireActiveShare(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));

    const book = await withModel.project(share, 'he', { record: true });
    expect(
      book.days.map((day) => day.sections.flatMap((section) => section.events.map((e) => e.title))),
    ).toEqual([['נחיתה בקפלוויק'], ['אומגה']]);
    const [past] = generate.mock.calls.at(-1)!;
    expect(past.tense).toBe(NARRATIVE_TENSE.RETROSPECTIVE);
    expect(
      past.days.map((day: { ordinal: number; events: { title: string }[] }) => [
        day.ordinal,
        day.events.map((event) => event.title),
      ]),
    ).toEqual([
      [1, ['נחיתה בקפלוויק']],
      [2, ['אומגה']],
    ]);
    expect(past.routeLabels).toEqual(['רייקיאוויק', 'Zip line']);

    await withModel.project(share, 'he');
    const [planned] = generate.mock.calls.at(-1)!;
    expect(planned).not.toHaveProperty('tense');
    expect(JSON.stringify(planned)).toContain('אורות הצפון');
  });

  // A skipped row is the day's `דילגנו · …`, and a note on a row that happened is the day's
  // `מה כתבנו`, lifted off the row in the order it was written. The note on nothing stays in
  // the appendix.
  it('carries what a day skipped and the notes written on its rows', async () => {
    const [aurora, zip] = await Promise.all([
      prisma.event.findFirstOrThrow({ where: { tripId, title: 'אורות הצפון' } }),
      prisma.event.findFirstOrThrow({ where: { tripId, title: 'אומגה' } }),
    ]);
    await prisma.event.update({ where: { id: aurora.id }, data: { status: 'skipped' } });
    const later = await prisma.note.create({
      data: {
        tripId,
        eventId: zip.id,
        body: 'שנייה',
        createdAt: new Date('2026-08-30T22:00:00Z'),
        createdBy: OWNER,
        updatedBy: OWNER,
      },
    });
    const earlier = await prisma.note.create({
      data: {
        tripId,
        eventId: zip.id,
        body: 'ראשונה',
        createdAt: new Date('2026-08-30T21:30:00Z'),
        createdBy: OWNER,
        updatedBy: OWNER,
      },
    });
    try {
      const share = await service.requireActiveShare(
        await shareAt(SHARE_DETAIL_LEVEL.EVERYTHING, { includeNotesAndTasks: true }),
      );
      const book = await service.project(share, 'he', { record: true });
      // 01:10 on the 30th is the night of the 29th (`sharePreviousNight`), so day one skipped it.
      expect(book.days.find((day) => day.ordinal === 1)!.skipped).toEqual(['אורות הצפון']);
      const day2 = book.days.find((day) => day.ordinal === 2)!;
      expect(day2.notes?.map((note) => note.body)).toEqual(['ראשונה', 'שנייה']);
      expect(JSON.stringify(day2.sections)).not.toContain('ראשונה');
      expect(book.appendix?.ops?.map((op) => (op.kind === 'note' ? op.title : undefined))).toEqual([
        'פתק',
      ]);

      const live = await service.project(share, 'he');
      expect(live.days.some((day) => day.skipped || day.notes)).toBe(false);
    } finally {
      await prisma.note.deleteMany({ where: { id: { in: [later.id, earlier.id] } } });
      await prisma.event.update({ where: { id: aurora.id }, data: { status: aurora.status } });
    }
  });

  // **The night before is not the morning after** (owner, 2026-08-30: _"The night part gets
  // folded at the end of the wrong day"_). The share groups by daypart and renders `night`
  // last, so a 01:10 event filed on its own calendar date printed below an evening that had
  // happened nineteen hours earlier. `SHARE_DAYPART_START_HOUR.morning` already declared
  // that the day begins at 05:00; the grouping now honours it.
  it('files a pre-dawn event on the night before, not at the foot of its own day', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));

    const titlesOn = (date: string) =>
      projection.days
        .find((day) => day.date === date)
        ?.sections.flatMap((section) => section.events.map((event) => event.title)) ?? [];

    expect(titlesOn('2026-08-29')).toContain('אורות הצפון');
    expect(titlesOn('2026-08-30')).not.toContain('אורות הצפון');
  });

  // **A BOOKED STOP PUBLISHES WHERE IT IS** (owner, 2026-09-05: close the gap _"even if they
  // change the live sharing page"_). `Event.placeId` is cleared on every linked row (ADR-0048),
  // so a reader looking at a booked hotel, restaurant or ticket got its title, its type and its
  // clock — and no name, no address, no description and no map link. Four fields, all four
  // absent, on exactly the rows somebody needs in order to turn up.
  it('gives a booked row its place, address and map link', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const zip = projection.days
      .flatMap((day) => day.sections.flatMap((section) => section.events))
      .find((event) => event.title === 'אומגה');

    expect(zip?.placeName).toBe('Zip line');
    expect(zip?.mapUrl).toContain('maps');
    // The row still says what it IS as well as where — the two are not alternatives.
    expect(zip?.bookingType).toBe('activity');
  });

  // **A booked stop is a stop** (owner, 2026-09-05: _"the first stop of the day doesn't include
  // the first or last event if it's a booking … also in the live sharing"_). ADR-0048 puts a
  // linked event's place on its BOOKING and clears the event's own column, so a projection
  // reading `event.placeId` sees nothing at every hotel, restaurant and ticket on the trip —
  // and names the day after whatever unbooked stops happen to sit between them.
  it('names a day by its booked stops, whose place lives on the booking', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    const day = projection.days.find((d) => d.date === '2026-08-30');
    // The booked activity is the day's FIRST stop — the position the owner's report is about,
    // and the one a cleared `event.placeId` silently dropped, leaving the day named by the
    // single unbooked stop after it.
    expect(day?.title).toEqual({
      kind: SHARE_DAY_KIND.ROUTE,
      from: 'Zip line',
      to: 'רייקיאוויק',
    });
  });

  // **The route is where the trip WAS, not the airports it passed through** (owner, on the
  // PDF masthead: _"Seems very redundant"_). The flight's endpoints are on its booking, so
  // before this a trip's strip opened and closed on two airport names.
  it('builds the route from settled stops, skipping transport endpoints', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    expect(projection.trip.routeLabels).toEqual(['רייקיאוויק', 'Zip line']);
    expect(projection.trip.routeLabels).not.toContain('קפלוויק');
  });

  // `routeLabels` is capped at `MAX_ROUTE_LABELS`; the masthead was printing its length as
  // the trip's `אזורים` count, so a long trip reported eight however many it visited.
  it('counts the whole route, not the capped strip', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
    expect(projection.trip.routeStopCount).toBe(2);
  });

  // A booking states its kind, and the kind is what a renderer captions a row from. Nothing
  // operational travels with it — that stays behind Everything's appendix.
  it('carries a booking type, and nothing else off the booking', async () => {
    const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    const arrival = projection.days
      .flatMap((day) => day.sections.flatMap((section) => section.events))
      .find((event) => event.title === 'נחיתה בקפלוויק');

    expect(arrival?.bookingType).toBe('flight');
    expect(JSON.stringify(projection)).not.toContain(SECRET.confirmationCode);
  });

  // **A line the server composed cannot be allowed to sniff its own direction** (ADR-0118;
  // the owner's report that route arrows pointed the wrong way when the stops were Latin).
  // The projection is where both renderers get these strings, so the isolates are asserted
  // here rather than once per renderer.
  describe('bidi isolation', () => {
    // **The trip title is the one line the server still composes**, because a generated
    // narrative replaces it with prose and there is no kind to give that. Day titles moved
    // out: they are now a kind plus its values, and each renderer isolates them itself —
    // which is why those assertions are the renderers' and this one is not.
    it('titles the trip by its NAME, isolated, and not by a route', async () => {
      const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));

      // **The trip's own name** (ADR-0213's 2026-08-30 amendment; owner: _"Why נתב״ג to
      // Frankfurt?? What does it have to do with anything?"_). `fallbackTripTitle` composed
      // first-stop → last-stop, and on any trip you fly to both ends are transit airports.
      // A person already named this trip; that name is what they call it.
      expect(projection.narrative.title).toBe(`${FSI}${TRIP_NAME}${PDI}`);
      expect(plain(projection.narrative.title)).toBe(TRIP_NAME);
      expect(projection.narrative.title).not.toContain('←');
    });

    // A day ships raw values now, so the guarantee the renderers depend on is that nothing
    // arrives pre-wrapped — an isolate applied twice is what puts a stray control character
    // inside a value a renderer then isolates again.
    it('ships day values raw, for the renderer to isolate', async () => {
      const projection = await service.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.SUMMARY));
      expect(JSON.stringify(projection.days)).not.toContain(FSI);
      expect(JSON.stringify(projection.days)).not.toContain(PDI);
    });
  });

  it('makes a revoked code indistinguishable from one that never existed', async () => {
    const code = await shareAt(SHARE_DETAIL_LEVEL.FULL);
    await prisma.tripShare.updateMany({ where: { code }, data: { revokedAt: new Date() } });

    await expect(service.tripByCode(code)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.tripByCode('zzzzzzzz')).rejects.toBeInstanceOf(NotFoundException);
  });

  /**
   * **The three defects the shipped page showed on the owner's own trip** (ADR-0213's
   * 2026-08-30 amendment). Its own trip, because each needs a shape the fixture above
   * deliberately does not have: two chained flight legs, a stay whose check-in sorts
   * between them, and a note attached to nothing.
   */
  describe('a journey, a stay and what is attached to what', () => {
    let journeyTripId = '';
    let checkInEventId = '';

    beforeAll(async () => {
      const trip = await prisma.trip.create({
        data: {
          name: "איסלנד '26",
          destination: 'איסלנד',
          startDate: new Date('2026-09-11'),
          endDate: new Date('2026-09-12'),
          timezone: 'Atlantic/Reykjavik',
          createdBy: OWNER,
          updatedBy: OWNER,
        },
      });
      journeyTripId = trip.id;
      await prisma.membership.create({
        data: { tripId: trip.id, userId: OWNER, role: 'admin' },
      });

      const place = (name: string) =>
        prisma.place.create({
          data: { tripId: trip.id, name, timezone: 'UTC', updatedBy: OWNER },
        });
      const [tlv, vie, kef, hotel] = await Promise.all([
        place('נמל התעופה בן גוריון'),
        place('נמל התעופה הבינלאומי של וינה'),
        place('נמל התעופה הבינלאומי קפלאוויק'),
        place('Gissurarbud 5'),
      ]);

      const leg = async (from: string, to: string, startsAt: string, endsAt: string) => {
        const booking = await prisma.booking.create({
          data: {
            tripId: trip.id,
            type: 'flight',
            title: 'טיסה',
            fromPlaceId: from,
            toPlaceId: to,
            updatedBy: OWNER,
          },
        });
        return prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date('2026-09-11'),
            title: 'טיסה',
            kind: 'hard',
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
            bookingId: booking.id,
            updatedBy: OWNER,
          },
        });
      };
      await leg(tlv.id, vie.id, '2026-09-11T14:30:00Z', '2026-09-11T18:15:00Z');

      // **The row that made the report.** Its 17:00 check-in sorts between the two legs,
      // and its 17:00→13:00 span reads backwards because it crosses midnight.
      const stayBooking = await prisma.booking.create({
        data: {
          tripId: trip.id,
          type: 'hotel',
          title: 'Gissurarbud 5',
          confirmationCode: 'HMXXJZ2FCT',
          provider: 'Airbnb',
          placeId: hotel.id,
          updatedBy: OWNER,
        },
      });
      const checkIn = await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-11'),
          title: 'Gissurarbud 5',
          kind: 'hard',
          startsAt: new Date('2026-09-11T17:00:00Z'),
          endsAt: new Date('2026-09-12T13:00:00Z'),
          placeId: hotel.id,
          bookingId: stayBooking.id,
          updatedBy: OWNER,
        },
      });
      checkInEventId = checkIn.id;
      await leg(vie.id, kef.id, '2026-09-11T19:00:00Z', '2026-09-11T23:20:00Z');

      await prisma.note.createMany({
        data: [
          {
            tripId: trip.id,
            title: 'חניה בצד המערבי',
            eventId: checkIn.id,
            createdBy: OWNER,
            updatedBy: OWNER,
          },
          // Attached to nothing — the packing list, and the row the shipped page published
          // under a toggle promising `רק תוכן שמחובר למסלול`.
          { tripId: trip.id, title: 'נעלי הליכה', createdBy: OWNER, updatedBy: OWNER },
        ],
      });
    });

    afterAll(async () => {
      if (journeyTripId) await prisma.trip.deleteMany({ where: { id: journeyTripId } });
    });

    const project = async (
      sensitive: Partial<{ includeNotesAndTasks: boolean; includeBookingSecrets: boolean }> = {},
    ) => {
      const code = generatePublicCode();
      await prisma.tripShare.deleteMany({ where: { tripId: journeyTripId } });
      await prisma.tripShare.create({
        data: {
          tripId: journeyTripId,
          code,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.EVERYTHING,
            sensitive: {
              bookingSecrets: sensitive.includeBookingSecrets ?? false,
              notesAndTasks: sensitive.includeNotesAndTasks ?? false,
              travelerIdentity: false,
            },
            documentIds: [],
          }),
          detailLevel: SHARE_DETAIL_LEVEL.EVERYTHING,
          includeBookingSecrets: sensitive.includeBookingSecrets ?? false,
          includeNotesAndTasks: sensitive.includeNotesAndTasks ?? false,
          includeTravelerIdentity: false,
          createdBy: OWNER,
        },
      });
      return service.tripByCode(code);
    };

    it('makes two chained legs one journey, and names the wait between them', async () => {
      const rows = (await project()).days[0].sections.flatMap((section) => section.events);

      // One row for the pair, not two — and not three, which is what the shipped page drew
      // once the check-in had sorted itself into the middle.
      const journeys = rows.filter((event) => event.legs);
      expect(journeys).toHaveLength(1);
      expect(journeys[0].legs).toHaveLength(2);

      // 18:15 to 19:00. The gap is derived, never stored — which is why the half-built
      // `layoverMinutes` column written for this was reverted rather than migrated.
      expect(journeys[0].legs?.[0].layoverMinutes).toBeUndefined();
      expect(journeys[0].legs?.[1].layoverMinutes).toBe(45);

      // The journey carries the WHOLE span: the first leg's departure and the last leg's
      // arrival, so a renderer ignoring `legs` still shows one true row.
      expect(journeys[0].startLabel).toBe('14:30');
      expect(journeys[0].endLabel).toBe('23:20');
      // **And so does `time`, which is the field a renderer actually spells** (2026-09-01).
      // `endLabel` was overridden for the journey and `time` was not, so it still described
      // leg one — invisible on the reader page, which derived its own span, and printed on
      // paper, which obeys the contract. Asserting the pair together is what stops one of
      // them going stale again.
      expect(journeys[0].time).toEqual({
        label: '14:30',
        endLabel: '23:20',
        meaning: TIME_MEANING.EXACT,
      });
    });

    /**
     * **The reported case: a red-eye whose second leg lands on the next calendar day**
     * (owner, 2026-08-30: _"Sometimes journeys with layovers aren't recognized properly, for
     * example when it crosses a day"_).
     *
     * The chain condition never had anything to do with the calendar — only the loop did:
     * `withJourneys` walked one day's own events, so the two legs of exactly the flight most
     * likely to HAVE a layover were two unrelated rows on two different days. The pass now
     * runs over the whole trip, and the journey belongs to the day it departs on.
     */
    it('chains a journey whose second leg lands on the next day', async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'לילה באוויר',
          destination: 'Iceland',
          startDate: new Date('2026-09-11'),
          endDate: new Date('2026-09-12'),
          timezone: 'UTC',
          createdBy: OWNER,
          updatedBy: OWNER,
        },
      });
      await prisma.membership.create({ data: { tripId: trip.id, userId: OWNER, role: 'admin' } });
      const place = (name: string) =>
        prisma.place.create({ data: { tripId: trip.id, name, timezone: 'UTC', updatedBy: OWNER } });
      const [tlv, vie, kef] = await Promise.all([place('TLV'), place('VIE'), place('KEF')]);

      const leg = async (
        from: string,
        to: string,
        date: string,
        startsAt: string,
        endsAt: string,
      ) => {
        const booking = await prisma.booking.create({
          data: {
            tripId: trip.id,
            type: 'flight',
            title: 'טיסה',
            fromPlaceId: from,
            toPlaceId: to,
            updatedBy: OWNER,
          },
        });
        await prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date(date),
            title: 'טיסה',
            kind: 'hard',
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
            bookingId: booking.id,
            updatedBy: OWNER,
          },
        });
      };
      // Departs 22:40 on the 11th, lands 01:15 on the 12th — the two legs are on two days.
      await leg(tlv.id, vie.id, '2026-09-11', '2026-09-11T22:40:00Z', '2026-09-12T01:15:00Z');
      await leg(vie.id, kef.id, '2026-09-12', '2026-09-12T03:05:00Z', '2026-09-12T05:50:00Z');

      const code = generatePublicCode();
      await prisma.tripShare.create({
        data: {
          tripId: trip.id,
          code,
          createdBy: OWNER,
          detailLevel: SHARE_DETAIL_LEVEL.FULL,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.FULL,
            sensitive: NO_SENSITIVE_FIELDS,
            documentIds: [],
          }),
        },
      });
      const projection = await service.tripByCode(code);
      const rowsOf = (index: number) =>
        projection.days[index].sections.flatMap((section) => section.events);

      // One journey, on the day it DEPARTS — which is the day a reader is packing for.
      const journeys = projection.days.flatMap((day) =>
        day.sections.flatMap((section) => section.events.filter((event) => event.legs)),
      );
      expect(journeys).toHaveLength(1);
      expect(journeys[0].legs).toHaveLength(2);
      expect(rowsOf(0).filter((event) => event.legs)).toHaveLength(1);

      // 01:15 to 03:05. The wait is what the whole chain exists to name.
      expect(journeys[0].legs?.[1].layoverMinutes).toBe(110);

      // **And the day it flew through is folded into the card, not left blank** (owner,
      // 2026-08-31). It has no rows of its own — the journey took them — so it stops being a
      // card and becomes this one's `endDate`, which is what the header prints as `11–12`.
      expect(projection.days).toHaveLength(1);
      expect(projection.days[0].endDate).toBe('2026-09-12');

      // **The journey totals; a leg states its own flight time and not the clock change**
      // (ADR-0213 ninth amendment §2).
      //
      // This assertion is INVERTED from the one it replaces, on purpose. The eighth
      // amendment read the owner's "confusing" as too many numbers and removed both leg
      // fields; the owner asked the duration back the same day, and the container — not the
      // arithmetic — is what stopped a connecting flight reading as three peers.
      expect(journeys[0].durationMinutes).toBeGreaterThan(0);
      // No assertion on the journey's zone shift here: this fixture's trip is single-zone
      // (`UTC`), so an absent shift is the correct answer and asserting one would be
      // asserting the fixture rather than the rule.
      // Where it ENDS, for the container's header: the legs already spell the route out.
      expect(journeys[0].journeyTo).toBeTruthy();
      for (const leg of journeys[0].legs ?? []) {
        expect(leg.durationMinutes).toBeGreaterThan(0);
        // The shift a traveller acts on is origin-to-destination, so it stays on the
        // journey — and `SharedLeg` does not declare it, so this reads the keys.
        expect(Object.keys(leg)).not.toContain('zoneShiftMinutes');
      }

      await prisma.trip.deleteMany({ where: { id: trip.id } });
    });

    /**
     * **A nine-hour wait is not a layover, and treating it as one emptied a day** (owner,
     * 2026-08-30: _"the next flight is only at 11am to 3pm, so well after the previous day,
     * yet it shows on the prev day. The last day is then rendered empty"_).
     *
     * A journey renders on the day its first leg departs, and a 02:00 departure belongs to
     * the night before (`sharePreviousNight`) — so chaining a 02:00 arrival to an 11:00
     * departure moved the whole return two days back and left the trip's last day blank.
     */
    it('refuses to chain two legs separated by more than a layover', async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'יום שלם בשדה',
          destination: 'Iceland',
          startDate: new Date('2026-09-11'),
          endDate: new Date('2026-09-12'),
          timezone: 'UTC',
          createdBy: OWNER,
          updatedBy: OWNER,
        },
      });
      await prisma.membership.create({ data: { tripId: trip.id, userId: OWNER, role: 'admin' } });
      const place = (name: string) =>
        prisma.place.create({ data: { tripId: trip.id, name, timezone: 'UTC', updatedBy: OWNER } });
      const [kef, fra, tlv] = await Promise.all([place('KEF'), place('FRA'), place('TLV')]);
      const leg = async (from: string, to: string, date: string, a: string, b: string) => {
        const booking = await prisma.booking.create({
          data: {
            tripId: trip.id,
            type: 'flight',
            title: 'טיסה',
            fromPlaceId: from,
            toPlaceId: to,
            updatedBy: OWNER,
          },
        });
        await prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date(date),
            title: 'טיסה',
            kind: 'hard',
            startsAt: new Date(a),
            endsAt: new Date(b),
            bookingId: booking.id,
            updatedBy: OWNER,
          },
        });
      };
      // Lands 02:00, next departs 11:00 — nine hours, which is a day, not a connection.
      await leg(kef.id, fra.id, '2026-09-12', '2026-09-11T22:00:00Z', '2026-09-12T02:00:00Z');
      await leg(fra.id, tlv.id, '2026-09-12', '2026-09-12T11:00:00Z', '2026-09-12T15:00:00Z');

      const code = generatePublicCode();
      await prisma.tripShare.create({
        data: {
          tripId: trip.id,
          code,
          createdBy: OWNER,
          detailLevel: SHARE_DETAIL_LEVEL.FULL,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.FULL,
            sensitive: NO_SENSITIVE_FIELDS,
            documentIds: [],
          }),
        },
      });
      const projection = await service.tripByCode(code);
      const rowsOf = (index: number) =>
        projection.days[index].sections.flatMap((section) => section.events);

      // Two separate rows, not one journey — and crucially the LAST day still has content.
      expect(
        projection.days
          .flatMap((d) => d.sections.flatMap((x) => x.events))
          .filter((event) => event.legs),
      ).toHaveLength(0);
      expect(rowsOf(projection.days.length - 1).length).toBeGreaterThan(0);

      await prisma.trip.deleteMany({ where: { id: trip.id } });
    });

    it('lifts the stay out of the schedule and onto the day', async () => {
      const day = (await project()).days[0];
      expect(day.sleeps?.name).toBe('Gissurarbud 5');

      // And it is no longer a row, so nothing can sort between the flight legs and nothing
      // prints `17:00–13:00`.
      const rows = day.sections.flatMap((section) => section.events);
      expect(rows.map((event) => event.title)).not.toContain('Gissurarbud 5');
    });

    it('strips the airport noise the app already strips everywhere else', async () => {
      const rows = (await project()).days[0].sections.flatMap((section) => section.events);
      const journey = rows.find((event) => event.legs);
      // `shortPlaceLabel`, reached through the shared chain. With no enrichment stored
      // there is no `servedCity`, so this is rung 3 — and rung 3 alone already turns
      // `נמל התעופה הבינלאומי של וינה` into `וינה`.
      expect(plain(journey?.legs?.[0].title ?? '')).toContain('וינה');
      expect(journey?.legs?.[0].title).not.toContain('נמל התעופה');
    });

    it('publishes only the notes attached to the itinerary, and says where the rest go', async () => {
      const projection = await project({ includeNotesAndTasks: true });
      const rows = projection.days[0].sections.flatMap((section) => section.events);

      // **The privacy defect.** The toggle promises `רק תוכן שמחובר למסלול` and the query
      // was `where: { tripId }` with no linkage filter, so an unattached packing list was
      // published on the schedule. It is still published — the toggle is on — but under
      // the block that says what it is, never as itinerary content.
      // This note hangs off the CHECK-IN, and a check-in is the day's stay rather than one
      // of its rows — so it travels with the stay into the commitments block. That is the
      // one place the row's material can land once the row itself has left the schedule,
      // and it is where a reader looks for a hotel anyway.
      const attached = [
        ...rows.flatMap((event) => event.ops ?? []),
        ...projection.commitments.flatMap((row) => row.ops ?? []),
      ];
      expect(attached).toContainEqual({ kind: SHARE_OP_KIND.NOTE, title: 'חניה בצד המערבי' });
      expect(attached).not.toContainEqual(expect.objectContaining({ title: 'נעלי הליכה' }));
      expect(projection.appendix?.ops).toContainEqual(
        expect.objectContaining({ kind: SHARE_OP_KIND.NOTE, title: 'נעלי הליכה' }),
      );
      // **And the attached note is NOT here too.** The assertion this pair was missing, and
      // its absence is why the defect shipped: `buildAppendix` ran its own unfiltered
      // `where: { tripId }` queries beside `loadOps`, so EVERY note was published here —
      // the one-directional check above passed either way. The appendix is what has no
      // host, and a note with a host appears exactly once, on it.
      expect(projection.appendix?.ops).not.toContainEqual(
        expect.objectContaining({ title: 'חניה בצד המערבי' }),
      );
    });

    it('never publishes an op when its family is switched off', async () => {
      const projection = await project();
      const ops = projection.days[0].sections.flatMap((section) =>
        section.events.flatMap((event) => event.ops ?? []),
      );
      expect(ops).toHaveLength(0);
      expect(JSON.stringify(projection)).not.toContain('HMXXJZ2FCT');
      expect(JSON.stringify(projection)).not.toContain('חניה בצד המערבי');
    });

    it('lists the trip fixed points once, with the nights collapsed', async () => {
      const { commitments } = await project();
      expect(commitments.map((row) => row.bookingType)).toEqual(['flight', 'hotel', 'flight']);
      expect(commitments.every((row) => row.dayOrdinal === 1)).toBe(true);
    });

    it('keeps the check-in event reachable by id for its own ops', async () => {
      const projection = await project({ includeBookingSecrets: true });
      // The stay left the schedule, so its confirmation code has no row to sit on — it
      // travels on the day's commitment row instead of vanishing.
      expect(checkInEventId).not.toBe('');
      expect(JSON.stringify(projection)).toContain('HMXXJZ2FCT');
    });
  });
  /**
   * **The photo gate and the majority rule** (ADR-0213 / ADR-0166's 2026-08-30 amendments).
   * Both are places where a confident wrong answer is expensive and a missing answer is
   * cheap, so both are tested for what they REFUSE as much as for what they produce.
   */
  describe('what enrichment adds, and what it refuses to add', () => {
    /** The projection, with a store that answers for the trip's places. Built per test
     *  because the enrichment is the variable under test. */
    const project = async (byPlaceId: Record<string, unknown>) => {
      const withStore = new SharingProjectionService(
        prisma,
        new ItineraryNarrativeService(prisma, new DisabledItineraryNarrativeGenerator()),
        enrichmentOf(byPlaceId),
      );
      return withStore.tripByCode(await shareAt(SHARE_DETAIL_LEVEL.FULL));
    };

    const placeIds = async () =>
      (await prisma.place.findMany({ where: { tripId }, select: { id: true, name: true } })).reduce<
        Record<string, string>
      >((all, place) => ({ ...all, [place.name]: place.id }), {});

    // **The gate and the rank are `dayPhoto`'s, and they are tested where it lives** —
    // `packages/shared/src/sharing.test.ts`, since ADR-0219 §7 made the app's day head read
    // the same function. What is left here is the one thing only a projection can prove:
    // that a chosen photo, with its credit, reaches `SharedDay`.
    it('carries the credit with the photo, never the photo alone', async () => {
      const ids = await placeIds();
      const projection = await project({ [ids['Reykjavík']]: { image: imageValue(1) } });
      const photo = projection.days.find((day) => day.photo)?.photo;
      expect(photo?.credit).toContain('A. Photographer');
      expect(photo?.credit).toContain('CC BY-SA 4.0');
      expect(photo?.url).toBe('/enrichment/images/abc');
    });

    it('names a stop by what it is, in the reader language', async () => {
      const ids = await placeIds();
      const projection = await project({
        [ids['Reykjavík']]: {
          summary: { he: { value: 'בירת איסלנד ועיר הנמל שלה', lang: 'he' } },
        },
      });
      const captions = projection.days.flatMap((day) =>
        day.sections.flatMap((section) => section.events.map((event) => event.caption)),
      );
      expect(captions).toContain('בירת איסלנד ועיר הנמל שלה');
    });

    it('refuses to name a day for a region only one of its stops agrees on', async () => {
      const ids = await placeIds();
      // One stop out of several is not a day about that region, and naming it one is the
      // same confident-and-wrong move as `Stuðlagil Canyon ← Baugur Bjólfs`.
      const projection = await project({
        [ids['Reykjavík']]: { region: { he: { value: 'מיוואטן', lang: 'he' } } },
      });
      expect(projection.days.every((day) => day.title.kind !== 'region')).toBe(true);
    });
  });

  /**
   * **A row with no place must not delete the journeys around it** (owner, 2026-08-31:
   * _"between day parts, the transit line gets omitted"_).
   *
   * Reported against the dayparts and it is not a daypart bug — the sections are cut from
   * the same rows the pairing walks. `journeyLookup` used to pair `events[i - 1]` with
   * `events[i]`, so an ice cave with no address broke the chain on BOTH sides and a day with
   * three drives printed one. The fixture is that exact shape: placed → placeless → placed,
   * with a stored leg for the two ENDS and none for either adjacent pair, so the assertion
   * can only pass if the pairing skipped the middle row.
   */
  describe('the journey between two placed rows, across a row with no place', () => {
    let gapTripId = '';
    let farEventId = '';

    const A = { lat: 64.1466, lng: -21.9426 };
    const B = { lat: 63.9861, lng: -22.5654 };

    beforeAll(async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'איסלנד · מערות',
          destination: 'איסלנד',
          startDate: new Date('2026-09-11'),
          endDate: new Date('2026-09-11'),
          timezone: 'Atlantic/Reykjavik',
          createdBy: OWNER,
          updatedBy: OWNER,
          memberships: { create: [{ userId: OWNER, role: 'admin' }] },
        },
      });
      gapTripId = trip.id;

      const [near, far] = await Promise.all([
        prisma.place.create({
          data: {
            tripId: trip.id,
            name: 'רייקיאוויק',
            lat: A.lat,
            lng: A.lng,
            timezone: 'Atlantic/Reykjavik',
            updatedBy: OWNER,
          },
        }),
        prisma.place.create({
          data: {
            tripId: trip.id,
            name: 'הבלו לגון',
            lat: B.lat,
            lng: B.lng,
            timezone: 'Atlantic/Reykjavik',
            updatedBy: OWNER,
          },
        }),
      ]);

      const event = (title: string, at: string, placeId?: string) =>
        prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date('2026-09-11'),
            title,
            kind: 'soft',
            startsAt: new Date(at),
            placeId,
            updatedBy: OWNER,
          },
        });
      await event('ארוחת בוקר', '2026-09-11T08:00:00Z', near.id);
      // No place at all: the row the owner's screenshot showed, and the one that used to
      // swallow the drive on either side of it.
      await event('צפייה בזוהר הצפוני', '2026-09-11T12:00:00Z');
      const arrival = await event('הבלו לגון', '2026-09-11T16:00:00Z', far.id);
      farEventId = arrival.id;

      // The trip has no booking, so `derivedTravelMode` cannot infer a car; the seeded walk
      // is what `defaultLegTravelMode` reads to pick a mode, and the driving row is what the
      // projection then prints. Both are needed — one alone answers a different question.
      await prisma.routeLeg.createMany({
        data: [TRAVEL_MODE.WALKING, TRAVEL_MODE.DRIVING].map((mode) => ({
          key: routeLegKey(A, B, mode),
          mode,
          fromLat: A.lat,
          fromLng: A.lng,
          toLat: B.lat,
          toLng: B.lng,
          durationSeconds: mode === TRAVEL_MODE.WALKING ? 32_400 : 2_700,
          distanceMeters: 48_000,
          provider: 'test',
        })),
      });
    });

    afterAll(async () => {
      await prisma.routeLeg.deleteMany({
        where: {
          key: { in: [TRAVEL_MODE.WALKING, TRAVEL_MODE.DRIVING].map((m) => routeLegKey(A, B, m)) },
        },
      });
      if (gapTripId) await prisma.trip.deleteMany({ where: { id: gapTripId } });
    });

    it('prints the drive on the row it leads into, not nowhere', async () => {
      const code = generatePublicCode();
      await prisma.tripShare.create({
        data: {
          tripId: gapTripId,
          code,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.FULL,
            sensitive: { bookingSecrets: false, notesAndTasks: false, travelerIdentity: false },
            documentIds: [],
          }),
          detailLevel: SHARE_DETAIL_LEVEL.FULL,
          includeBookingSecrets: false,
          includeNotesAndTasks: false,
          includeTravelerIdentity: false,
          createdBy: OWNER,
        },
      });
      const projection = await service.tripByCode(code);
      const rows = projection.days.flatMap((day) =>
        day.sections.flatMap((section) => section.events),
      );

      // The far row carries it, which is what puts the line in that row's own daypart —
      // "the most fitting part of the day" in the report's words.
      const arrival = rows.find((event) => event.title.includes('הבלו לגון'));
      expect(arrival?.journey).toEqual({ mode: TRAVEL_MODE.DRIVING, minutes: 45, km: 48 });
      expect(farEventId).toBeTruthy();

      // **And exactly one row carries a journey.** A pairing that also emitted one for the
      // placeless row would satisfy the assertion above and still be wrong: there is no
      // second known point for it to be a journey TO.
      expect(rows.filter((event) => event.journey)).toHaveLength(1);
    });
  });

  /**
   * **A DAY STARTS AND ENDS AT A BED, ON EVERY NIGHT THE STAY COVERS** (ADR-0238).
   *
   * Three findings, one fixture, because they are one defect seen from three sides:
   *
   *  - **F2** the frame was read out of the one day bucket a span was FILED in, so a
   *    two-night stay framed its check-in day and neither of the others — and the check-out
   *    printed on the SECOND morning, which is the day after the one it was derived from.
   *  - **F1** the journey chain started at the day's first scheduled row and stopped at its
   *    last, so the two legs the app calls the most certain were on neither renderer.
   *  - **F3** `journeyLookup` read `event.placeId` raw, which ADR-0048 clears on every
   *    booking-backed row — so the booked dinner below resolved to nothing, the pair was
   *    skipped, and the chain carried the museum forward across it.
   *
   * The stay is a hotel BOOKING with the place on the booking and nothing on the event, which
   * is the shape every hotel in this app has and the reason F3 is load-bearing here rather
   * than a drive-by: without it the bed has no coordinates and no leg can be measured to it.
   */
  describe('a day starts and ends at a bed', () => {
    let bedTripId = '';
    let bedCode = '';

    const HOTEL = { lat: 64.1466, lng: -21.9426 };
    const MUSEUM = { lat: 64.15, lng: -21.95 };
    const DINNER = { lat: 64.16, lng: -21.9 };
    const PAIRS: [typeof HOTEL, typeof HOTEL][] = [
      [HOTEL, MUSEUM],
      [MUSEUM, DINNER],
      [DINNER, HOTEL],
    ];
    const legKeys = () =>
      PAIRS.flatMap(([from, to]) =>
        [TRAVEL_MODE.WALKING, TRAVEL_MODE.DRIVING].map((mode) => routeLegKey(from, to, mode)),
      );

    beforeAll(async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'איסלנד · לילה אמצעי',
          destination: 'איסלנד',
          startDate: new Date('2026-09-11'),
          endDate: new Date('2026-09-13'),
          timezone: 'Atlantic/Reykjavik',
          createdBy: OWNER,
          updatedBy: OWNER,
          memberships: { create: [{ userId: OWNER, role: 'admin' }] },
        },
      });
      bedTripId = trip.id;

      const place = (name: string, at: { lat: number; lng: number }) =>
        prisma.place.create({
          data: {
            tripId: trip.id,
            name,
            lat: at.lat,
            lng: at.lng,
            timezone: 'Atlantic/Reykjavik',
            updatedBy: OWNER,
          },
        });
      const [hotel, museum, dinner] = await Promise.all([
        place('מלון קליפורניה', HOTEL),
        place('המוזיאון הלאומי', MUSEUM),
        place('מסעדת הנמל', DINNER),
      ]);

      // **A stay of two nights, and the place is on the BOOKING** — ADR-0048's shape.
      const stayBooking = await prisma.booking.create({
        data: {
          tripId: trip.id,
          type: 'hotel',
          title: 'מלון קליפורניה',
          placeId: hotel.id,
          updatedBy: OWNER,
        },
      });
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-11'),
          endDate: new Date('2026-09-13'),
          title: 'מלון קליפורניה',
          // The category is what makes a check-in a FLOOR (ADR-0171's profile); a fixture
          // without it would assert the right clock for the wrong reason.
          category: 'lodging',
          kind: 'hard',
          startsAt: new Date('2026-09-11T15:00:00Z'),
          endsAt: new Date('2026-09-13T11:00:00Z'),
          bookingId: stayBooking.id,
          updatedBy: OWNER,
        },
      });

      // The middle day: an unbooked stop, then a BOOKED one. The second is F3's whole case.
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-12'),
          title: 'המוזיאון הלאומי',
          kind: 'soft',
          startsAt: new Date('2026-09-12T10:00:00Z'),
          placeId: museum.id,
          updatedBy: OWNER,
        },
      });
      const dinnerBooking = await prisma.booking.create({
        data: {
          tripId: trip.id,
          type: 'restaurant',
          title: 'מסעדת הנמל',
          placeId: dinner.id,
          updatedBy: OWNER,
        },
      });
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-12'),
          title: 'מסעדת הנמל',
          kind: 'hard',
          startsAt: new Date('2026-09-12T19:00:00Z'),
          bookingId: dinnerBooking.id,
          updatedBy: OWNER,
        },
      });

      // Both modes for every pair, for the reason the block above gives: the walk is what
      // `defaultLegTravelMode` reads to pick, and the drive is what then prints.
      await prisma.routeLeg.createMany({
        data: PAIRS.flatMap(([from, to]) =>
          [TRAVEL_MODE.WALKING, TRAVEL_MODE.DRIVING].map((mode) => ({
            key: routeLegKey(from, to, mode),
            mode,
            fromLat: from.lat,
            fromLng: from.lng,
            toLat: to.lat,
            toLng: to.lng,
            durationSeconds: mode === TRAVEL_MODE.WALKING ? 3_600 : 600,
            distanceMeters: 5_000,
            provider: 'test',
          })),
        ),
      });

      bedCode = generatePublicCode();
      await prisma.tripShare.create({
        data: {
          tripId: trip.id,
          code: bedCode,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.FULL,
            sensitive: { bookingSecrets: false, notesAndTasks: false, travelerIdentity: false },
            documentIds: [],
          }),
          detailLevel: SHARE_DETAIL_LEVEL.FULL,
          includeBookingSecrets: false,
          includeNotesAndTasks: false,
          includeTravelerIdentity: false,
          createdBy: OWNER,
        },
      });
    });

    afterAll(async () => {
      await prisma.routeLeg.deleteMany({ where: { key: { in: legKeys() } } });
      if (bedTripId) await prisma.trip.deleteMany({ where: { id: bedTripId } });
    });

    /** One share for the block: `TripShare` is unique on (tripId, policyHash), so a second
     *  one at the same level is a constraint violation rather than a second link. */
    const projectBeds = async () => {
      const projection = await service.tripByCode(bedCode);
      const dayOn = (date: string) => projection.days.find((day) => day.date === date)!;
      return { projection, dayOn };
    };

    it('frames every night the stay covers, not only the night it was filed in', async () => {
      const { dayOn } = await projectBeds();

      // The check-in day sleeps somewhere and woke nowhere this trip knows about.
      expect(dayOn('2026-09-11').wokeIn).toBeUndefined();
      expect(dayOn('2026-09-11').sleeps?.name).toBe('מלון קליפורניה');

      // **The middle night is both ends, and it names the stay ONCE** (owner, 2026-09-21:
      // _"make it read once on a middle night"_). Both ends being the same stay is precisely
      // when the head frame carries nothing the foot does not — the same name and no bound of
      // its own — so the day publishes the end it reaches, and the leg out of the bed takes
      // the name instead (asserted below).
      expect(dayOn('2026-09-12').sleeps?.name).toBe('מלון קליפורניה');
      expect(dayOn('2026-09-12').wokeIn).toBeUndefined();

      // The check-out morning woke there and sleeps nowhere.
      expect(dayOn('2026-09-13').wokeIn?.name).toBe('מלון קליפורניה');
      expect(dayOn('2026-09-13').sleeps).toBeUndefined();
    });

    it('prints the check-out on the morning you leave, and on no other', async () => {
      const { projection, dayOn } = await projectBeds();

      // **The defect, stated as the assertion that would have caught it**: the check-out used
      // to print on the 12th — the day after the span was filed — because "last night was
      // somewhere else" is true the moment the frame vanishes.
      // The middle night publishes no morning frame at all now, which is the same claim one
      // step stronger: there is no clock because there is no edge here.
      expect(dayOn('2026-09-12').wokeIn).toBeUndefined();
      expect(dayOn('2026-09-13').wokeIn?.time?.label).toBe('11:00');
      // And it is stated once, on that morning alone.
      expect(projection.days.filter((day) => day.wokeIn?.time)).toHaveLength(1);

      // The check-in is a floor and says so, on the day the run begins and nowhere else.
      expect(dayOn('2026-09-11').sleeps?.time).toEqual({
        label: '15:00',
        meaning: TIME_MEANING.NOT_BEFORE,
      });
      expect(dayOn('2026-09-12').sleeps?.time).toBeUndefined();
    });

    it('draws the leg out of the bed on the day’s first row, and the leg back on the bed', async () => {
      const { dayOn } = await projectBeds();
      const middle = dayOn('2026-09-12');
      const rows = middle.sections.flatMap((section) => section.events);

      // Out of the bed: it rides the first scheduled row, because `journey` already means
      // "the leg INTO this row" and that is exactly what the walk out of the hotel is.
      //
      // **And it names its origin**, because on a middle night the bed it leaves has no row
      // above this line — that is the one thing the dropped head frame was load-bearing for
      // (ADR-0206 §AD: a leg out of an origin nobody can see is a journey with an invisible
      // start), and `from` is where it survives.
      const museum = rows.find((event) => event.title.includes('המוזיאון'))!;
      expect(museum.journey).toEqual({
        mode: TRAVEL_MODE.DRIVING,
        minutes: 10,
        km: 5,
        from: 'מלון קליפורניה',
      });

      // …and no other leg names one: past the first row the chain is on ordinary stops, and a
      // name there would read as a drive from the row the reader can already see above it.
      expect(rows.filter((event) => event.journey?.from)).toHaveLength(1);

      // …and back into it, on the bed itself — the one new place a journey can live. It needs
      // no `from`: the row above it IS where it leaves from.
      expect(middle.sleeps?.journey).toEqual({ mode: TRAVEL_MODE.DRIVING, minutes: 10, km: 5 });
    });

    it('puts a BOOKED stop on the chain, so the drive into it is drawn', async () => {
      const { dayOn } = await projectBeds();
      const rows = dayOn('2026-09-12').sections.flatMap((section) => section.events);

      // **F3.** The dinner's place is on its booking and `Event.placeId` is null, so the old
      // resolution answered nothing: no leg into it, and the chain carried the museum forward
      // to the hotel instead. Both halves are asserted — the leg that appears, and the fact
      // that the day now measures three legs rather than one.
      const dinner = rows.find((event) => event.title.includes('מסעדת'))!;
      expect(dinner.journey).toEqual({ mode: TRAVEL_MODE.DRIVING, minutes: 10, km: 5 });
      expect(rows.filter((event) => event.journey)).toHaveLength(2);
    });
  });

  /**
   * **A CLOCK MEANS THE ZONE ITS END IS IN** (owner, 2026-09-01, with the app, the reader
   * page and the PDF side by side: _"The timezone derivation is simply wrong - see how plan
   * day doesn't agree with the times. And how the durations don't add up"_).
   *
   * The fixture is the owner's own outbound, to the minute, because every number in the
   * report is reproducible from it:
   *
   * | row                | app (correct) | sharing shipped |
   * | ------------------ | ------------- | --------------- |
   * | TLV → VIE          | `15:30–18:15` | `14:30–18:15`   |
   * | VIE → KEF          | `21:00–23:20` | `19:00–23:20`   |
   * | check-in, Iceland  | `15:00`       | `17:00`         |
   *
   * Departures are wrong by exactly that leg's own zone shift and arrivals are right, which
   * is the signature of rendering BOTH ends of a leg in the destination's zone.
   */
  describe('the zone a shared clock is printed in', () => {
    let zoneTripId = '';

    beforeAll(async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'איסלנד ׳26',
          destination: 'איסלנד',
          // **Starts the day BEFORE the flight**, which is the day the eighteenth amendment is
          // about: a day of the trip spent entirely at home, whose only zone-bearing event is
          // in Tel Aviv, on a trip whose primary zone is Iceland's.
          startDate: new Date('2026-09-10'),
          // Through the 13th, so the ambient-span case below has a middle night with a card of
          // its own and nothing else on it.
          endDate: new Date('2026-09-13'),
          // The trip's primary zone is the DESTINATION's, which is what makes the outbound
          // day the interesting one: none of its rows are in it.
          timezone: 'Atlantic/Reykjavik',
          createdBy: OWNER,
          updatedBy: OWNER,
          memberships: { create: [{ userId: OWNER, role: 'admin' }] },
        },
      });
      zoneTripId = trip.id;

      const place = (name: string, timezone: string) =>
        prisma.place.create({ data: { tripId: trip.id, name, timezone, updatedBy: OWNER } });
      const [tlv, vie, kef, hotel, home] = await Promise.all([
        place('נתב״ג', 'Asia/Jerusalem'),
        place('וינה', 'Europe/Vienna'),
        place('קפלאוויק', 'Atlantic/Reykjavik'),
        place('Gissurarbúð 5', 'Atlantic/Reykjavik'),
        place('הכרם', 'Asia/Jerusalem'),
      ]);

      // **The last dinner before you go** — a placed, non-crossing row on a day of the trip
      // that is lived in the origin's zone. It is the only voter on 2026-09-10, so that card's
      // zone is Jerusalem while the trip's primary stays Iceland's.
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-10'),
          title: 'ארוחה אחרונה בכרם',
          kind: 'soft',
          startsAt: new Date('2026-09-10T17:00:00Z'), // 20:00 Jerusalem
          endsAt: new Date('2026-09-10T19:00:00Z'),
          placeId: home.id,
          updatedBy: OWNER,
        },
      });

      const leg = async (from: string, to: string, startsAt: string, endsAt: string) => {
        const booking = await prisma.booking.create({
          data: {
            tripId: trip.id,
            type: 'flight',
            title: 'טיסה',
            fromPlaceId: from,
            toPlaceId: to,
            updatedBy: OWNER,
          },
        });
        return prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date('2026-09-11'),
            title: 'טיסה',
            kind: 'hard',
            startsAt: new Date(startsAt),
            endsAt: new Date(endsAt),
            bookingId: booking.id,
            updatedBy: OWNER,
          },
        });
      };
      // 15:30 Jerusalem → 18:15 Vienna, then 21:00 Vienna → 23:20 Reykjavík.
      await leg(tlv.id, vie.id, '2026-09-11T12:30:00Z', '2026-09-11T16:15:00Z');
      await leg(vie.id, kef.id, '2026-09-11T19:00:00Z', '2026-09-11T23:20:00Z');

      // **The check-in floor is the HOTEL's fact, not the traveller's**: 15:00 Iceland local,
      // hours before the guests actually land at 23:20. That is what makes it the sharpest
      // case for the missing place rung — the crossings say you are still in Vienna.
      const stayBooking = await prisma.booking.create({
        data: {
          tripId: trip.id,
          type: 'hotel',
          title: 'Gissurarbúð 5',
          placeId: hotel.id,
          updatedBy: OWNER,
        },
      });
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-09-11'),
          title: 'Gissurarbúð 5',
          kind: 'hard',
          startsAt: new Date('2026-09-11T15:00:00Z'),
          endsAt: new Date('2026-09-12T11:00:00Z'),
          placeId: hotel.id,
          bookingId: stayBooking.id,
          updatedBy: OWNER,
        },
      });
    });

    afterAll(async () => {
      if (zoneTripId) await prisma.trip.deleteMany({ where: { id: zoneTripId } });
    });

    const project = async () => {
      const code = generatePublicCode();
      // One row per (tripId, policyHash) — ADR-0213's tenth amendment — so a second read at
      // the same policy rotates the link rather than adding one.
      await prisma.tripShare.deleteMany({ where: { tripId: zoneTripId } });
      await prisma.tripShare.create({
        data: {
          tripId: zoneTripId,
          code,
          policyHash: sharePolicyHash({
            detailLevel: SHARE_DETAIL_LEVEL.FULL,
            sensitive: { bookingSecrets: false, notesAndTasks: false, travelerIdentity: false },
            documentIds: [],
          }),
          detailLevel: SHARE_DETAIL_LEVEL.FULL,
          includeBookingSecrets: false,
          includeNotesAndTasks: false,
          includeTravelerIdentity: false,
          createdBy: OWNER,
        },
      });
      return service.tripByCode(code);
    };

    it('prints each leg’s departure in its ORIGIN’s zone and its arrival in its destination’s', async () => {
      const projection = await project();
      const rows = projection.days.flatMap((day) =>
        day.sections.flatMap((section) => section.events),
      );
      const journey = rows.find((event) => event.legs);
      expect(journey?.legs, 'the two flights should chain into one journey').toHaveLength(2);

      // 15:30 Jerusalem, NOT 14:30 Vienna — the hour a traveller boards.
      expect(journey?.legs?.[0].startLabel).toBe('15:30');
      expect(journey?.legs?.[0].endLabel).toBe('18:15');
      // 21:00 Vienna, NOT 19:00 Reykjavík.
      expect(journey?.legs?.[1].startLabel).toBe('21:00');
      expect(journey?.legs?.[1].endLabel).toBe('23:20');

      // And the journey's own span is the first departure to the last arrival, each in its
      // own end's zone — so the header reads `15:30–23:20`.
      expect(journey?.time).toEqual({
        label: '15:30',
        endLabel: '23:20',
        meaning: TIME_MEANING.EXACT,
      });
    });

    /**
     * **THE SECOND HALF OF THE REPORT** — _"And how the durations don't add up correctly"_.
     *
     * They could not: the printed span, the total beside it and the zone-shift pill are three
     * views of one journey, and the span was being printed in the wrong zone. So this asserts
     * the identity that makes the card self-consistent rather than three specific numbers —
     *
     *     (printed arrival − printed departure) − zone shift = duration
     *
     * ⁦470⁩ wall-clock minutes from 15:30 to 23:20, a −180 shift going west, and ⁦650⁩ minutes in
     * the air and the terminal: ⁦470⁩ − (−⁦180⁩) = ⁦650⁩. Before the fix the departure printed
     * 14:30, making it ⁦530⁩ + ⁦180⁩ = ⁦710⁩ against a stated ⁦650⁩ — an hour of a reader's trust,
     * and the arithmetic the owner did by eye.
     */
    it('prints a span that reconciles with the duration and the zone shift beside it', async () => {
      const projection = await project();
      const journey = projection.days
        .flatMap((day) => day.sections.flatMap((section) => section.events))
        .find((event) => event.legs);

      const minutes = (label: string) => {
        const [h, m] = label.split(':').map(Number);
        return h * 60 + m;
      };
      expect(journey?.startLabel).toBeTruthy();
      expect(journey?.endLabel).toBeTruthy();
      expect(journey?.durationMinutes).toBeTruthy();
      expect(journey?.zoneShiftMinutes).toBeTruthy();

      const wall = minutes(journey!.endLabel!) - minutes(journey!.startLabel!);
      expect(wall - journey!.zoneShiftMinutes!).toBe(journey!.durationMinutes);
    });

    it('prints the stay’s check-in in the hotel’s own zone, not the segment you are still in', async () => {
      const projection = await project();
      const day = projection.days.find((d) => d.sleeps?.time);
      // 15:00 Iceland. The crossings put you in Vienna at that instant, which is true and is
      // not the question: the hotel's door opens at 15:00 where the hotel is.
      expect(day?.sleeps?.time?.label).toBe('15:00');
    });

    /**
     * **WHICH ZONE EACH CARD IS LIVED IN** (ADR-0213's eighteenth amendment).
     *
     * `trip.timezone` was the only zone the page had for anything about _now_, so the day
     * spent at home was marked and clocked in Iceland's. Each day now carries
     * `dayAmbientZone`, the answer every day surface in the app frames a day with, and the
     * three days here are its three rungs in order: the day's own events, the itinerary
     * segment where they abstain, and the trip primary behind both.
     */
    it('gives each day the zone it is LIVED in, not the trip’s primary', async () => {
      const projection = await project();
      const zoneOf = (date: string) => projection.days.find((day) => day.date === date)?.timezone;

      // Rung 1 — the day's own events agree: one placed dinner in Tel Aviv, and the day is
      // Tel Aviv's, whatever the trip's destination is.
      expect(zoneOf('2026-09-10')).toBe('Asia/Jerusalem');
      // Rung 1 again, on the travel day: both legs are crossings and abstain, so the hotel is
      // the only voter left and the day resolves to the bed rather than to the runway.
      expect(zoneOf('2026-09-11')).toBe('Atlantic/Reykjavik');
      // Rung 2 — nothing sits on the 12th, so the itinerary segment answers: after the last
      // crossing, that is Iceland.
      expect(zoneOf('2026-09-12')).toBe('Atlantic/Reykjavik');
    });

    it('names home as the first crossing’s origin, for the hours before day one', async () => {
      // ADR-0213's 2026-09-10 amendment: before the outbound flight the group is in Tel Aviv,
      // whatever the trip's primary zone is — the clock the masthead counts down on.
      const projection = await project();
      expect(projection.trip.homeZone).toBe('Asia/Jerusalem');
      expect(projection.trip.timezone).toBe('Atlantic/Reykjavik');
    });

    it('counts a multi-night stay as evidence on the nights it covers', async () => {
      // `Event.endDate` is what `eventsOnDate` reads for an ambient span, and it was not in
      // `SHARE_EVENT_SELECT` — a column absent from a select is not a type error, it is a day
      // with no voter quietly falling through to the trip primary. So this asserts through a
      // stay on a night that has nothing else on it at all: the 13th holds no event of its
      // own, and only the span reaches it.
      const vienna = await prisma.place.findFirstOrThrow({
        where: { tripId: zoneTripId, timezone: 'Europe/Vienna' },
      });
      const span = await prisma.event.create({
        data: {
          tripId: zoneTripId,
          date: new Date('2026-09-12'),
          endDate: new Date('2026-09-13'),
          title: 'עצירה בוינה',
          kind: 'hard',
          placeId: vienna.id,
          updatedBy: OWNER,
        },
      });
      try {
        const projection = await project();
        const zoneOf = (date: string) => projection.days.find((day) => day.date === date)?.timezone;
        expect(zoneOf('2026-09-13')).toBe('Europe/Vienna');
        // And without it the same night is the segment's, which is what the assertion above
        // is worth something against.
        await prisma.event.delete({ where: { id: span.id } });
        expect((await project()).days.find((day) => day.date === '2026-09-13')?.timezone).toBe(
          'Atlantic/Reykjavik',
        );
      } finally {
        await prisma.event.deleteMany({ where: { id: span.id } });
      }
    });
  });

  /** **A list, not the trip** (ADR-0242 §4). One kind of what the trip did, with the place
   *  facts a friend needs, and nothing a Summary share withholds for another reason. */
  describe('a list share', () => {
    let listTripId: string;
    const regionOf: Record<string, unknown> = {};

    beforeAll(async () => {
      const trip = await prisma.trip.create({
        data: {
          name: 'יפן עם החבר׳ה',
          destination: 'Japan',
          startDate: new Date('2026-10-06'),
          endDate: new Date('2026-10-13'),
          timezone: 'Asia/Tokyo',
          createdBy: OWNER,
          updatedBy: OWNER,
          memberships: { create: [{ userId: OWNER, role: 'admin' }] },
        },
      });
      listTripId = trip.id;
      tripIds.push(trip.id);
      const place = async (name: string, region: string) => {
        const row = await prisma.place.create({
          data: {
            tripId: trip.id,
            name,
            address: `${name} St 1`,
            lat: 35.6,
            lng: 139.7,
            timezone: 'Asia/Tokyo',
            updatedBy: OWNER,
          },
        });
        regionOf[row.id] = { region: { he: { value: region, lang: 'he' } } };
        return row.id;
      };
      const tsukiji = await place('Tsukiji Outer Market', 'טוקיו');
      const ichiran = await place('Ichiran Shibuya', 'טוקיו');
      const sushiDai = await place('Sushi Dai', 'טוקיו');
      const nishiki = await place('Nishiki Market', 'קיוטו');
      const shrine = await place('Meiji Jingu', 'טוקיו');
      const row = (
        title: string,
        at: string,
        placeId: string,
        extra: {
          kind?: 'hard' | 'soft';
          status?: 'planned' | 'done' | 'skipped';
          category?: 'food' | 'sightseeing';
        } = {},
      ) =>
        prisma.event.create({
          data: {
            tripId: trip.id,
            date: new Date(at.slice(0, 10)),
            startsAt: new Date(at),
            title,
            placeId,
            kind: extra.kind ?? 'soft',
            status: extra.status ?? 'done',
            category: extra.category ?? 'food',
            updatedBy: OWNER,
          },
        });
      await row('שוק צוקיג׳י', '2026-10-06T23:30:00.000Z', tsukiji);
      await row('Ichiran', '2026-10-07T04:00:00.000Z', ichiran);
      await row('סושי דאי', '2026-10-08T22:00:00.000Z', sushiDai, { status: 'skipped' });
      await row('ארוחה שלא סומנה', '2026-10-09T10:00:00.000Z', ichiran, { status: 'planned' });
      // Hard counts unless skipped: a reservation that was never marked still happened.
      await row('שוק נישיקי', '2026-10-10T02:00:00.000Z', nishiki, {
        kind: 'hard',
        status: 'planned',
      });
      await row('מקדש מייג׳י', '2026-10-07T01:00:00.000Z', shrine, { category: 'sightseeing' });
      // A booked restaurant with no category of its own: the memory Home files it under food
      // by its booking, so the list must too (`recordCategory`). ADR-0048 puts its place on
      // the booking and leaves the event's own column null.
      const afuri = await place('Afuri Ebisu', 'טוקיו');
      const afuriBooking = await prisma.booking.create({
        data: {
          tripId: trip.id,
          type: 'restaurant',
          title: 'Afuri',
          placeId: afuri,
          updatedBy: OWNER,
        },
      });
      await prisma.event.create({
        data: {
          tripId: trip.id,
          date: new Date('2026-10-07'),
          startsAt: new Date('2026-10-07T09:00:00.000Z'),
          title: 'Afuri',
          bookingId: afuriBooking.id,
          kind: 'hard',
          updatedBy: OWNER,
        },
      });
    });

    const listAt = async () => {
      const code = generatePublicCode();
      await prisma.tripShare.deleteMany({ where: { tripId: listTripId } });
      const summary = {
        detailLevel: SHARE_DETAIL_LEVEL.SUMMARY,
        sensitive: NO_SENSITIVE_FIELDS,
        documentIds: [],
      };
      await prisma.tripShare.create({
        data: {
          tripId: listTripId,
          code,
          policyHash: sharePolicyHash({ ...summary, scope: { category: EVENT_CATEGORY.FOOD } }),
          detailLevel: SHARE_DETAIL_LEVEL.SUMMARY,
          scopeCategory: EVENT_CATEGORY.FOOD,
          createdBy: OWNER,
        },
      });
      return code;
    };
    const withRegions = () =>
      new SharingProjectionService(
        prisma,
        new ItineraryNarrativeService(prisma, new DisabledItineraryNarrativeGenerator()),
        enrichmentOf(regionOf),
      );

    it('holds what happened of its kind, in visit order, grouped by city', async () => {
      const page = await withRegions().byCode(await listAt());
      expect(page.status).toBe('list');
      if (page.status !== 'list') return;
      expect(page.category).toBe(EVENT_CATEGORY.FOOD);
      expect(page.groups.map((group) => group.region)).toEqual(['טוקיו', 'קיוטו']);
      expect(page.groups.map((group) => group.rows.map((r) => r.title))).toEqual([
        ['שוק צוקיג׳י', 'Ichiran', 'Afuri'],
        ['שוק נישיקי'],
      ]);
      const [first] = page.groups[0].rows;
      expect(first.placeName).toBe('Tsukiji Outer Market');
      expect(first.mapUrl).toContain('Tsukiji');
      // None of these rows stored a glyph: a category still gives one (ADR-0219).
      expect(first.icon).toBe(iconForCategory(EVENT_CATEGORY.FOOD));
    });

    it('carries no clock, address line, day or anything operational', async () => {
      const page = await withRegions().byCode(await listAt());
      const json = JSON.stringify(page);
      for (const key of ['startLabel', 'time', 'address', 'daypart', 'ops', 'journey', 'days']) {
        expect(json).not.toContain(`"${key}"`);
      }
      expect(json).not.toContain('09:30');
    });

    it('has no headings when the list is in one city', async () => {
      const page = await service.byCode(await listAt());
      if (page.status !== 'list') throw new Error('expected a list');
      expect(page.groups).toHaveLength(1);
      expect(page.groups[0].region).toBeUndefined();
    });

    it('is a link and never paper', async () => {
      const code = await listAt();
      await expect(service.tripByCode(code)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.requireTripShare(code)).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
