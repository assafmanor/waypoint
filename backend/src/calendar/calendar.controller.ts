import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { calendarLinkSchema, type CalendarLink } from '@waypoint/shared';
import type { Response } from 'express';
import { createZodDto, ZodSerializerDto } from 'nestjs-zod';
import { CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { Public } from '../auth/public.decorator';
import { applyPublicShareHeaders } from '../sharing/public-response-headers';
import { MembershipGuard } from '../trips/membership.guard';
import { CalendarService } from './calendar.service';

class CalendarLinkDto extends createZodDto(calendarLinkSchema) {}

const FILE_EXTENSION = '.ics';
const toLink = (code: string): CalendarLink => ({ calendarUrl: `/cal/${code}${FILE_EXTENSION}` });

/** A person's own link to a trip (ADR-0248). Every route acts on the caller's membership only. */
@ApiTags('calendar')
@ApiBearerAuth()
@Controller('trips/:tripId/calendar-link')
@UseGuards(MembershipGuard)
export class CalendarLinkController {
  constructor(private readonly calendar: CalendarService) {}

  @Put()
  @ApiOkResponse({ type: CalendarLinkDto })
  @ZodSerializerDto(CalendarLinkDto)
  async link(
    @CurrentUser() user: Principal,
    @Param('tripId') tripId: string,
  ): Promise<CalendarLink> {
    return toLink(await this.calendar.link(tripId, user.userId));
  }

  @Post('rotate')
  @ApiCreatedResponse({ type: CalendarLinkDto })
  @ZodSerializerDto(CalendarLinkDto)
  async rotate(
    @CurrentUser() user: Principal,
    @Param('tripId') tripId: string,
  ): Promise<CalendarLink> {
    return toLink(await this.calendar.rotate(tripId, user.userId));
  }
}

/** What a calendar app reads. The code is the credential, as on `/s/<code>` (ADR-0213). */
@ApiTags('calendar')
@Controller('cal')
@Public()
export class PublicCalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get(':file')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async read(@Param('file') file: string, @Res() res: Response): Promise<void> {
    if (!file.endsWith(FILE_EXTENSION)) throw new NotFoundException('Calendar unavailable');
    const body = await this.calendar.calendarByCode(file.slice(0, -FILE_EXTENSION.length));
    applyPublicShareHeaders(res);
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(body);
  }
}
