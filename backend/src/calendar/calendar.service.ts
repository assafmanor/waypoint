import { Injectable, NotFoundException } from '@nestjs/common';
import { generatePublicCode } from '../common/public-code.util';
import { PrismaService } from '../prisma/prisma.service';
import { CALENDAR_TRIP_SELECT, calendarEntries } from './calendar-entries';
import { renderCalendar } from './ics';

/** Twice a share code's length. Nobody types this one, and the calendar services that read it
 *  arrive from shared addresses, so a tight per-IP cap cannot be what protects it. */
export const CALENDAR_CODE_LENGTH = 16;

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  /** The caller's own link, made on first ask. */
  async link(tripId: string, userId: string): Promise<string> {
    // Only where there is none, so two taps at once cannot replace a link already handed out.
    await this.prisma.membership.updateMany({
      where: { tripId, userId, calendarCode: null },
      data: { calendarCode: generatePublicCode(CALENDAR_CODE_LENGTH) },
    });
    const { calendarCode } = await this.prisma.membership.findUniqueOrThrow({
      where: { tripId_userId: { tripId, userId } },
      select: { calendarCode: true },
    });
    return calendarCode!;
  }

  /** A new link. The old one stops at once. */
  async rotate(tripId: string, userId: string): Promise<string> {
    const calendarCode = generatePublicCode(CALENDAR_CODE_LENGTH);
    await this.prisma.membership.update({
      where: { tripId_userId: { tripId, userId } },
      data: { calendarCode },
    });
    return calendarCode;
  }

  /** One answer for a replaced code, a member who left and a code that never was. */
  async calendarByCode(code: string): Promise<string> {
    const membership = await this.prisma.membership.findUnique({
      where: { calendarCode: code },
      select: { trip: { select: CALENDAR_TRIP_SELECT } },
    });
    if (!membership) throw new NotFoundException('Calendar unavailable');
    return renderCalendar(membership.trip.name, calendarEntries(membership.trip));
  }
}
