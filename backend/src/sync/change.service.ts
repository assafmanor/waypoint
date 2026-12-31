import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Change, ChangeAction } from '@waypoint/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AssistantLock } from './assistant-lock';
import { toChangeDto } from './change.mapper';
import { SyncGateway } from './sync.gateway';

/** What a change carries as the entity's new state.
 *
 *  **A function form, because `after` is supposed to be the ROW and half of a row does
 *  not exist until the write runs** (field report #33). A caller that passes the input it
 *  was handed publishes exactly the fields the client already knew and omits every one the
 *  server mints — the id it generated, `createdAt`/`updatedAt`, `updatedBy` — and the
 *  receiving client merges that partial straight into its list (`applyControlChangeToList`),
 *  so a freshly created entity lands with server fields missing on every device including
 *  the author's. `mutateMany` could already build a payload from the written entity; this
 *  gives the single-entity path the same reach without restructuring the call.
 *
 *  Pass a NAMED mapper (`after: toDocumentSummaryDto`) rather than an inline arrow: an
 *  annotated function reference is what pins `T`, while two unannotated closures — this one
 *  and `apply` — leave the compiler nothing to infer it from and both land on `unknown`.
 *  An inline arrow is still fine with an explicit `mutate<Entity>(…)`. */
export type ChangePayload<T> = Record<string, unknown> | ((entity: T) => Record<string, unknown>);

export interface MutateInput<T> {
  tripId: string;
  actorUserId: string;
  entityType: string;
  entityId: string;
  action: ChangeAction;
  before?: Record<string, unknown>;
  after?: ChangePayload<T>;
  apply: (tx: Prisma.TransactionClient) => Promise<T>;
}

export interface MutateResult<T> {
  entity: T;
  change: Change;
}

/** One entity's change descriptor within a multi-entity mutation. */
export interface ChangeOp {
  entityType: string;
  entityId: string;
  action: ChangeAction;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface MutateManyInput<T> {
  tripId: string;
  actorUserId: string;
  // Applies the writes and returns the primary entity plus one op per Change to
  // record. Ops are inserted (and broadcast) in array order — put dependencies
  // first (e.g. the booking before its event).
  apply: (tx: Prisma.TransactionClient) => Promise<{ entity: T; ops: ChangeOp[] }>;
}

export interface MutateManyResult<T> {
  entity: T;
  changes: Change[];
}

/**
 * Serializes all writes for a trip on a per-trip Postgres transaction advisory
 * lock (ADR-0067). Held until the enclosing transaction commits/rolls back, so
 * concurrent mutations of the same trip queue instead of interleaving — which
 * makes `Change.seq` allocation order equal commit order and closes B-01 (a
 * higher `seq` becoming visible before a lower one commits, letting a client's
 * cursor skip the lower change forever). `hashtext` maps the cuid `tripId` to
 * the `bigint` the lock API takes; cross-trip key collisions only ever serialize
 * two unrelated trips briefly (harmless at this scale). Different trips never
 * contend.
 */
async function lockTrip(tx: Prisma.TransactionClient, tripId: string): Promise<void> {
  // Wrapped in a subselect: the driver adapter can't map the `void` return of
  // `pg_advisory_xact_lock` directly, and Postgres still evaluates the volatile
  // lock call inside the scanned subquery.
  await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${tripId}))) _lock`;
}

/**
 * This trip's newest `Change.seq` — the cursor a connected client should be holding
 * right now, so a broadcast can name its own predecessor (`prevSeq`).
 *
 * A receiving client cannot work that out for itself: `Change.seq` is a **global**
 * autoincrement, so a write to any other trip advances it and the next frame for THIS
 * trip arrives with a number that skips. The client's gap test read that skip as lost
 * frames and threw the change away (field report #32). Answering it here is exact and
 * costs one index-only read (`@@index([tripId, seq])`) inside a transaction that already
 * holds the trip's advisory lock — so nothing can insert between this read and ours.
 *
 * Called AFTER `lockTrip` and BEFORE the insert, always.
 */
async function latestTripSeq(tx: Prisma.TransactionClient, tripId: string): Promise<bigint> {
  const latest = await tx.change.findFirst({
    where: { tripId },
    orderBy: { seq: 'desc' },
    select: { seq: true },
  });
  return latest?.seq ?? 0n;
}

/**
 * The single choke point for data-plane mutations (ADR-0019): entity write + Change
 * insert commit in one transaction, and the WS broadcast fires only after commit.
 *
 * It is also where an assistant is held to the booking lock (`assistant-lock.ts`, ADR-0245):
 * every write passes here, so a mistake in an assistant tool cannot get around it.
 */
@Injectable()
export class ChangeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: SyncGateway,
  ) {}

  async mutate<T>(input: MutateInput<T>): Promise<MutateResult<T>> {
    const [entity, changeRow, prevSeq, lock] = await this.prisma.$transaction(async (tx) => {
      await lockTrip(tx, input.tripId);
      const lock = await AssistantLock.open(tx, input.tripId, input.actorUserId);
      const prevSeq = await latestTripSeq(tx, input.tripId);
      const entity = await input.apply(tx);
      await lock?.verify([input]);
      const after = typeof input.after === 'function' ? input.after(entity) : input.after;
      const changeRow = await tx.change.create({
        data: {
          tripId: input.tripId,
          actorUserId: input.actorUserId,
          entityType: input.entityType,
          entityId: input.entityId,
          action: input.action,
          before: input.before as Prisma.InputJsonValue | undefined,
          after: after as Prisma.InputJsonValue | undefined,
          assistantRequestId: await lock?.recordRequest(),
        },
      });
      return [entity, changeRow, prevSeq, lock] as const;
    });

    lock?.settle();
    const change = toChangeDto(changeRow, lock?.assistant.assistantName);
    this.gateway.broadcast(input.tripId, change, prevSeq.toString());
    return { entity, change };
  }

  /**
   * Like `mutate()`, but records several `Change` rows for one atomic write (ADR-0048):
   * the entity write plus every op's Change commit in a single transaction, and the WS
   * broadcasts fire in order only after commit. Used where one save touches multiple
   * entities — e.g. auto-creating an Event alongside its Booking (ADR-0047 §1).
   */
  async mutateMany<T>(input: MutateManyInput<T>): Promise<MutateManyResult<T>> {
    const [entity, changeRows, firstPrevSeq, lock] = await this.prisma.$transaction(async (tx) => {
      await lockTrip(tx, input.tripId);
      const lock = await AssistantLock.open(tx, input.tripId, input.actorUserId);
      const firstPrevSeq = await latestTripSeq(tx, input.tripId);
      const { entity, ops } = await input.apply(tx);
      await lock?.verify(ops);
      const assistantRequestId = ops.length > 0 ? await lock?.recordRequest() : undefined;
      const changeRows = [];
      for (const op of ops) {
        changeRows.push(
          await tx.change.create({
            data: {
              tripId: input.tripId,
              actorUserId: input.actorUserId,
              entityType: op.entityType,
              entityId: op.entityId,
              action: op.action,
              before: op.before as Prisma.InputJsonValue | undefined,
              after: op.after as Prisma.InputJsonValue | undefined,
              assistantRequestId,
            },
          }),
        );
      }
      return [entity, changeRows, firstPrevSeq, lock] as const;
    });

    lock?.settle();
    const changes = changeRows.map((row) => toChangeDto(row, lock?.assistant.assistantName));
    // Each op's predecessor is the op broadcast just before it — these rows were inserted
    // in array order under the trip lock, so within one `mutateMany` they ARE contiguous.
    let prevSeq = firstPrevSeq.toString();
    for (const change of changes) {
      this.gateway.broadcast(input.tripId, change, prevSeq);
      prevSeq = change.seq;
    }
    return { entity, changes };
  }

  /**
   * Fan out a change that is intentionally NOT persisted. Used only for trip
   * deletion (ADR-0039): the trip's own `Change` feed is cascade-deleted with
   * the trip (`onDelete: Cascade`), so there is nothing durable to log against —
   * but connected members must still be told live that the trip is gone so
   * their client can leave it. Everything else goes through `mutate()`.
   */
  broadcastEphemeral(tripId: string, change: Change): void {
    this.gateway.broadcast(tripId, change);
  }

  /** Evict a removed member's live WS sockets (B-02) — a passthrough to the
   *  gateway so domain services depend only on ChangeService (like broadcast). */
  disconnectUser(tripId: string, userId: string): void {
    this.gateway.disconnectUser(tripId, userId);
  }

  /** Close every socket for a deleted trip (B-02). */
  disconnectTrip(tripId: string): void {
    this.gateway.disconnectTrip(tripId);
  }
}
