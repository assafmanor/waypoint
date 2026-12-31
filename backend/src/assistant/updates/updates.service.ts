import { Injectable } from '@nestjs/common';
import { Prisma, type Trip, type User } from '@prisma/client';
import {
  dueZone,
  ENTITY_TYPE,
  eventDisplayZones,
  MEMBERSHIP_ROLE,
  tripZoneCrossings,
  type AssistantUndoStatus,
  type Booking,
  type EntityType,
  type Place,
  type Task,
  type TripEvent,
  type UpdateLine,
  type UpdateMoment,
  type Updates,
} from '@waypoint/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { TripRows, type Row } from '../../sync/trip-rows';
import { toUserDto } from '../../trips/trips.mapper';
import { ApprovalsService } from '../approvals/approvals.service';
import { UndoService } from '../undo/undo.service';
import { rowName, toLines, type BurstLine, type LoggedChange } from './bursts';

type Tx = Prisma.TransactionClient;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** One import can log hundreds of rows. Far past a week of a group's planning, and it keeps one
 *  read bounded; the newest are kept. */
const MAX_CHANGES = 2000;
/** An undo stamps its request and logs its own changes in one transaction, moments apart. */
const UNDO_SPAN_MS = 10_000;

/** What the updates page shows one person (ADR-0245). */
@Injectable()
export class UpdatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly undos: UndoService,
    private readonly approvals: ApprovalsService,
  ) {}

  async read(userId: string): Promise<Updates> {
    const nowMs = Date.now();
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      include: { trip: true },
    });
    const lines = await Promise.all(
      memberships.map(({ trip, role, joinedAt }) =>
        this.tripLines({
          userId,
          trip,
          isAdmin: role === MEMBERSHIP_ROLE.ADMIN,
          // What the group did before you came is the trip, not news.
          since: new Date(Math.max(nowMs - WEEK_MS, joinedAt.getTime())),
          nowMs,
        }),
      ),
    );
    return {
      waiting: await this.approvals.waitingFor(userId),
      lines: lines.flat().sort((a, b) => b.at.localeCompare(a.at)),
    };
  }

  private async tripLines(input: {
    userId: string;
    trip: Trip;
    isAdmin: boolean;
    since: Date;
    nowMs: number;
  }): Promise<UpdateLine[]> {
    const { userId, trip, isAdmin, since, nowMs } = input;
    const rows = await this.prisma.change.findMany({
      where: {
        tripId: trip.id,
        createdAt: { gte: since },
        // You know what you did by hand. What your assistant did is worth checking.
        OR: [{ actorUserId: { not: userId } }, { assistantRequestId: { not: null } }],
      },
      include: {
        user: true,
        assistantRequest: { include: { connection: { select: { name: true } } } },
      },
      orderBy: { seq: 'desc' },
      take: MAX_CHANGES,
    });
    if (rows.length === 0) return [];
    const logged = withoutUndos(rows.reverse());

    return this.prisma.$transaction(
      async (tx) => {
        // Deleted since the memberships were read. One gone trip must not fail the whole page.
        if ((await tx.trip.count({ where: { id: trip.id } })) === 0) return [];
        const current = await TripRows.read(tx, trip.id);
        const documents = await tx.document.findMany({
          where: { tripId: trip.id },
          select: { id: true, title: true },
        });
        const documentTitles = new Map(documents.map(({ id, title }) => [id, title]));
        const byKey = loggedRows(rows);
        const names = await memberNames(tx, rows);
        const lines = toLines(logged.map(toLogged), {
          nowMs,
          ...clocksIn(trip, current, rows, nowMs),
          exists: (type, id) =>
            type === ENTITY_TYPE.DOCUMENT ? documentTitles.has(id) : current.get(type, id) !== null,
          nameOf: (type, id) => {
            const row = current.get(type, id) ?? byKey.get(`${type}:${id}`);
            return documentTitles.get(id) ?? (row ? rowName(row) || null : null);
          },
          memberName: (id) => names.get(id) ?? '',
        });

        const actors = new Map(rows.map((row) => [row.actorUserId, row.user]));
        const requests = new Map(
          rows
            .flatMap((row) => (row.assistantRequest ? [row.assistantRequest] : []))
            .map((r) => [r.id, r]),
        );
        const adminOnly = new Set(
          rows
            .filter((row) => row.entityType === ENTITY_TYPE.TRIP && !isAdmin)
            .map((row) => row.assistantRequestId),
        );
        const result: UpdateLine[] = [];
        for (const line of lines) {
          const request = line.requestId ? requests.get(line.requestId) : undefined;
          const undo =
            request && (request.undoneAt || !adminOnly.has(request.id))
              ? await this.undos.statusAmong(tx, trip.id, request.id, current)
              : null;
          const assistant = request
            ? { requestId: request.id, name: request.connection.name, undo }
            : null;
          result.push(toLineDto(line, trip, actors.get(line.actorUserId)!, assistant));
        }
        return result;
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

type ChangeRow = Prisma.ChangeGetPayload<{
  include: {
    user: true;
    assistantRequest: { include: { connection: { select: { name: true } } } };
  };
}>;

/** The undone line itself says so. Without this, the undo's own changes would tell it again, as
 *  if someone had deleted those plans. The log does not link the two, hence the time. */
function withoutUndos(rows: ChangeRow[]): ChangeRow[] {
  const undone = new Map<string, { by: string | null; at: number }[]>();
  for (const { assistantRequest: request, entityType, entityId } of rows) {
    if (!request?.undoneAt) continue;
    const key = `${entityType}:${entityId}`;
    const undos = undone.get(key) ?? [];
    undone.set(key, [...undos, { by: request.undoneBy, at: request.undoneAt.getTime() }]);
  }
  return rows.filter((row) => {
    if (row.assistantRequest?.undoneAt) return true;
    const undos = undone.get(`${row.entityType}:${row.entityId}`) ?? [];
    return !undos.some(
      ({ by, at }) =>
        by === row.actorUserId && Math.abs(row.createdAt.getTime() - at) < UNDO_SPAN_MS,
    );
  });
}

const toLogged = (row: ChangeRow): LoggedChange => ({
  id: row.id,
  actorUserId: row.actorUserId,
  entityType: row.entityType as EntityType,
  entityId: row.entityId,
  action: row.action,
  before: row.before as Row | null,
  after: row.after as Row | null,
  createdAt: row.createdAt,
  requestId: row.assistantRequestId,
});

/**
 * The hour the screens print. A deleted flight's booking and airports are gone from the trip,
 * and without them its time would read on the destination's clock, so the logged rows fill in.
 */
function clocksIn(trip: Trip, current: TripRows, rows: ChangeRow[], nowMs: number) {
  const byType = (type: EntityType): Row[] => {
    const known = new Map<string, Row>();
    for (const { entityType, entityId, before } of rows) {
      if (entityType === type && before) known.set(entityId, before as Row);
    }
    for (const [entityType, id, row] of current.entries()) {
      if (entityType === type) known.set(id, row);
    }
    return [...known.values()];
  };
  const events = byType(ENTITY_TYPE.EVENT).filter(({ id }) => current.get('event', id as string));
  const bookings = byType(ENTITY_TYPE.BOOKING) as unknown as Booking[];
  const places = byType(ENTITY_TYPE.PLACE) as unknown as Place[];
  const crossings = tripZoneCrossings(events as unknown as TripEvent[], bookings, places);

  const due = (task: Row): UpdateMoment => {
    const { dueAt, dueHasTime } = task as unknown as Task;
    const clock = { nowMs, crossings, primaryZone: trip.timezone };
    const at = moment(dueAt, '', dueZone(task as unknown as Task, clock));
    return dueHasTime ? at : { ...at, time: null };
  };
  const moments = (event: Row): { start: UpdateMoment; end: UpdateMoment } => {
    const zones = eventDisplayZones(event as unknown as TripEvent, {
      bookings,
      places,
      crossings,
      primaryZone: trip.timezone,
    });
    const date = event.date as string;
    return {
      start: moment(event.startsAt, date, zones.start),
      end: moment(event.endsAt, (event.endDate as string | null) ?? date, zones.end),
    };
  };
  return { moments, due };
}

/** The last the log knew of each item, for naming one that is gone. */
function loggedRows(rows: ChangeRow[]): Map<string, Row> {
  const known = new Map<string, Row>();
  for (const { entityType, entityId, before, after } of rows) {
    const key = `${entityType}:${entityId}`;
    known.set(key, { ...known.get(key), ...(before as Row | null), ...(after as Row | null) });
  }
  return known;
}

function moment(instant: unknown, date: string, timeZone: string): UpdateMoment {
  if (typeof instant !== 'string') return { date, time: null };
  const at = new Date(instant);
  return {
    date: new Intl.DateTimeFormat('en-CA', { timeZone }).format(at),
    time: new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
    }).format(at),
  };
}

async function memberNames(tx: Tx, rows: ChangeRow[]): Promise<Map<string, string>> {
  const field: Partial<Record<string, string>> = {
    [ENTITY_TYPE.MEMBERSHIP]: 'userId',
    [ENTITY_TYPE.TASK]: 'assigneeUserId',
  };
  const ids = rows
    .flatMap(({ entityType, before, after }) =>
      [before, after].map((row) => (row as Row | null)?.[field[entityType] ?? '']),
    )
    .filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) return new Map();
  const users = await tx.user.findMany({
    where: { id: { in: ids } },
    select: { id: true, displayName: true },
  });
  return new Map(users.map((user) => [user.id, user.displayName]));
}

function toLineDto(
  { id, at, counts, items, day }: BurstLine,
  trip: Trip,
  user: User,
  assistant: { requestId: string; name: string; undo: AssistantUndoStatus | null } | null,
): UpdateLine {
  const { email: _, preferredCurrency: __, createdAt: ___, ...actor } = toUserDto(user);
  return {
    id,
    trip: { id: trip.id, name: trip.name },
    actor,
    assistant,
    at: at.toISOString(),
    counts,
    items,
    day,
  };
}
