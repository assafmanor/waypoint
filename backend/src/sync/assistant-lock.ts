import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  accessAllows,
  CHANGE_ACTION,
  ENTITY_TYPE,
  ERROR_CODE,
  EVENT_KIND,
  type EntityType,
} from '@waypoint/shared';
import { assistantAccess } from '../assistant/assistant-access';
import {
  currentAssistant,
  type AssistantContext,
  type GrantableEntity,
  type GrantItem,
} from '../assistant/assistant-context';
import type { ChangeOp } from './change.service';

type Tx = Prisma.TransactionClient;
type ItemKey = `${string}:${string}`;
interface ProtectedRow {
  entityType: EntityType;
  bookingId: string | null;
  json: string;
}

const keyOf = (item: { entityType: string; entityId: string }): ItemKey =>
  `${item.entityType}:${item.entityId}`;

/** Never written by an assistant without an approval, whatever the row says. No grant can name
 *  a membership, so for that one it is never. */
const ALWAYS_LOCKED = new Set<string>([ENTITY_TYPE.BOOKING, ENTITY_TYPE.MEMBERSHIP]);

/** Hosted rows that Postgres cascades away with their booking. */
const BOOKING_DEPENDENTS = new Set<string>([
  ENTITY_TYPE.NOTE,
  ENTITY_TYPE.TASK,
  ENTITY_TYPE.DOCUMENT_ATTACHMENT,
]);

/** Hosted rows that are not the commitment itself, so an assistant may add and edit them like any
 *  other. Deleting one still takes a yes. Empty this to lock them again. */
const OPEN_ON_BOOKING = new Set<string>([ENTITY_TYPE.NOTE, ENTITY_TYPE.TASK]);

/**
 * **The booking lock** (ADR-0245): what an assistant may not write unless a person approved it.
 *
 * It compares the trip's protected ROWS before and after the write instead of trusting what the
 * caller says it changed. `BookingsService.update` rewrites a hard event and `setStatus` never
 * checks for one, so a rule on the declared operation would miss exactly the paths that matter.
 *
 * Call `open` under the trip's lock and before the write, `verify` after it in the same
 * transaction, and `settle` once it has committed.
 */
export class AssistantLock {
  private settled: (string | null)[] = [];

  private constructor(
    private readonly tx: Tx,
    private readonly tripId: string,
    readonly assistant: AssistantContext,
    private readonly before: Map<ItemKey, ProtectedRow>,
  ) {}

  /** `undefined` when a person is acting, which costs nothing. */
  static async open(
    tx: Tx,
    tripId: string,
    actorUserId: string,
  ): Promise<AssistantLock | undefined> {
    const assistant = currentAssistant();
    if (!assistant) return undefined;
    const { grant } = assistant;
    const needed = grant?.kind === 'approval' ? 'bookings' : 'plans';
    if (
      !accessAllows(assistantAccess(), needed) ||
      actorUserId !== assistant.userId ||
      (grant && grant.tripId !== tripId)
    ) {
      throw notAllowed();
    }
    if (grant) {
      const current = await readVersions(tx, tripId, grant.items);
      if (grant.items.some((item, i) => item.version !== current[i])) throw stale();
    }
    return new AssistantLock(tx, tripId, assistant, await protectedRows(tx, tripId));
  }

  async verify(ops: Pick<ChangeOp, 'entityType' | 'entityId' | 'action'>[]): Promise<void> {
    const { grant } = this.assistant;
    const granted = new Set(grant?.items.map(keyOf));
    const approved = grant?.kind === 'approval' ? granted : new Set<ItemKey>();
    const after = await protectedRows(this.tx, this.tripId, this.before);

    const cascadedFromApproved = (row: ProtectedRow): boolean => {
      if (!row.bookingId || !BOOKING_DEPENDENTS.has(row.entityType)) return false;
      const booking = keyOf({ entityType: ENTITY_TYPE.BOOKING, entityId: row.bookingId });
      return approved.has(booking) && !after.has(booking);
    };

    const created = new Set(ops.filter((op) => op.action === CHANGE_ACTION.CREATE).map(keyOf));
    const openEdit = (key: ItemKey, was?: ProtectedRow, is?: ProtectedRow): boolean => {
      if (!OPEN_ON_BOOKING.has((is ?? was)!.entityType)) return false;
      // An undo may take back its own note. Moving one on or off a booking is not an edit.
      if (!was || !is) return granted.has(key) || (!!is && created.has(key));
      return was.bookingId === is.bookingId;
    };

    for (const key of new Set([...this.before.keys(), ...after.keys()])) {
      const was = this.before.get(key);
      const is = after.get(key);
      if (was?.json === is?.json) continue;
      if (was?.entityType === ENTITY_TYPE.TRIP) throw notAllowed(); // no approval covers these
      if (approved.has(key)) continue;
      if (was && !is && cascadedFromApproved(was)) continue;
      if (openEdit(key, was, is)) continue;
      throw approvalRequired();
    }

    for (const op of ops) {
      if (ALWAYS_LOCKED.has(op.entityType) && !approved.has(keyOf(op))) throw approvalRequired();
    }

    const deleted = ops.filter((op) => op.action === CHANGE_ACTION.DELETE);
    if (deleted.some((op) => !granted.has(keyOf(op)))) throw approvalRequired();
    if (grant?.kind === 'undo') await this.assertCreatedBy(grant.undoesRequestId, deleted);

    if (grant) this.settled = await readVersions(this.tx, this.tripId, grant.items);
  }

  /** The row that owns this request's changes. Written here so that it exists exactly when a
   *  change does. */
  async recordRequest(): Promise<string> {
    const { requestId: id, connectionId, tool } = this.assistant;
    const request = await this.tx.assistantRequest.upsert({
      where: { id },
      create: { id, connectionId, tripId: this.tripId, tool },
      update: {},
    });
    // One request is one undo, so it stays inside one trip and one connection.
    if (request.tripId !== this.tripId || request.connectionId !== connectionId) throw notAllowed();
    return id;
  }

  /** One approval can take several service calls. Without this the second would find the
   *  first one's own write and call the approval out of date. */
  settle(): void {
    this.assistant.grant?.items.forEach((item, i) => (item.version = this.settled[i]));
  }

  private async assertCreatedBy(
    requestId: string,
    deleted: Pick<ChangeOp, 'entityType' | 'entityId'>[],
  ): Promise<void> {
    if (deleted.length === 0) return;
    const created = await this.tx.change.findMany({
      where: {
        tripId: this.tripId,
        assistantRequestId: requestId,
        action: CHANGE_ACTION.CREATE,
        assistantRequest: { connection: { userId: this.assistant.userId } },
      },
      select: { entityType: true, entityId: true },
    });
    const keys = new Set(created.map(keyOf));
    if (deleted.some((op) => !keys.has(keyOf(op)))) throw approvalRequired();
  }
}

/**
 * Every booking, every event that is hard or linked to a booking, everything attached to a
 * booking, and the places those stand on (moving a hotel's pin changes the booking). Of the
 * trip itself, every field but its name and dates.
 *
 * `since` re-reads the earlier rows by id even if they stopped qualifying, so turning a hard
 * event soft shows up as a change instead of an absence. Places are ONLY re-read: a place that
 * newly qualifies was picked, not edited. Their description is left open: it says what the
 * place is, and nothing about what was booked.
 */
async function protectedRows(
  tx: Tx,
  tripId: string,
  since?: Map<ItemKey, ProtectedRow>,
): Promise<Map<ItemKey, ProtectedRow>> {
  const earlier = (entityType: EntityType) =>
    [...(since ?? [])]
      .filter(([, row]) => row.entityType === entityType)
      .map(([key]) => key.slice(entityType.length + 1));
  const attachedOr = (entityType: EntityType) => ({
    tripId,
    OR: [{ bookingId: { not: null } }, { id: { in: earlier(entityType) } }],
  });
  const lockedEvent = { OR: [{ kind: EVENT_KIND.HARD }, { bookingId: { not: null } }] };

  const rows = new Map<ItemKey, ProtectedRow>();
  const add = (entityType: EntityType, found: { id: string; bookingId?: string | null }[]) => {
    for (const row of found) {
      rows.set(keyOf({ entityType, entityId: row.id }), {
        entityType,
        bookingId: row.bookingId ?? null,
        json: JSON.stringify(row),
      });
    }
  };

  // Listed by what is open, so a column added to `Trip` later starts out locked.
  const trip = await tx.trip.findUniqueOrThrow({
    where: { id: tripId },
    omit: { name: true, startDate: true, endDate: true, updatedAt: true, updatedBy: true },
  });
  add(ENTITY_TYPE.TRIP, [trip]);
  add(ENTITY_TYPE.BOOKING, await tx.booking.findMany({ where: { tripId } }));
  add(
    ENTITY_TYPE.EVENT,
    await tx.event.findMany({
      where: { tripId, OR: [...lockedEvent.OR, { id: { in: earlier(ENTITY_TYPE.EVENT) } }] },
    }),
  );
  add(ENTITY_TYPE.NOTE, await tx.note.findMany({ where: attachedOr(ENTITY_TYPE.NOTE) }));
  add(ENTITY_TYPE.TASK, await tx.task.findMany({ where: attachedOr(ENTITY_TYPE.TASK) }));
  add(
    ENTITY_TYPE.DOCUMENT_ATTACHMENT,
    await tx.documentAttachment.findMany({ where: attachedOr(ENTITY_TYPE.DOCUMENT_ATTACHMENT) }),
  );
  add(
    ENTITY_TYPE.PLACE,
    await tx.place.findMany({
      omit: { aiSummary: true, updatedAt: true, updatedBy: true },
      where: since
        ? { tripId, id: { in: earlier(ENTITY_TYPE.PLACE) } }
        : {
            tripId,
            OR: [
              { bookings: { some: {} } },
              { bookingsFrom: { some: {} } },
              { bookingsTo: { some: {} } },
              { events: { some: lockedEvent } },
            ],
          },
    }),
  );
  return rows;
}

type VersionRow = { id: string; version: Date };
const VERSION_READERS = {
  // Its own row only: `tripId` is the trip the grant is for.
  trip: (tx, where) =>
    tx.trip
      .findMany({ where: { AND: [{ id: where.tripId }, { id: where.id }] } })
      .then(byUpdatedAt),
  event: (tx, where) => tx.event.findMany({ where }).then(byUpdatedAt),
  booking: (tx, where) => tx.booking.findMany({ where }).then(byUpdatedAt),
  maybeItem: (tx, where) => tx.maybeItem.findMany({ where }).then(byUpdatedAt),
  place: (tx, where) => tx.place.findMany({ where }).then(byUpdatedAt),
  note: (tx, where) => tx.note.findMany({ where }).then(byUpdatedAt),
  task: (tx, where) => tx.task.findMany({ where }).then(byUpdatedAt),
  document: (tx, where) => tx.document.findMany({ where }).then(byUpdatedAt),
  travelModeOverride: (tx, where) => tx.travelModeOverride.findMany({ where }).then(byUpdatedAt),
  documentAttachment: (tx, where) =>
    tx.documentAttachment
      .findMany({ where })
      .then((rows) => rows.map((row) => ({ id: row.id, version: row.createdAt }))),
} satisfies Record<
  GrantableEntity,
  (tx: Tx, where: { tripId: string; id: { in: string[] } }) => Promise<VersionRow[]>
>;

function byUpdatedAt(rows: { id: string; updatedAt: Date }[]): VersionRow[] {
  return rows.map((row) => ({ id: row.id, version: row.updatedAt }));
}

/** Each item's version now, in the order given; `null` for a row this trip does not have. */
export async function readVersions(
  tx: Tx,
  tripId: string,
  items: GrantItem[],
): Promise<(string | null)[]> {
  const found = new Map<ItemKey, string>();
  for (const entityType of new Set(items.map((item) => item.entityType))) {
    const ids = items.filter((i) => i.entityType === entityType).map((i) => i.entityId);
    for (const row of await VERSION_READERS[entityType](tx, { tripId, id: { in: ids } })) {
      found.set(keyOf({ entityType, entityId: row.id }), row.version.toISOString());
    }
  }
  return items.map((item) => found.get(keyOf(item)) ?? null);
}

// None of these says which row it was: the message goes to the assistant.
const notAllowed = () =>
  new ForbiddenException({
    error: { code: ERROR_CODE.ASSISTANT_NOT_ALLOWED, message: 'An assistant cannot do this.' },
  });
const approvalRequired = () =>
  new ConflictException({
    error: {
      code: ERROR_CODE.ASSISTANT_APPROVAL_REQUIRED,
      message: 'This change needs the person to approve it first.',
    },
  });
const stale = () =>
  new ConflictException({
    error: {
      code: ERROR_CODE.ASSISTANT_APPROVAL_STALE,
      message: 'This item changed after the person was asked, so nothing was changed.',
    },
  });
