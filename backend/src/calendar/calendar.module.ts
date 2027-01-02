import { Module } from '@nestjs/common';
import { MembershipGuard } from '../trips/membership.guard';
import { CalendarLinkController, PublicCalendarController } from './calendar.controller';
import { CalendarService } from './calendar.service';

@Module({
  controllers: [CalendarLinkController, PublicCalendarController],
  providers: [CalendarService, MembershipGuard],
})
export class CalendarModule {}
