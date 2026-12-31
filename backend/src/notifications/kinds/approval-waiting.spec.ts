import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service';
import { ASSISTANT_ACCESS } from '../../common/env';
import type { DueInput } from '../notification-kind';
import { ANSWER_GRACE_MS, approvalWaitingKind } from './approval-waiting.kind';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

interface Row {
  id: string;
  userId?: string;
  askedAgo: number;
  largeEdit?: boolean;
}

function input(
  rows: Row[],
  { toldAgo, members = ['dana'] }: { toldAgo?: number; members?: string[] } = {},
) {
  const queries: unknown[] = [];
  const prisma = {
    pendingApproval: {
      findMany: ({ where }: { where: unknown }) => {
        queries.push(where);
        return Promise.resolve(
          rows
            .map(({ id, userId = 'dana', askedAgo, largeEdit }) => ({
              id,
              userId,
              tripId: 'jp',
              createdAt: new Date(NOW - askedAgo),
              expiresAt: new Date(NOW - askedAgo + 24 * HOUR),
              trip: { name: 'יפן 2027' },
              operations: largeEdit ? { call: {} } : {},
            }))
            .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
        );
      },
    },
    notificationSend: {
      groupBy: () =>
        Promise.resolve(
          toldAgo === undefined
            ? []
            : [{ userId: 'dana', _max: { sentAt: new Date(NOW - toldAgo) } }],
        ),
    },
    trip: {
      findMany: () =>
        Promise.resolve([
          { id: 'jp', endDate: new Date('2027-04-20T00:00:00Z'), timezone: 'Asia/Tokyo' },
        ]),
    },
    membership: {
      findMany: () => Promise.resolve(members.map((userId) => ({ tripId: 'jp', userId }))),
    },
  } as unknown as PrismaService;
  const due = {
    prisma,
    nowMs: NOW,
    zonesFor: () =>
      Promise.resolve({ crossings: [], primaryZone: 'Asia/Jerusalem', bookings: [], places: [] }),
  } as unknown as DueInput;
  return { due, queries };
}
const run = (...args: Parameters<typeof input>) => approvalWaitingKind.due(input(...args).due);

const before = process.env[ASSISTANT_ACCESS];
beforeEach(() => {
  process.env[ASSISTANT_ACCESS] = 'bookings';
});
afterEach(() => {
  if (before === undefined) delete process.env[ASSISTANT_ACCESS];
  else process.env[ASSISTANT_ACCESS] = before;
});

describe('approval.waiting', () => {
  it('asks the database nothing while assistants cannot change anything', async () => {
    process.env[ASSISTANT_ACCESS] = 'read';
    const { due, queries } = input([{ id: 'a', askedAgo: HOUR }]);
    expect(await approvalWaitingKind.due(due)).toEqual([]);
    expect(queries).toEqual([]);
  });

  it('speaks only of large edits while assistants cannot change bookings', async () => {
    process.env[ASSISTANT_ACCESS] = 'plans';
    expect(await run([{ id: 'a', askedAgo: HOUR }])).toEqual([]);
    expect(await run([{ id: 'a', askedAgo: HOUR, largeEdit: true }])).toHaveLength(1);
  });

  it('waits for the assistant’s own box to be answered first', async () => {
    expect(await run([{ id: 'a', askedAgo: ANSWER_GRACE_MS - 1 }])).toEqual([]);
    expect(await run([{ id: 'a', askedAgo: ANSWER_GRACE_MS }])).toHaveLength(1);
  });

  it('opens the one request, and says until when on the reader’s clock', async () => {
    const [send] = await run([{ id: 'a', askedAgo: 45 * MINUTE }]);
    expect(send).toMatchObject({ userId: 'dana', tripId: 'jp', subjectId: 'a' });
    expect(send.payload.url).toBe('/assistant/approve/a');
    expect(send.payload.body).toBe('יפן 2027 · אפשר לאשר עד 13:15 מחר');
  });

  it('says "today" once the deadline is today', async () => {
    // Asked at 23:00 in Israel and held back by quiet hours: 07:00 the next morning.
    const { due } = input([{ id: 'a', askedAgo: -9 * HOUR }]);
    const [send] = await approvalWaitingKind.due({ ...due, nowMs: NOW + 17 * HOUR });
    expect(send.payload.body).toContain('עד 23:00 היום');
  });

  it('sends one notification for a burst, and does not repeat it', async () => {
    const burst = Array.from({ length: 20 }, (_, i) => ({
      id: `a${i}`,
      askedAgo: 6 * MINUTE - i * 1000,
    }));
    const sends = await run(burst);
    expect(sends).toHaveLength(1);
    expect(sends[0].payload.title).toContain('20');
    expect(sends[0].payload.url).toBe('/updates');
    expect(await run(burst, { toldAgo: MINUTE })).toEqual([]);
  });

  it('speaks again for a request made after the last send', async () => {
    const rows = [
      { id: 'old', askedAgo: 2 * HOUR },
      { id: 'new', askedAgo: 10 * MINUTE },
    ];
    const [send] = await run(rows, { toldAgo: HOUR });
    expect(send.subjectId).toBe('new');
    expect(send.payload.title).toContain('2');
  });

  it('leaves out someone who is no longer on the trip', async () => {
    expect(await run([{ id: 'a', askedAgo: HOUR }], { members: ['noam'] })).toEqual([]);
  });

  it('asks only for requests that can still be answered', async () => {
    const { due, queries } = input([]);
    await approvalWaitingKind.due(due);
    expect(queries[0]).toEqual({
      status: 'pending',
      expiresAt: { gt: new Date(NOW) },
      connection: { revokedAt: null },
      trip: { assistantsAllowed: true },
    });
  });
});
