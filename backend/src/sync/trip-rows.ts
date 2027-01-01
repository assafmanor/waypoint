import { isDeepStrictEqual } from 'node:util';
import { Prisma } from '@prisma/client';
import { CHANGE_ACTION, HOUSEKEEPING_CHANGE } from '@waypoint/shared';
import {
  toBookingDto,
  toDocumentAttachmentDto,
  toEventDto,
  toMaybeItemDto,
  toNoteDto,
  toPlaceDto,
  toTaskDto,
  toTravelModeOverrideDto,
  toTripDto,
} from '../trips/trips.mapper';
import type { ChangeOp } from './change.service';

type Tx = Prisma.TransactionClient;

/** A row as the change log holds it: its DTO, with every absent field an explicit `null`. */
export type Row = Record<string, unknown>;

/**
 * What the change log can restore, each after the rows it points at, so rows can be recreated
 * in this order. A document is missing on purpose: its file is gone once it is deleted.
 */
const READERS = {
  // Without `memberCount`, which is not a column and would reach the clients as cleared.
  trip: async (tx: Tx, tripId: string) => {
    const { memberCount: _, ...trip } = toTripDto(
      await tx.trip.findUniqueOrThrow({ where: { id: tripId } }),
    );
    return [trip];
  },
  place: async (tx: Tx, tripId: string) =>
    (await tx.place.findMany({ where: { tripId } })).map(toPlaceDto),
  booking: async (tx: Tx, tripId: string) =>
    (await tx.booking.findMany({ where: { tripId } })).map(toBookingDto),
  event: async (tx: Tx, tripId: string) =>
    (await tx.event.findMany({ where: { tripId } })).map(toEventDto),
  maybeItem: async (tx: Tx, tripId: string) =>
    (await tx.maybeItem.findMany({ where: { tripId } })).map(toMaybeItemDto),
  note: async (tx: Tx, tripId: string) =>
    (await tx.note.findMany({ where: { tripId } })).map(toNoteDto),
  task: async (tx: Tx, tripId: string) =>
    (await tx.task.findMany({ where: { tripId } })).map(toTaskDto),
  documentAttachment: async (tx: Tx, tripId: string) =>
    (await tx.documentAttachment.findMany({ where: { tripId } })).map(toDocumentAttachmentDto),
  travelModeOverride: async (tx: Tx, tripId: string) =>
    (await tx.travelModeOverride.findMany({ where: { tripId } })).map(toTravelModeOverrideDto),
};
export type RowType = keyof typeof READERS;
export const ROW_TYPES = Object.keys(READERS) as RowType[];

export const isRowType = (entityType: string): entityType is RowType =>
  Object.hasOwn(READERS, entityType);

/** Every restorable row of one trip, by type and id. */
export class TripRows {
  private constructor(private readonly byType: Map<RowType, Map<string, Row>>) {}

  static async read(tx: Tx, tripId: string): Promise<TripRows> {
    const byType = new Map<RowType, Map<string, Row>>();
    for (const type of ROW_TYPES) {
      const rows = await READERS[type](tx, tripId);
      byType.set(type, new Map(rows.map((row) => [row.id, withNulls(row)])));
    }
    return new TripRows(byType);
  }

  get(entityType: string, entityId: string): Row | null {
    return this.byType.get(entityType as RowType)?.get(entityId) ?? null;
  }

  *entries(): Generator<[RowType, string, Row]> {
    for (const [type, rows] of this.byType) {
      for (const [id, row] of rows) yield [type, id, row];
    }
  }
}

const withNulls = (dto: object): Row =>
  Object.fromEntries(Object.entries(dto).map(([key, value]) => [key, value ?? null]));

export const sameRow = (a: Row | null, b: Row | null): boolean => isDeepStrictEqual(a, b);

/**
 * An assistant's write as the log must hold it to be undone (ADR-0245): whole rows, read under
 * the trip's lock. What the services pass is not enough. `before` is read ahead of the lock, so
 * two parallel requests can each hold a copy without the other's edit, and `after` is often
 * only the fields that were sent.
 *
 * It also adds the rows no service declares: what Postgres cascades away with a deleted host,
 * and references it sets to null.
 */
export function completeOps(ops: ChangeOp[], before: TripRows, after: TripRows): ChangeOp[] {
  const declared = new Set(ops.map((op) => `${op.entityType}:${op.entityId}`));
  const complete = ops.map((op) => {
    const [was, is] = [before, after].map((rows) => rows.get(op.entityType, op.entityId));
    if (!was && !is) return op;
    return { ...op, before: was ?? undefined, after: is ?? op.after };
  });
  const undeclared = (type: RowType, id: string) => !declared.has(`${type}:${id}`);
  for (const [entityType, entityId, was] of before.entries()) {
    const is = after.get(entityType, entityId);
    if (sameRow(was, is) || !undeclared(entityType, entityId)) continue;
    complete.push(
      is
        ? { entityType, entityId, action: CHANGE_ACTION.UPDATE, before: was, after: is }
        : {
            entityType,
            entityId,
            action: CHANGE_ACTION.DELETE,
            before: was,
            after: HOUSEKEEPING_CHANGE, // the host's own delete is what the feed tells
          },
    );
  }
  for (const [entityType, entityId, is] of after.entries()) {
    if (before.get(entityType, entityId) || !undeclared(entityType, entityId)) continue;
    complete.push({ entityType, entityId, action: CHANGE_ACTION.CREATE, after: is });
  }
  return complete;
}

const DATE_COLUMNS = new Set([
  'date',
  'startDate',
  'endDate',
  'startsAt',
  'endsAt',
  'startWindowEnd',
  'endWindowStart',
  'dueAt',
  'settledAt',
  'createdAt',
]);

/** Prisma takes a cleared JSON column only as `DbNull`. */
const JSON_COLUMNS = new Set(['details', 'aiSummary']);

function toColumns(row: Row, actorUserId: string): Row {
  const columns: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'updatedAt') continue; // Prisma stamps it
    if (key === 'updatedBy') columns[key] = actorUserId;
    else if (JSON_COLUMNS.has(key)) columns[key] = value ?? Prisma.DbNull;
    else columns[key] = value && DATE_COLUMNS.has(key) ? new Date(value as string) : value;
  }
  return columns;
}

/** The row types are named after their Prisma models, which TypeScript cannot call as a union. */
interface Table {
  create(args: { data: Row }): Promise<unknown>;
  update(args: { where: { id: string }; data: Row }): Promise<unknown>;
  deleteMany(args: { where: { id: string } }): Promise<unknown>;
}
const table = (tx: Tx, type: RowType) => tx[type] as unknown as Table;

export async function recreateRow(tx: Tx, type: RowType, row: Row, actorUserId: string) {
  await table(tx, type).create({ data: toColumns(row, actorUserId) });
}

/** Puts back the fields that differ between two versions of a row, and leaves the rest. */
export async function restoreRow(tx: Tx, type: RowType, from: Row, to: Row, actorUserId: string) {
  const changed = Object.fromEntries(
    Object.entries(to).filter(([key, value]) => !isDeepStrictEqual(value, from[key])),
  );
  const data = toColumns({ ...changed, updatedBy: actorUserId }, actorUserId);
  // Not in the DTO. Left alone it would announce the restored assignment as a new one.
  if (type === 'task' && 'assigneeUserId' in changed) data.assignedAt = null;
  await table(tx, type).update({ where: { id: to.id as string }, data });
}

/** `deleteMany`, because the row may already have gone with its host. */
export async function deleteRow(tx: Tx, type: RowType, id: string) {
  await table(tx, type).deleteMany({ where: { id } });
}
