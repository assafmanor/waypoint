import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Change } from '@prisma/client';
import {
  CHANGE_ACTION,
  ERROR_CODE,
  EVENT_KIND,
  type AssistantUndoStatus,
  type ChangeAction,
} from '@waypoint/shared';
import { assertTripAdmin } from '../../common/trip-scope.util';
import { PrismaService } from '../../prisma/prisma.service';
import { ChangeService, type ChangeOp } from '../../sync/change.service';
import {
  deleteRow,
  isRowType,
  recreateRow,
  restoreRow,
  ROW_TYPES,
  sameRow,
  TripRows,
  type Row,
  type RowType,
} from '../../sync/trip-rows';
import { runAsAssistant, type AssistantContext, type GrantItem } from '../assistant-context';

type Tx = Prisma.TransactionClient;

/** The tool name an undo is recorded under. An undo cannot itself be undone, so an assistant
 *  told "undo that" twice does not bring the change back. */
export const UNDO_TOOL = 'undo';

/** One item: what the request left (`from`) and what was there before it (`to`). `null` is
 *  "no such row". */
interface Step {
  type: RowType;
  id: string;
  from: Row | null;
  to: Row | null;
}

type Plan =
  | { status: 'undone' }
  | { status: 'changed' }
  | { status: 'ready' | 'needs_confirm'; steps: Step[] };

/**
 * Takes back everything one assistant request changed, or nothing (ADR-0245). It refuses once
 * any of it was edited since, or once someone built on something the request added.
 */
@Injectable()
export class UndoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changes: ChangeService,
  ) {}

  /** For a list that offers undo. The undo checks again under the trip's lock. */
  async status(tripId: string, requestId: string): Promise<AssistantUndoStatus> {
    return (await this.readPlan(tripId, requestId)).status;
  }

  /** The same, for a caller that already holds this trip's rows and asks about many requests. */
  async statusAmong(
    tx: Tx,
    tripId: string,
    requestId: string,
    current: TripRows,
  ): Promise<AssistantUndoStatus> {
    return (await planUndo(tx, tripId, requestId, current)).status;
  }

  /** By a member, in the app. Works with assistant access switched off. Safe to repeat. */
  async undo(tripId: string, requestId: string, userId: string, confirm: boolean): Promise<void> {
    await this.apply(tripId, requestId, userId, confirm);
  }

  /** By an assistant, for a request its own person made. The booking lock still applies, so a
   *  booking or a hard event is refused with `ASSISTANT_APPROVAL_REQUIRED`. */
  async undoAsAssistant(
    context: AssistantContext,
    tripId: string,
    requestId: string,
  ): Promise<void> {
    const own = await this.prisma.assistantRequest.findFirst({
      where: { id: requestId, tripId, connection: { userId: context.userId } },
      select: { id: true },
    });
    if (!own) throw notFound();
    const plan = await this.readPlan(tripId, requestId);
    const items: GrantItem[] = !('steps' in plan)
      ? []
      : plan.steps
          .filter((step) => step.from && !step.to)
          .map(({ type, id, from }) => ({
            entityType: type,
            entityId: id,
            version: (from!.updatedAt ?? from!.createdAt) as string,
          }));
    await runAsAssistant(
      {
        ...context,
        tool: UNDO_TOOL,
        grant: { kind: 'undo', tripId, items, undoesRequestId: requestId },
      },
      () => this.apply(tripId, requestId, context.userId, true),
    );
  }

  private readPlan(tripId: string, requestId: string): Promise<Plan> {
    return this.prisma.$transaction(
      async (tx) => planUndo(tx, tripId, requestId, await TripRows.read(tx, tripId)),
      { isolationLevel: 'RepeatableRead' },
    );
  }

  private async apply(
    tripId: string,
    requestId: string,
    userId: string,
    confirm: boolean,
  ): Promise<void> {
    try {
      await this.changes.mutateMany<null>({
        tripId,
        actorUserId: userId,
        apply: async (tx) => {
          const before = await TripRows.read(tx, tripId);
          const plan = await planUndo(tx, tripId, requestId, before);
          if (plan.status === 'undone') return { entity: null, ops: [] };
          if (plan.status === 'changed') throw unavailable();
          if (plan.status === 'needs_confirm' && !confirm) throw confirmRequired();
          if (plan.steps.some((step) => step.type === 'trip')) {
            await assertTripAdmin(tx, tripId, userId);
          }

          const steps = inWriteOrder(plan.steps);
          for (const { type, id, from, to } of steps) {
            if (!to) await deleteRow(tx, type, id);
            else if (from) await restoreRow(tx, type, from, to, userId);
            else await recreateRow(tx, type, to, userId);
          }
          await tx.assistantRequest.update({
            where: { id: requestId },
            data: { undoneAt: new Date(), undoneBy: userId },
          });

          const after = await TripRows.read(tx, tripId);
          const ops = steps.map((step): ChangeOp => ({
            entityType: step.type,
            entityId: step.id,
            action: actionOf(step),
            before: before.get(step.type, step.id) ?? undefined,
            after: after.get(step.type, step.id) ?? undefined,
          }));
          return { entity: null, ops };
        },
      });
    } catch (err) {
      // What a recreated row points at is gone, or its unique slot was taken since.
      if (err instanceof Prisma.PrismaClientKnownRequestError && CANNOT_RESTORE.has(err.code)) {
        throw unavailable();
      }
      throw err;
    }
  }
}

const CANNOT_RESTORE = new Set(['P2002', 'P2003']);

async function planUndo(
  tx: Tx,
  tripId: string,
  requestId: string,
  current: TripRows,
): Promise<Plan> {
  const request = await tx.assistantRequest.findFirst({
    where: { id: requestId, tripId },
    include: { changes: { orderBy: { seq: 'asc' } } },
  });
  if (!request) throw notFound();
  if (request.undoneAt) return { status: 'undone' };
  if (request.tool === UNDO_TOOL) return { status: 'changed' };

  const byItem = new Map<string, Step>();
  for (const change of request.changes) {
    const { entityType: type, entityId: id } = change;
    if (!isRowType(type)) return { status: 'changed' };
    const { before, after } = rowsOf(change);
    const step = byItem.get(`${type}:${id}`);
    if (!step) byItem.set(`${type}:${id}`, { type, id, from: after, to: before });
    else if (sameRow(step.from, before)) step.from = after;
    else return { status: 'changed' }; // someone else wrote it in the middle of the request
  }
  const steps = [...byItem.values()].filter((step) => step.from || step.to);

  const usedByOthers = new Set<unknown>();
  for (const [type, id, row] of current.entries()) {
    if (byItem.has(`${type}:${id}`)) continue;
    for (const [key, value] of Object.entries(row)) if (key.endsWith('Id')) usedByOthers.add(value);
  }

  const kept: Step[] = [];
  for (const step of steps) {
    const now = current.get(step.type, step.id);
    const intact =
      sameRow(step.from, now) || (await onlyUndoneSince(tx, tripId, requestId, step, now));
    const added = !step.to;
    if (intact && !(added && usedByOthers.has(step.id))) kept.push({ ...step, from: now });
    // A place shows nowhere on its own, so one that others now use just stays.
    else if (!(added && step.type === 'place')) return { status: 'changed' };
  }
  if (steps.length > 0 && kept.length === 0) return { status: 'changed' };
  return { status: kept.some(needsConfirm) ? 'needs_confirm' : 'ready', steps: kept };
}

/** The item before and after one logged change. */
function rowsOf({ action, before, after }: Pick<Change, 'action' | 'before' | 'after'>) {
  return {
    before: action === CHANGE_ACTION.CREATE ? null : (before as Row | null),
    after: action === CHANGE_ACTION.DELETE ? null : (after as Row | null),
  };
}

/**
 * Is the item back to what this request left, because every later change to it was another
 * request that has been undone? That is how people undo several requests, newest first. The row
 * alone cannot tell: undoing renews its stamps, and a person may have typed the old value back.
 *
 * An undo made in the app is logged like any edit by a person. It is recognised by its place:
 * an undo is refused once anyone else wrote the item, so the first change after an undone
 * request can only be its undo.
 */
async function onlyUndoneSince(
  tx: Tx,
  tripId: string,
  requestId: string,
  step: Step,
  now: Row | null,
): Promise<boolean> {
  const item = { tripId, entityType: step.type, entityId: step.id };
  const last = await tx.change.findFirstOrThrow({
    where: { ...item, assistantRequestId: requestId },
    orderBy: { seq: 'desc' },
  });
  const later = await tx.change.findMany({
    where: { ...item, seq: { gt: last.seq } },
    orderBy: { seq: 'asc' },
    include: { assistantRequest: true },
  });

  const undone: string[] = []; // undone requests whose undo has not come up yet, newest last
  let row = step.from;
  for (const change of later) {
    const { before, after } = rowsOf(change);
    if (!sameRow(row, before)) return false;
    row = after;
    const request = change.assistantRequest;
    if (!request || request.tool === UNDO_TOOL) {
      if (!undone.pop()) return false; // a person's own edit
    } else if (!request.undoneAt) return false;
    else if (undone.at(-1) !== request.id) undone.push(request.id);
  }
  return undone.length === 0 && sameRow(row, now) && sameRow(unstamped(step.from), unstamped(now));
}

const unstamped = (row: Row | null): Row | null =>
  row && { ...row, updatedAt: null, updatedBy: null };

/** The app's hard-event guard (ADR-0011), and every booking. */
const needsConfirm = ({ type, from, to }: Step): boolean =>
  type === 'booking' ||
  (type === 'event' && [from, to].some((row) => row?.kind === EVENT_KIND.HARD || row?.bookingId));

/** Recreate, then restore, then delete: a restored row may point at a recreated one, and must
 *  let go of an added one before that takes it along. */
function inWriteOrder(steps: Step[]): Step[] {
  const rank = ({ type, from, to }: Step) => [
    !to ? 2 : from ? 1 : 0,
    ROW_TYPES.indexOf(type),
    to?.parentTaskId ? 1 : 0, // a sub-task after its task
  ];
  return [...steps].sort((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  });
}

const actionOf = ({ from, to }: Step): ChangeAction =>
  !to ? CHANGE_ACTION.DELETE : from ? CHANGE_ACTION.UPDATE : CHANGE_ACTION.CREATE;

// Like the lock's errors, none of these carries trip data.
const notFound = () => new NotFoundException('Request not found');
const unavailable = () =>
  new ConflictException({
    error: {
      code: ERROR_CODE.ASSISTANT_UNDO_UNAVAILABLE,
      message: 'Something in this request changed since, so nothing was undone.',
    },
  });
const confirmRequired = () =>
  new ConflictException({
    error: {
      code: ERROR_CODE.HARD_EVENT_REQUIRES_CONFIRM,
      message: 'This undoes a change to a booking or a hard event. Confirm to proceed.',
    },
  });
