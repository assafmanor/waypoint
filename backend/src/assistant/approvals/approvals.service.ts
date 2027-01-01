import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type PendingApproval } from '@prisma/client';
import {
  accessAllows,
  ENTITY_TYPE,
  ERROR_CODE,
  type ApprovalItem,
  type ApprovalView,
  type ApprovalViewStatus,
  type ZoneEvidence,
} from '@waypoint/shared';
import { BookingsService } from '../../bookings/bookings.service';
import { EventsService } from '../../events/events.service';
import { MaybeItemsService } from '../../maybe-items/maybe-items.service';
import { NotesService } from '../../notes/notes.service';
import { PlacesService } from '../../places/places.service';
import { PrismaService } from '../../prisma/prisma.service';
import { readVersions } from '../../sync/assistant-lock';
import { ChangeService } from '../../sync/change.service';
import { TasksService } from '../../tasks/tasks.service';
import { toMaybeItemDto, toNoteDto, toTaskDto } from '../../trips/trips.mapper';
import { assistantAccess } from '../assistant-access';
import { currentAssistant, runAsAssistant, type GrantItem } from '../assistant-context';
import type { AssistantCaller } from '../assistant-tool';
import { ToolProblem } from '../write/tool-problem';
import { tripEvidence, type WriteTrip } from '../write/write-trip.service';
import { withCurrent, type Subject } from './approval-facts';
import {
  accessNeeded,
  type ApprovalStep,
  type HeldCall,
  type NewPlace,
  type PlannedChange,
  type StoredPlan,
} from './approval-plan';
import { attachedTo } from './attached';
import { HeldToolsService } from './held-tools.service';

type Tx = Prisma.TransactionClient;
type Channel = 'assistant' | 'page';

const WAIT_MS = 24 * 60 * 60 * 1000;
/** A run still unfinished after this was cut off, most likely by a restart. */
const SAVING_MS = 2 * 60 * 1000;
/** Each one is a question somebody has to read. */
const MAX_WAITING = 20;

const withContext = {
  include: {
    connection: { select: { name: true, revokedAt: true } },
    trip: { select: { name: true, timezone: true, assistantsAllowed: true } },
  },
} satisfies Prisma.PendingApprovalDefaultArgs;
type Row = Prisma.PendingApprovalGetPayload<typeof withContext>;

/** Another answer came first. */
class AlreadyAnswered extends Error {}

/**
 * Changes that wait for the person's yes (ADR-0245). An assistant only ever writes a question
 * here. The answer runs the operations stored with it, never anything the assistant sends
 * along with the answer.
 */
@Injectable()
export class ApprovalsService {
  private readonly logger = new Logger(ApprovalsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: ChangeService,
    private readonly bookings: BookingsService,
    private readonly events: EventsService,
    private readonly ideas: MaybeItemsService,
    private readonly notes: NotesService,
    private readonly tasks: TasksService,
    private readonly places: PlacesService,
    private readonly heldTools: HeldToolsService,
  ) {}

  /** Saves a question, or finds the same one still waiting: an assistant whose box timed out
   *  sends its request again. */
  async ask(
    caller: AssistantCaller,
    trip: WriteTrip,
    asked: unknown,
    change: PlannedChange & { call?: HeldCall },
  ): Promise<{ id: string; expiresAt: Date }> {
    const tool = currentAssistant()!.tool;
    const mine = await this.prisma.pendingApproval.findMany({
      where: { userId: caller.userId, status: 'pending', expiresAt: { gt: new Date() } },
      ...withContext,
    });
    // Through JSON, so an absent field and an `undefined` one compare equal.
    const plan = JSON.parse(JSON.stringify({ asked, ...change })) as StoredPlan;
    for (const row of mine) {
      const same =
        row.connectionId === caller.connectionId &&
        row.tripId === trip.id &&
        row.tool === tool &&
        isDeepStrictEqual(planOf(row).asked, plan.asked);
      if (same && (await this.statusOf(row)) === 'pending') return row;
    }
    if (mine.length >= MAX_WAITING) {
      throw new ToolProblem(
        'Too many changes are waiting for this person already. Ask them to answer those first.',
      );
    }
    return this.prisma.pendingApproval.create({
      data: {
        connectionId: caller.connectionId,
        userId: caller.userId,
        tripId: trip.id,
        tool,
        operations: plan as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + WAIT_MS),
      },
    });
  }

  /** `404` for someone else's request and for one that never existed, and for a trip the person
   *  has left. */
  async read(userId: string, id: string): Promise<ApprovalView> {
    return this.view(await this.mine(userId, id));
  }

  /** Everything this person can still answer, the oldest first. */
  async waitingFor(userId: string): Promise<ApprovalView[]> {
    return Promise.all((await this.waitingRows(userId)).map((row) => this.view(row)));
  }

  /** How many of those each connection asked for, by connection id. */
  async waitingByConnection(userId: string): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { connectionId } of await this.waitingRows(userId)) {
      counts.set(connectionId, (counts.get(connectionId) ?? 0) + 1);
    }
    return counts;
  }

  private async waitingRows(userId: string): Promise<Row[]> {
    const rows = await this.prisma.pendingApproval.findMany({
      where: { ...answerable(), userId, trip: { ...inTripOf(userId), assistantsAllowed: true } },
      orderBy: { createdAt: 'asc' },
      ...withContext,
    });
    const statuses = await Promise.all(rows.map((row) => this.statusOf(row)));
    return rows.filter((_, i) => statuses[i] === 'pending');
  }

  /** What one connection asked for lately, newest first. */
  async recentBy(caller: AssistantCaller, tripIds: string[]): Promise<ApprovalView[]> {
    const rows = await this.prisma.pendingApproval.findMany({
      where: {
        connectionId: caller.connectionId,
        tripId: { in: tripIds },
        createdAt: { gt: new Date(Date.now() - WAIT_MS) },
      },
      orderBy: { createdAt: 'desc' },
      take: MAX_WAITING,
      ...withContext,
    });
    return Promise.all(rows.map((row) => this.view(row)));
  }

  async approve(userId: string, id: string, via: Channel): Promise<ApprovalView> {
    const row = await this.mine(userId, id);
    if ((await this.statusOf(row)) === 'pending') {
      const { call } = planOf(row);
      await (call ? this.runCall(row, call, via) : this.run(row, via));
    }
    return this.read(userId, id);
  }

  async decline(userId: string, id: string, via: Channel): Promise<ApprovalView> {
    await this.mine(userId, id);
    await this.prisma.pendingApproval.updateMany({
      where: { ...answerable(), id, userId },
      data: { status: 'declined', answeredAt: new Date(), answeredVia: via },
    });
    return this.read(userId, id);
  }

  private async mine(userId: string, id: string): Promise<Row> {
    const row = await this.prisma.pendingApproval.findFirst({
      where: { id, userId, trip: inTripOf(userId) },
      ...withContext,
    });
    if (!row) throw new NotFoundException();
    return row;
  }

  /** The answer and the change are one transaction: a request cannot say "approved" over a trip
   *  that did not change, nor run twice. */
  private async run(row: Row, via: Channel): Promise<void> {
    const plan = planOf(row);
    const { tripId, userId } = row;
    try {
      await runAsAssistant(
        {
          connectionId: row.connectionId,
          assistantName: row.connection.name,
          userId,
          requestId: randomUUID(),
          tool: row.tool,
          grant: { kind: 'approval', tripId, items: partsOf(plan) },
        },
        async () => {
          // Ahead of the rest, because the services look places up outside the transaction. The
          // lock has already refused an outdated request by the time the first one is saved.
          const ids = await this.savePlaces(tripId, userId, plan.newPlaces);
          await this.changes.together({ tripId, actorUserId: userId }, async (tx) => {
            const { count } = await tx.pendingApproval.updateMany({
              where: { ...answerable(), id: row.id, trip: { assistantsAllowed: true } },
              data: { status: 'approved', answeredAt: new Date(), answeredVia: via },
            });
            if (count === 0) throw new AlreadyAnswered();
            await assertNothingAdded(tx, plan);
            for (const step of plan.steps) await this.take(step, tripId, userId, ids);
          });
        },
      );
    } catch (err) {
      if (err instanceof AlreadyAnswered) return;
      if (!isOutdated(err)) throw err;
      await this.prisma.pendingApproval.updateMany({
        where: { id: row.id, status: 'pending' },
        data: { status: 'stale' },
      });
    }
  }

  /** Answered first and run after, because the tools read outside a transaction. They get no
   *  grant, so the booking lock holds whatever the person approved. */
  private async runCall(row: Row, { tool, input }: HeldCall, via: Channel): Promise<void> {
    const { tripId, userId, connectionId } = row;
    const requestId = randomUUID();
    const plan = planOf(row);
    const { count } = await this.prisma.pendingApproval.updateMany({
      where: { ...answerable(), id: row.id, trip: { assistantsAllowed: true } },
      data: { status: 'approved', answeredAt: new Date(), answeredVia: via, requestId },
    });
    if (count === 0) return;
    const connection = await this.prisma.assistantConnection.findUniqueOrThrow({
      where: { id: connectionId },
    });
    const assistantName = connection.name;
    const itemIds = plan.items.map(({ view }) => view.entityId);
    const context = { connectionId, assistantName, userId, requestId, tool, itemIds };
    try {
      const result = await runAsAssistant(context, async () => {
        const ids = await this.savePlaces(tripId, userId, plan.newPlaces);
        const caller = { ...connection, connectionId, assistantName };
        return this.heldTools.run(tool, caller, { ...withSavedPlaces(input, ids), trip: tripId });
      });
      const saved = result.saved as unknown[] | undefined;
      if (!saved?.length) throw new Error('nothing in it could be saved');
      const missed = (result.notSaved as unknown[]).length;
      if (missed > 0) this.logger.warn(`${tool} was approved, but ${missed} items did not save`);
    } catch (err) {
      // Nothing was saved, so it must not say "approved". It asks again, with a fresh look at
      // whether the trip moved on.
      await this.prisma.pendingApproval.updateMany({
        where: { id: row.id, status: 'approved' },
        data: { status: 'pending', answeredAt: null, answeredVia: null, requestId: null },
      });
      throw err;
    }
    // Outside the `try`: failing here must not reopen a request that did change the trip.
    await this.prisma.pendingApproval.update({
      where: { id: row.id },
      data: { finishedAt: new Date() },
    });
  }

  /** What an approved large edit did not save, by item id. Read from the change log, which is
   *  written with each item, so it holds even when a restart cut the run short. */
  private async notSaved(row: Row): Promise<Set<string>> {
    const { status, requestId, tripId } = row;
    if (status !== 'approved' || !requestId) return new Set();
    const ids = planOf(row).items.map(({ view }) => view.entityId);
    const saved = await this.prisma.change.findMany({
      where: { tripId, assistantRequestId: requestId, entityId: { in: ids } },
      select: { entityId: true },
    });
    const done = new Set(saved.map(({ entityId }) => entityId));
    return new Set(ids.filter((id) => !done.has(id)));
  }

  private async savePlaces(
    tripId: string,
    userId: string,
    newPlaces: NewPlace[],
  ): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    for (const { ref, name, found } of newPlaces) {
      const place = found
        ? await this.places.resolvePlace(tripId, userId, {
            googlePlaceId: found.googlePlaceId,
            details: {
              name: found.primaryText,
              address: found.secondaryText,
              lat: found.lat,
              lng: found.lng,
            },
          })
        : await this.places.create(tripId, userId, { name });
      ids.set(ref, place.id);
    }
    return ids;
  }

  private async take(
    step: ApprovalStep,
    tripId: string,
    userId: string,
    placeIds: Map<string, string>,
  ): Promise<void> {
    switch (step.do) {
      case 'create-booking':
        await this.bookings.create(tripId, userId, withPlaces(step.input, placeIds));
        return;
      case 'update-booking':
        await this.bookings.update(
          tripId,
          step.bookingId,
          userId,
          withPlaces(step.input, placeIds),
        );
        return;
      case 'update-event':
        await this.events.update(
          tripId,
          step.eventId,
          userId,
          withPlaces(step.input, placeIds),
          true,
        );
        return;
      case 'delete':
        switch (step.entityType) {
          case 'booking':
            return this.bookings.remove(tripId, step.entityId, userId, true, true);
          case 'event':
            return this.events.remove(tripId, step.entityId, userId, true);
          case 'maybeItem':
            return this.ideas.remove(tripId, step.entityId, userId);
          case 'note':
            return this.notes.remove(tripId, step.entityId, userId);
          case 'task':
            return this.tasks.remove(tripId, step.entityId, userId);
        }
    }
  }

  private async statusOf(row: Row): Promise<ApprovalViewStatus> {
    if (row.status === 'approved') {
      if ((await this.notSaved(row)).size === 0) return 'approved';
      const running = !row.finishedAt && Date.now() - row.answeredAt!.getTime() < SAVING_MS;
      return running ? 'saving' : 'not_saved';
    }
    if (row.status !== 'pending') return row.status;
    if (row.expiresAt.getTime() <= Date.now()) return 'expired';
    if (
      row.connection.revokedAt ||
      !row.trip.assistantsAllowed ||
      !accessAllows(assistantAccess(), accessNeeded(row.operations))
    ) {
      return 'cancelled';
    }
    // Told before the person presses, instead of after.
    return (await this.movedOn(row)).size > 0 ? 'stale' : 'pending';
  }

  /** The rows that are no longer what the person was asked about. */
  private async movedOn(row: Row): Promise<Set<string>> {
    const parts = partsOf(planOf(row));
    const versions = await readVersions(this.prisma, row.tripId, parts);
    return new Set(parts.filter((part, i) => part.version !== versions[i]).map(keyOf));
  }

  private async view(row: Row): Promise<ApprovalView> {
    const plan = planOf(row);
    const status = await this.statusOf(row);
    return {
      id: row.id,
      assistantName: row.connection.name,
      tripId: row.tripId,
      tripName: row.trip.name,
      status,
      requestedAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      answeredAt: row.answeredAt?.toISOString() ?? null,
      items: await this.itemsOf(row, plan, status),
    };
  }

  private async itemsOf(
    row: Row,
    plan: StoredPlan,
    status: ApprovalViewStatus,
  ): Promise<ApprovalItem[]> {
    if (status === 'stale') return this.outdated(row, plan);
    const items = plan.items.map(({ view }) => view);
    if (status !== 'not_saved') return items;
    const missing = await this.notSaved(row);
    return items.map((item) => ({ ...item, saved: !missing.has(item.entityId) }));
  }

  private async outdated(row: Row, plan: StoredPlan): Promise<ApprovalItem[]> {
    const moved = await this.movedOn(row);
    const evidence = await tripEvidence(this.prisma, {
      id: row.tripId,
      timezone: row.trip.timezone,
    });
    return Promise.all(
      plan.items.map(async ({ view, parts }): Promise<ApprovalItem> => {
        const current = await this.current(view, row.tripId, evidence);
        const changed = parts.filter((part) => moved.has(keyOf(part)));
        const last =
          changed.length > 0
            ? await this.prisma.change.findFirst({
                where: {
                  tripId: row.tripId,
                  OR: changed.map(({ entityType, entityId }) => ({ entityType, entityId })),
                },
                orderBy: { seq: 'desc' },
                include: { user: { select: { displayName: true } } },
              })
            : null;
        return {
          ...view,
          fields: withCurrent(view, current, evidence),
          ...(last && {
            changedSince: {
              by: last.user.displayName,
              at: last.createdAt.toISOString(),
              deleted: !current && view.action !== 'create',
            },
          }),
        };
      }),
    );
  }

  private async current(
    { entityType, entityId }: ApprovalItem,
    tripId: string,
    { bookings, events }: ZoneEvidence,
  ): Promise<Subject | undefined> {
    const where = { id: entityId, tripId };
    switch (entityType) {
      case ENTITY_TYPE.BOOKING: {
        const booking = bookings.find(({ id }) => id === entityId);
        const event = events.find(({ bookingId }) => bookingId === entityId);
        return booking && { type: 'booking', booking, event };
      }
      case ENTITY_TYPE.EVENT: {
        const event = events.find(({ id }) => id === entityId);
        return event && { type: 'event', event };
      }
      case ENTITY_TYPE.MAYBE_ITEM: {
        const idea = await this.prisma.maybeItem.findFirst({ where });
        return idea ? { type: 'maybeItem', idea: toMaybeItemDto(idea) } : undefined;
      }
      case ENTITY_TYPE.NOTE: {
        const note = await this.prisma.note.findFirst({ where });
        return note ? { type: 'note', note: toNoteDto(note) } : undefined;
      }
      case ENTITY_TYPE.TASK: {
        const task = await this.prisma.task.findFirst({ where });
        return task ? { type: 'task', task: toTaskDto(task) } : undefined;
      }
      default:
        return undefined;
    }
  }
}

const inTripOf = (userId: string) => ({ memberships: { some: { userId } } });

/** Still open to an answer, by everything the row itself can say. */
const answerable = () =>
  ({
    status: 'pending',
    expiresAt: { gt: new Date() },
    connection: { revokedAt: null },
  }) satisfies Prisma.PendingApprovalWhereInput;

const planOf = (row: Pick<PendingApproval, 'operations'>) =>
  row.operations as unknown as StoredPlan;
const partsOf = (plan: StoredPlan): GrantItem[] =>
  plan.items.flatMap(({ parts }) => parts.map((part) => ({ ...part })));
const keyOf = ({ entityType, entityId }: GrantItem): string => `${entityType}:${entityId}`;

/** Deleting something takes what hangs on it too, and the person saw that list. */
async function assertNothingAdded(tx: Tx, plan: StoredPlan): Promise<void> {
  const seen = new Set(partsOf(plan).map(keyOf));
  const deleted = plan.items.filter(({ view }) => view.action === 'delete');
  const attached = await attachedTo(
    tx,
    deleted.flatMap(({ parts }) => parts),
  );
  if (attached.some((part) => !seen.has(keyOf(part)))) throw new Outdated();
}
class Outdated extends Error {}

/** The trip is not what it was when the person was asked. Prisma's two codes are a row, or
 *  something it points at, that is gone. */
function isOutdated(err: unknown): boolean {
  if (err instanceof Outdated) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return err.code === 'P2003' || err.code === 'P2025';
  }
  if (!(err instanceof HttpException) || err.getStatus() >= 500) return false;
  const { error } = err.getResponse() as { error?: { code?: string } };
  return error?.code !== ERROR_CODE.ASSISTANT_NOT_ALLOWED;
}

/** The same for a held call, whose places are written as `{ name, choice }`. */
function withSavedPlaces<T>(input: T, ids: Map<string, string>): T {
  return JSON.parse(JSON.stringify(input), (key, value: unknown) =>
    key === 'choice' ? (ids.get(value as string) ?? value) : value,
  ) as T;
}

/** Puts the saved places' ids where a step still has the stand-in ones. */
function withPlaces<
  T extends { placeId?: string | null; fromPlaceId?: string | null; toPlaceId?: string | null },
>(input: T, ids: Map<string, string>): T {
  const real = { ...input };
  for (const field of ['placeId', 'fromPlaceId', 'toPlaceId'] as const) {
    const id = real[field] && ids.get(real[field]);
    if (id) real[field] = id;
  }
  return real;
}
