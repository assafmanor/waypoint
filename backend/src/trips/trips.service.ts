import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  Change,
  CreateTripInput,
  InvitePreview,
  JoinTripInput,
  Membership,
  RemovedMember,
  Trip,
  TripSnapshot,
  UpdateMembershipPrefsInput,
  UpdateMembershipRoleInput,
  UpdateTripInput,
} from '@waypoint/shared';
import { accessAllows, resolveAvatarHue } from '@waypoint/shared';
import { ENTITY_TYPE, ERROR_CODE } from '@waypoint/shared';
import { EnrichmentScheduler } from '../enrichment/enrichment.scheduler';
import { FxService } from '../fx/fx.service';
import { forecastCells, WeatherService } from '../weather/weather.service';
import { EnrichmentService } from '../enrichment/enrichment.service';
import { tripToday } from '../common/trip-day.util';
import { assertTripAdmin } from '../common/trip-scope.util';
import { PrismaService } from '../prisma/prisma.service';
import { assistantAccess } from '../assistant/assistant-access';
import { currentAssistant, refuseAssistant } from '../assistant/assistant-context';
import { assistantMarksQuery, toAssistantMarkDto } from '../assistant/assistant-marks';
import { ChangeService, type ChangeOp } from '../sync/change.service';
import { generateInviteCode } from './invite.util';
import {
  toBookingDto,
  toDocumentSummaryDto,
  toEventDto,
  toInvitePreviewDto,
  toMaybeItemDto,
  toMembershipDto,
  toDocumentAttachmentDto,
  toTravelModeOverrideDto,
  toNoteDto,
  toTaskDto,
  toPlaceDto,
  toTripDto,
  toUserDto,
} from './trips.mapper';

const toDateOnly = (d: Date): string => d.toISOString().slice(0, 10);

/** A trip is "over" once its end date has passed in the trip's own timezone
 *  (ADR-0067) — that's when an invite code stops working. */
function tripHasEnded(endDate: Date, timezone: string): boolean {
  return tripToday(timezone, new Date()) > toDateOnly(endDate);
}

const inviteExpired = () =>
  new GoneException({
    error: { code: ERROR_CODE.INVITE_EXPIRED, message: 'This trip has ended.' },
  });

@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: ChangeService,
    private readonly enrichment: EnrichmentService,
    private readonly scheduler: EnrichmentScheduler,
    private readonly fx: FxService,
    private readonly weather: WeatherService,
  ) {}

  async createTrip(userId: string, input: CreateTripInput): Promise<Trip> {
    // A new trip never reaches `ChangeService`, where the lock is, so its rule is here.
    const assistant = currentAssistant();
    if (assistant && !(accessAllows(assistantAccess(), 'plans') && assistant.userId === userId)) {
      refuseAssistant();
    }
    const trip = await this.prisma.$transaction(async (tx) => {
      const created = await tx.trip.create({
        data: {
          name: input.name,
          destination: input.destination,
          destinationGooglePlaceId: input.destinationGooglePlaceId,
          destinationLat: input.destinationLat,
          destinationLng: input.destinationLng,
          destinationCountryCode: input.destinationCountryCode,
          startDate: new Date(input.startDate),
          endDate: new Date(input.endDate),
          timezone: input.timezone,
          currency: input.currency,
          icon: input.icon,
          createdBy: userId,
          updatedBy: userId,
        },
      });
      await tx.membership.create({
        data: { tripId: created.id, userId, role: 'admin' },
      });
      // A connection limited to chosen trips also gets the one it just made, and no other.
      if (assistant) {
        await tx.assistantConnection.updateMany({
          where: { id: assistant.connectionId, userId, allTrips: false },
          data: { tripIds: { push: created.id } },
        });
      }
      return created;
    });
    return toTripDto(trip);
  }

  async getTripWithMembers(tripId: string): Promise<{ trip: Trip; members: Membership[] }> {
    const [trip, members] = await this.prisma.$transaction([
      this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } }),
      this.prisma.membership.findMany({ where: { tripId } }),
    ]);
    return { trip: toTripDto(trip), members: members.map(toMembershipDto) };
  }

  /** Admin-only trip-details edit (ADR-0039), data-plane via ChangeService so it
   *  broadcasts + is offline-capable like the timeline. A partial patch that
   *  moves only one date bound is validated against the stored trip here (the
   *  shared schema only checks when both bounds are present). */
  async updateTrip(tripId: string, actorUserId: string, input: UpdateTripInput): Promise<Trip> {
    await this.assertAdmin(tripId, actorUserId);
    const before = await this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } });

    const startDate = input.startDate ?? toDateOnly(before.startDate);
    const endDate = input.endDate ?? toDateOnly(before.endDate);
    if (endDate < startDate) {
      throw new BadRequestException('endDate must not be before startDate');
    }

    const { entity } = await this.changes.mutate({
      tripId,
      actorUserId,
      entityType: ENTITY_TYPE.TRIP,
      entityId: tripId,
      action: 'update',
      before: toTripDto(before),
      after: input,
      apply: (tx) =>
        tx.trip.update({
          where: { id: tripId },
          data: {
            ...(input.name !== undefined && { name: input.name }),
            ...(input.destination !== undefined && { destination: input.destination }),
            ...(input.destinationGooglePlaceId !== undefined && {
              destinationGooglePlaceId: input.destinationGooglePlaceId,
            }),
            ...(input.destinationLat !== undefined && { destinationLat: input.destinationLat }),
            ...(input.destinationLng !== undefined && { destinationLng: input.destinationLng }),
            ...(input.destinationCountryCode !== undefined && {
              destinationCountryCode: input.destinationCountryCode,
            }),
            ...(input.icon !== undefined && { icon: input.icon }),
            ...(input.startDate !== undefined && { startDate: new Date(input.startDate) }),
            ...(input.endDate !== undefined && { endDate: new Date(input.endDate) }),
            ...(input.timezone !== undefined && { timezone: input.timezone }),
            ...(input.currency !== undefined && { currency: input.currency }),
            ...(input.assistantsAllowed !== undefined && {
              assistantsAllowed: input.assistantsAllowed,
            }),
            ...(input.assistantSecretsAllowed !== undefined && {
              assistantSecretsAllowed: input.assistantSecretsAllowed,
            }),
            updatedBy: actorUserId,
          },
        }),
    });
    return toTripDto(entity);
  }

  /** Admin-only trip deletion (ADR-0039). The delete cascades the trip's whole
   *  `Change` feed with it, so there is nothing durable to log against — instead
   *  we fan out an ephemeral `trip`/`delete` change so connected members leave
   *  the trip live. Not toast-undoable (a double-confirm guards it client-side). */
  async deleteTrip(tripId: string, actorUserId: string): Promise<void> {
    refuseAssistant(); // this delete never reaches `ChangeService`, where the lock is
    await this.assertAdmin(tripId, actorUserId);
    await this.prisma.trip.delete({ where: { id: tripId } });
    this.changes.broadcastEphemeral(tripId, this.syntheticChange(tripId, actorUserId));
    this.changes.disconnectTrip(tripId); // close every member's live stream (B-02)
  }

  /** The trip's one durable invite (ADR-0067): returns the current code, minting
   *  one only if the trip has none. Stable across calls, so opening trip-settings
   *  shows the same link rather than churning a new one each time. An ended trip
   *  hands out no link at all (ADR-0239 §5): the join route would refuse it. */
  async getOrCreateInvite(tripId: string, actorUserId: string): Promise<string> {
    await this.assertTripNotEnded(tripId);
    const existing = await this.prisma.invite.findUnique({ where: { tripId } });
    if (existing) return existing.code;
    return this.mintInvite(tripId, actorUserId);
  }

  /** Revoke + replace the trip's invite (ADR-0067): a fresh code + token overwrite
   *  the row in place, so the previously shared code stops resolving at once. */
  async rotateInvite(tripId: string, actorUserId: string): Promise<string> {
    await this.assertAdmin(tripId, actorUserId);
    await this.assertTripNotEnded(tripId);
    return this.mintInvite(tripId, actorUserId);
  }

  /** Upsert the trip's single invite row with a new code (retrying on the rare
   *  code collision against the @unique). */
  private async mintInvite(tripId: string, actorUserId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateInviteCode();
      try {
        await this.prisma.invite.upsert({
          where: { tripId },
          create: { tripId, code, createdBy: actorUserId },
          update: { code },
        });
        return code;
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') continue;
        throw err;
      }
    }
    throw new ConflictException('Could not allocate a unique invite code');
  }

  async joinByCode(userId: string, code: string, input: JoinTripInput = {}): Promise<Membership> {
    const tripId = await this.resolveActiveInvite(code);

    const blocked = await this.prisma.tripBlock.findUnique({
      where: { tripId_userId: { tripId, userId } },
    });
    if (blocked) {
      throw new ForbiddenException({
        error: {
          code: ERROR_CODE.REMOVED_FROM_TRIP,
          message: 'You were removed from this trip. Ask an admin to re-invite you.',
        },
      });
    }

    const membership = await this.prisma.membership.upsert({
      where: { tripId_userId: { tripId, userId } },
      update: { ...input },
      create: { tripId, userId, role: 'peer', ...input },
    });
    return toMembershipDto(membership);
  }

  /** Self-only — MembershipGuard already confirms `userId` is a member of `tripId` (ADR-0005). */
  async updateMembershipPrefs(
    tripId: string,
    userId: string,
    input: UpdateMembershipPrefsInput,
  ): Promise<Membership> {
    const membership = await this.prisma.membership.update({
      where: { tripId_userId: { tripId, userId } },
      data: input,
    });
    return toMembershipDto(membership);
  }

  /** Admin promotes a peer to admin (ADR-0039). Admin-only; data-plane so the
   *  roster updates live for everyone. No explicit demotion path in v1. */
  async setMemberRole(
    tripId: string,
    actorUserId: string,
    targetUserId: string,
    input: UpdateMembershipRoleInput,
  ): Promise<Membership> {
    await this.assertAdmin(tripId, actorUserId);
    const target = await this.prisma.membership.findUnique({
      where: { tripId_userId: { tripId, userId: targetUserId } },
    });
    if (!target) throw new NotFoundException('Member not found');
    if (target.role === input.role) return toMembershipDto(target); // idempotent no-op

    const { entity } = await this.changes.mutate({
      tripId,
      actorUserId,
      entityType: ENTITY_TYPE.MEMBERSHIP,
      entityId: target.id,
      action: 'update',
      before: toMembershipDto(target),
      after: toMembershipDto({ ...target, role: input.role }),
      apply: (tx) => tx.membership.update({ where: { id: target.id }, data: { role: input.role } }),
    });
    return toMembershipDto(entity);
  }

  /** Admin-only unless removing yourself (leaving the trip) — ADR-0005. Data-plane
   *  via ChangeService so the roster updates live (ADR-0039). If removing the last
   *  admin would leave the trip admin-less, another member is auto-promoted. An
   *  admin *kick* (actor ≠ target) also writes a `TripBlock` in the same transaction
   *  so the removed member can't rejoin via the live invite link (ADR-0067); a
   *  self-leave writes none. */
  async removeMember(tripId: string, actorUserId: string, targetUserId: string): Promise<void> {
    const target = await this.prisma.membership.findUnique({
      where: { tripId_userId: { tripId, userId: targetUserId } },
    });
    if (!target) throw new NotFoundException('Member not found');

    const isAdminKick = actorUserId !== targetUserId;
    if (isAdminKick) {
      await this.assertAdmin(tripId, actorUserId);
    }

    // Delete + the last-admin check/promotion run in ONE transaction, which holds
    // the per-trip advisory lock (ADR-0068). That makes the read-then-promote
    // race-safe (B-09): two concurrent removals fully serialize, so a trip is never
    // left admin-less and never double-promotes. If no admin remains but members
    // do, the earliest-joined member is promoted (ADR-0039).
    await this.changes.mutateMany<null>({
      tripId,
      actorUserId,
      apply: async (tx) => {
        await tx.membership.delete({ where: { id: target.id } });
        // An admin kick also blocks rejoin via the live invite link (ADR-0067);
        // a self-leave writes no block. In the same txn as the delete.
        if (isAdminKick) {
          await tx.tripBlock.upsert({
            where: { tripId_userId: { tripId, userId: targetUserId } },
            create: { tripId, userId: targetUserId, blockedBy: actorUserId },
            update: { blockedBy: actorUserId, blockedAt: new Date() },
          });
        }

        const ops: ChangeOp[] = [
          {
            entityType: ENTITY_TYPE.MEMBERSHIP,
            entityId: target.id,
            action: 'delete',
            before: toMembershipDto(target),
          },
        ];

        const remaining = await tx.membership.findMany({
          where: { tripId },
          orderBy: { joinedAt: 'asc' },
        });
        if (remaining.length > 0 && !remaining.some((m) => m.role === 'admin')) {
          const next = remaining[0];
          const promoted = await tx.membership.update({
            where: { id: next.id },
            data: { role: 'admin' },
          });
          ops.push({
            entityType: ENTITY_TYPE.MEMBERSHIP,
            entityId: next.id,
            action: 'update',
            before: toMembershipDto(next),
            after: toMembershipDto(promoted),
          });
        }

        return { entity: null, ops };
      },
    });

    // Evict the removed member's live WS stream (B-02) — WS membership is checked
    // only at upgrade, so without this they keep receiving the trip's changes.
    this.changes.disconnectUser(tripId, targetUserId);
  }

  /** Admin-only list of members an admin has kicked (ADR-0067) — the "Removed"
   *  section in trip-settings, the handle for re-inviting them. */
  async listBlocked(tripId: string, actorUserId: string): Promise<RemovedMember[]> {
    await this.assertAdmin(tripId, actorUserId);
    const blocks = await this.prisma.tripBlock.findMany({
      where: { tripId },
      orderBy: { blockedAt: 'desc' },
      include: { user: true },
    });
    return blocks.map((b) => ({
      userId: b.userId,
      displayName: b.user.displayName,
      avatarHue: resolveAvatarHue(b.userId, b.user.avatarHue),
      blockedAt: b.blockedAt.toISOString(),
    }));
  }

  /** Admin re-invite (ADR-0067): clear a block so the person can rejoin via the
   *  live link. Idempotent — an already-absent block is a no-op. */
  async unblockMember(tripId: string, actorUserId: string, targetUserId: string): Promise<void> {
    await this.assertAdmin(tripId, actorUserId);
    await this.prisma.tripBlock.deleteMany({ where: { tripId, userId: targetUserId } });
  }

  /** Throws 403 unless the actor is an `admin` of the trip. The check itself now lives in
   *  `common/trip-scope.util.ts`, shared with ADR-0213's sharing module; this stays as the
   *  name seven call sites in this service already read. */
  private assertAdmin(tripId: string, userId: string): Promise<void> {
    return assertTripAdmin(this.prisma, tripId, userId);
  }

  /** A non-persisted `trip`/`delete` change for the ephemeral delete broadcast. */
  private syntheticChange(tripId: string, actorUserId: string): Change {
    return {
      id: randomUUID(),
      seq: '0', // not persisted; the trip's feed is gone, so the cursor is moot
      tripId,
      actorUserId,
      entityType: ENTITY_TYPE.TRIP,
      entityId: tripId,
      action: 'delete',
      createdAt: new Date().toISOString(),
    };
  }

  /** Public preview for the join screen (ADR-0024) — code invalid, trip gone, or
   *  trip already over all read as 404/410 (nothing joinable to preview). */
  async getInvitePreview(code: string): Promise<InvitePreview> {
    const tripId = await this.resolveActiveInvite(code);
    const [trip, memberCount] = await this.prisma.$transaction([
      this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } }),
      this.prisma.membership.count({ where: { tripId } }),
    ]);
    return toInvitePreviewDto(trip, memberCount);
  }

  /** Resolve a public invite code to its trip, enforcing every join gate that is
   *  independent of the caller (ADR-0067): the code exists, the trip exists, and
   *  the trip hasn't ended. A missing code is a 404 (no existence oracle); an over
   *  trip is a 410. The code itself is the grant — there is no token to verify. */
  private async resolveActiveInvite(code: string): Promise<string> {
    const invite = await this.prisma.invite.findUnique({ where: { code } });
    if (!invite) throw new NotFoundException('Invite not found');
    const trip = await this.prisma.trip.findUnique({
      where: { id: invite.tripId },
      select: { endDate: true, timezone: true },
    });
    if (!trip) throw new NotFoundException('Invite not found');
    if (tripHasEnded(trip.endDate, trip.timezone)) throw inviteExpired();
    return invite.tripId;
  }

  /** Minting and joining answer an ended trip with the same 410, so the link the
   *  share sheet hands out and the route that reads it cannot disagree (ADR-0239 §5). */
  private async assertTripNotEnded(tripId: string): Promise<void> {
    const trip = await this.prisma.trip.findUniqueOrThrow({
      where: { id: tripId },
      select: { endDate: true, timezone: true },
    });
    if (tripHasEnded(trip.endDate, trip.timezone)) throw inviteExpired();
  }

  async listForUser(userId: string): Promise<Trip[]> {
    const trips = await this.prisma.trip.findMany({
      where: { memberships: { some: { userId } } },
      orderBy: { startDate: 'asc' },
      include: { _count: { select: { memberships: true } } },
    });
    return trips.map((t) => toTripDto(t, t._count.memberships));
  }

  /**
   * A coherent baseline + cursor (ADR-0019). Read at RepeatableRead so all
   * entity lists reflect one consistent snapshot, and read `latestSeq` FIRST so
   * the cursor can only ever be stale-*low* relative to the entities — a client
   * then harmlessly re-applies the extra change via `/changes` (idempotent). The
   * inverse (cursor ahead of the entities) is B-01's data loss, and the
   * write-side per-trip lock (ADR-0067) guarantees a visible `latestSeq` means
   * every lower `seq` has already committed, so no entity it counts is missing.
   */
  async getSnapshot(tripId: string): Promise<TripSnapshot> {
    const [
      latestChange,
      trip,
      members,
      events,
      bookings,
      documents,
      maybeItems,
      places,
      notes,
      tasks,
      documentAttachments,
      travelModeOverrides,
      assistantMarks,
    ] = await this.prisma.$transaction(
      [
        this.prisma.change.findFirst({
          where: { tripId },
          orderBy: { seq: 'desc' },
          select: { seq: true },
        }),
        this.prisma.trip.findUniqueOrThrow({ where: { id: tripId } }),
        this.prisma.membership.findMany({ where: { tripId }, include: { user: true } }),
        this.prisma.event.findMany({
          where: { tripId },
          orderBy: [{ date: 'asc' }, { sortOrder: 'asc' }],
        }),
        this.prisma.booking.findMany({ where: { tripId } }),
        this.prisma.document.findMany({ where: { tripId }, orderBy: { createdAt: 'asc' } }),
        // `id` breaks ties, so the floor every shelf ranking sits on is total
        // rather than merely usually-sorted (ADR-0151 §3).
        this.prisma.maybeItem.findMany({
          where: { tripId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.place.findMany({ where: { tripId }, orderBy: { createdAt: 'asc' } }),
        // Newest first, which is the notes screen's own order (ADR-0153 §2) — and `id`
        // breaks ties so two notes written in the same millisecond (the composer's
        // several-at-one-save case) have a stable order rather than a shuffling one.
        this.prisma.note.findMany({
          where: { tripId },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        }),
        // Oldest first, and deliberately NOT the screen's order: the tasks screen sorts by
        // urgency (brief §13), which is a derivation over `dueAt` against a clock the server
        // does not share with the reader. `createdAt` gives the client a stable base to sort
        // from; `id` breaks ties, since one save can write several tasks in a millisecond.
        this.prisma.task.findMany({
          where: { tripId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        // Oldest first, so a host's chips read in the order they were attached; `id`
        // breaks ties, since one save can write several links in the same millisecond.
        this.prisma.documentAttachment.findMany({
          where: { tripId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        // **Inside the transaction, unlike enrichment below.** An override is a trip entity with
        // its own `Change` (ADR-0206 §AM), so it belongs to the `latestSeq` coherence guarantee —
        // a declared leg that landed between the cursor read and this one would otherwise be a
        // change the client re-applies harmlessly, which is the tolerated direction, but there is
        // no reason to leave the door open. Order is stable rather than meaningful: nothing reads
        // these as a list, only as a lookup by pair.
        this.prisma.travelModeOverride.findMany({
          where: { tripId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
        assistantMarksQuery(this.prisma, tripId),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    // **Read AFTER the transaction, and deliberately outside it** (ADR-0166 §6). Two
    // reasons: it depends on the places the transaction returned, and it is not part of the
    // `latestSeq` coherence guarantee at all — enrichment carries no `seq` and is ordered
    // against nothing, so a row that landed a millisecond ago is as valid as one from
    // yesterday. Holding RepeatableRead open across a second query would buy nothing and
    // lengthen the app's most contended read.
    const { enrichments, stale } = await this.enrichment.readForPlaces(places);
    // The rates ride the same seat, and for the same two reasons (ADR-0180 §7):
    // they are a global read model with no `seq` to be coherent with, and this
    // read is also the feed's only trigger — there is no scheduler in this repo
    // and this is not a good enough reason to introduce the first one
    // (ADR-0157 §6, ADR-0166 §14). `readAndRefresh` never throws and never waits
    // on the network: it returns the stored set at whatever age it is.
    const fxRates = await this.fx.readAndRefresh();
    // The forecast rides the same seat as the rates, on the same terms and for the same two
    // reasons (ADR-0218 §6): it is a global read model with no `seq` to be coherent with, and
    // this read is its ONLY trigger — there is no controller, because `FxController` exists only
    // because a human taps refresh and nobody taps a forecast.
    const forecast = await this.weather.readAndRefresh(forecastCells(trip, places));
    // **The read is also the trigger** (§14). The join just told us which of this trip's places
    // nobody has looked up or whose values have lapsed, for no extra query — so this is where
    // backfill, TTL refresh and recovery-after-a-redeploy all happen. Synchronous and `void`:
    // the snapshot never waits on a third party, and a failing pass cannot fail this read.
    this.scheduler.scheduleMany(stale);

    return {
      trip: toTripDto(trip),
      members: members.map(toMembershipDto),
      users: members.map((m) => toUserDto(m.user)),
      events: events.map(toEventDto),
      bookings: bookings.map(toBookingDto),
      documents: documents.map(toDocumentSummaryDto),
      maybeItems: maybeItems.map(toMaybeItemDto),
      places: places.map(toPlaceDto),
      notes: notes.map(toNoteDto),
      tasks: tasks.map(toTaskDto),
      documentAttachments: documentAttachments.map(toDocumentAttachmentDto),
      travelModeOverrides: travelModeOverrides.map(toTravelModeOverrideDto),
      assistantMarks: assistantMarks.map(toAssistantMarkDto),
      enrichments,
      fxRates,
      forecast,
      latestSeq: latestChange ? latestChange.seq.toString() : '0',
    };
  }
}
