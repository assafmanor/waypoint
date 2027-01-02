import 'reflect-metadata';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { toMembershipDto } from '../trips/trips.mapper';
import { CalendarService } from './calendar.service';

const ME = 'u-assaf';
const PEER = 'u-noam';
const day = (date: string) => new Date(`${date}T00:00:00Z`);

/** One property per line, the way a reader sees it once folding is undone. */
const unfold = (ics: string) => ics.replaceAll('\r\n ', '');
const entry = (ics: string, title: string): string =>
  unfold(ics)
    .split('BEGIN:VEVENT')
    .find((block) => block.includes(`SUMMARY:${title}`)) ?? '';

describe('CalendarService', () => {
  const prisma = new PrismaService();
  const service = new CalendarService(prisma);
  let tripId: string;

  beforeEach(async () => {
    const trip = await prisma.trip.create({
      data: {
        name: 'calendar test trip',
        destination: 'Tokyo',
        timezone: 'Asia/Tokyo',
        startDate: day('2099-03-12'),
        endDate: day('2099-03-20'),
        createdBy: ME,
        updatedBy: ME,
        memberships: { create: [{ userId: ME, role: 'admin' }, { userId: PEER }] },
      },
    });
    tripId = trip.id;
  });
  afterEach(() => prisma.trip.deleteMany({ where: { id: tripId } }));
  afterAll(() => prisma.$disconnect());

  const place = (name: string, timezone: string, address?: string) =>
    prisma.place.create({ data: { tripId, name, timezone, address, updatedBy: ME } });
  const plan = (data: object) =>
    prisma.event.create({
      data: {
        tripId,
        kind: 'soft',
        date: day('2099-03-13'),
        title: 'plan',
        updatedBy: ME,
        ...data,
      },
    });
  const read = async () => service.calendarByCode(await service.link(tripId, ME));

  it('gives each person one link of their own, and the same one every time', async () => {
    const [first, again] = await Promise.all([service.link(tripId, ME), service.link(tripId, ME)]);
    expect(again).toBe(first);
    expect(await service.link(tripId, PEER)).not.toBe(first);
  });

  it('stops the old link when it is replaced, and the link of a member who left', async () => {
    const old = await service.link(tripId, ME);
    const fresh = await service.rotate(tripId, ME);
    await expect(service.calendarByCode(old)).rejects.toThrow(NotFoundException);
    await expect(service.calendarByCode(fresh)).resolves.toContain('BEGIN:VCALENDAR');

    await prisma.membership.delete({ where: { tripId_userId: { tripId, userId: ME } } });
    await expect(service.calendarByCode(fresh)).rejects.toThrow(NotFoundException);
  });

  it('never tells the rest of the group what somebody’s link is', async () => {
    const code = await service.link(tripId, ME);
    const row = await prisma.membership.findFirstOrThrow({ where: { tripId, userId: ME } });
    expect(JSON.stringify(toMembershipDto(row))).not.toContain(code);
  });

  it('places a flight at its airport and says each end’s own clock', async () => {
    const from = await place('נתב״ג', 'Asia/Jerusalem');
    const to = await place('Narita', 'Asia/Tokyo');
    const booking = await prisma.booking.create({
      data: {
        tripId,
        type: 'flight',
        title: 'flight',
        confirmationCode: 'SECRET1',
        fromPlaceId: from.id,
        toPlaceId: to.id,
        updatedBy: ME,
      },
    });
    await plan({
      title: 'flight',
      kind: 'hard',
      category: 'transport',
      icon: '✈️',
      date: day('2099-03-12'),
      endDate: day('2099-03-13'),
      startsAt: new Date('2099-03-12T21:40:00Z'),
      endsAt: new Date('2099-03-13T09:05:00Z'),
      bookingId: booking.id,
    });

    const ics = await read();
    const flight = entry(ics, 'flight');
    expect(flight).toContain('DTSTART:20990312T214000Z');
    expect(flight).toContain('DTEND:20990313T090500Z');
    expect(flight).toContain('LOCATION:נתב״ג');
    expect(flight).toContain('DESCRIPTION:שעון מקומי: 23:40 - 18:05');
    expect(ics).not.toContain('SECRET1');
  });

  it('draws a stay across its nights, with or without hours', async () => {
    await plan({
      title: 'hotel',
      category: 'lodging',
      endDate: day('2099-03-16'),
      startsAt: new Date('2099-03-13T06:00:00Z'),
      endsAt: new Date('2099-03-16T02:00:00Z'),
    });
    await plan({ title: 'hostel', category: 'lodging', date: day('2099-03-16') });

    const ics = await read();
    expect(entry(ics, 'hotel')).toContain('DTSTART;VALUE=DATE:20990313');
    expect(entry(ics, 'hotel')).toContain('DTEND;VALUE=DATE:20990316');
    expect(entry(ics, 'hotel')).toContain('כניסה מ-15:00 · יציאה עד 11:00');
    expect(entry(ics, 'hostel')).toContain('DTEND;VALUE=DATE:20990317');
  });

  it('draws a hired car as the days you hold it, the return day included', async () => {
    await plan({
      title: 'car',
      category: 'transport',
      icon: '🚗',
      endDate: day('2099-03-15'),
      startsAt: new Date('2099-03-13T01:00:00Z'),
      endsAt: new Date('2099-03-15T09:00:00Z'),
    });
    expect(entry(await read(), 'car')).toContain('DTEND;VALUE=DATE:20990316');
  });

  it('leaves out a plan with no hour and a plan that was skipped', async () => {
    const at = { startsAt: new Date('2099-03-13T11:00:00Z') };
    await plan({ title: 'dinner', ...at });
    await plan({ title: 'someday' });
    await plan({ title: 'dropped', status: 'skipped', ...at });

    const ics = await read();
    expect(entry(ics, 'dinner')).toContain('DTSTART:20990313T110000Z');
    expect(ics).not.toContain('someday');
    expect(ics).not.toContain('dropped');
  });

  it('carries a move on the same entry', async () => {
    const dinner = await plan({ title: 'dinner', startsAt: new Date('2099-03-13T11:00:00Z') });
    const before = entry(await read(), 'dinner');
    await prisma.event.update({
      where: { id: dinner.id },
      data: { startsAt: new Date('2099-03-13T12:00:00Z') },
    });
    const after = entry(await read(), 'dinner');
    expect(after).toContain('DTSTART:20990313T120000Z');
    expect(after.match(/UID:.*/)?.[0]).toBe(before.match(/UID:.*/)?.[0]);
  });
});
