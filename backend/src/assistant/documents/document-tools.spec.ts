import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDocumentDraft, type DocumentType } from '@waypoint/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AssistantCaller } from '../assistant-tool';
import { DocumentToolsService } from './document-tools.service';

// Integration tests against the seeded dev Postgres. What an assistant may never learn is attacked
// in `testing/hostile-assistant.e2e.spec.ts`.
const USER = 'u-assaf';
const CODE = 'QWXYZP';

describe('documents through an assistant (ADR-0245)', () => {
  const prisma = new PrismaService();
  const tools = new DocumentToolsService(prisma);
  let tripId: string;

  const run = async (
    name: string,
    input: Record<string, unknown> = {},
    over: Partial<AssistantCaller> = {},
  ) => {
    const tool = tools.tools().find((t) => t.name === name)!;
    const caller: AssistantCaller = {
      connectionId: 'c',
      assistantName: 'Testbot',
      userId: USER,
      permissions: ['read', 'plans'],
      allTrips: false,
      tripIds: [tripId],
      secretsAllowed: false,
      documentNamesAllowed: true,
      ...over,
    };
    return JSON.parse(JSON.stringify(await tool.run(caller, tool.input.parse(input))));
  };
  const draftIn = (link: string) => readDocumentDraft(new URL(link).searchParams);

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2031-04-12T03:00:00Z'), toFake: ['Date'] });
    const trip = await prisma.trip.create({
      data: {
        name: 'Japan 31',
        destination: 'Tokyo',
        startDate: new Date('2031-04-10'),
        endDate: new Date('2031-04-14'),
        timezone: 'Asia/Tokyo',
        createdBy: USER,
        updatedBy: USER,
        memberships: { create: [{ userId: USER, role: 'admin' }] },
      },
    });
    tripId = trip.id;
    const by = { tripId, updatedBy: USER };
    await prisma.booking.create({
      data: { id: `${tripId}-hotel`, ...by, type: 'hotel', title: 'Inn', confirmationCode: CODE },
    });
    const day = { ...by, date: new Date('2031-04-12'), kind: 'soft' as const };
    await prisma.event.createMany({
      data: [
        { id: `${tripId}-stay`, ...day, title: 'Inn', bookingId: `${tripId}-hotel` },
        { id: `${tripId}-walk`, ...day, title: 'Walk' },
      ],
    });
    const document = (id: string, type: DocumentType, title: string) => ({
      ...{ id: `${tripId}-${id}`, ...by, type, title },
      ...{ fileRef: 'secret-ref', mimeType: 'image/png', sizeBytes: 1 },
    });
    await prisma.document.createMany({
      data: [
        document('voucher', 'reservation', `Voucher ${CODE}`),
        document('policy', 'insurance', 'Insurance'),
        document('passport', 'passport', 'Passport of Dana'),
        document('scan', 'other', 'Scan 1'),
      ],
    });
    const link = { tripId, documentId: `${tripId}-voucher`, createdBy: USER };
    await prisma.documentAttachment.createMany({
      data: [
        { ...link, bookingId: `${tripId}-hotel` },
        { ...link, eventId: `${tripId}-stay` },
      ],
    });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await prisma.trip.delete({ where: { id: tripId } });
  });
  afterAll(() => prisma.$disconnect());

  it('names tickets, reservations and insurance, each with what it is for and its own link', async () => {
    const { documents, openInTravelive } = await run('list_documents');
    expect(documents).toMatchObject([
      { name: 'Insurance', type: 'insurance', for: [] },
      { type: 'reservation', for: ['Inn'] },
    ]);
    expect(documents[1].name).toMatch(/^Voucher/);
    expect(JSON.stringify(documents)).not.toContain(CODE);
    expect(new URL(documents[1].openInTravelive).searchParams.get('doc')).toBe(`${tripId}-voucher`);
    expect(new URL(openInTravelive).searchParams.get('doc')).toBeNull();
  });

  it('opens the one that was named', async () => {
    const answer = await run('show_documents', { documentId: `${tripId}-policy` });
    expect(answer.documents).toHaveLength(1);
    expect(new URL(answer.openInTravelive).searchParams.get('doc')).toBe(`${tripId}-policy`);
  });

  it('still opens the documents for someone who connected under the old promise', async () => {
    const answer = await run('show_documents', {}, { documentNamesAllowed: false });
    expect(answer.documents).toEqual([]);
    expect(answer.note).toContain('connect again');
    expect(new URL(answer.openInTravelive).searchParams.get('focus')).toBe('docs');
  });

  it('prepares a document and saves nothing', async () => {
    const answer = await run('add_document', {
      type: 'ticket',
      name: 'כרטיסים',
      bookingId: `${tripId}-hotel`,
    });
    expect(answer).toMatchObject({ saved: false, document: { name: 'כרטיסים', for: 'Inn' } });
    expect(draftIn(answer.openInTravelive)).toEqual({
      type: 'ticket',
      title: 'כרטיסים',
      bookingId: `${tripId}-hotel`,
    });
    expect(await prisma.document.count({ where: { tripId } })).toBe(4);
  });

  it('hangs it on the booking behind a plan, and on the plan itself when there is none', async () => {
    const forPlan = async (eventId: string) =>
      draftIn((await run('add_document', { eventId })).openInTravelive);
    expect(await forPlan(`${tripId}-stay`)).toEqual({ bookingId: `${tripId}-hotel` });
    expect(await forPlan(`${tripId}-walk`)).toEqual({ eventId: `${tripId}-walk` });
  });

  it('refuses a booking from elsewhere, and a trip that is over', async () => {
    await expect(run('add_document', { bookingId: 'bk-hotel' })).rejects.toThrow('no such');
    vi.setSystemTime(new Date('2031-05-01T03:00:00Z'));
    await expect(run('add_document', { trip: tripId })).rejects.toThrow('over');
  });
});
