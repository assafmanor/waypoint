import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AssistantWriteModule } from '../assistant/write/assistant-write.module';
import { MembershipGuard } from '../trips/membership.guard';
import { BookingImportController } from './booking-import.controller';
import { BookingImportService } from './booking-import.service';

@Module({
  imports: [AiModule, AssistantWriteModule],
  controllers: [BookingImportController],
  providers: [BookingImportService, MembershipGuard],
})
export class BookingImportModule {}
