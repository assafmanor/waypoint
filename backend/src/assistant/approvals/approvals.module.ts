import { Module } from '@nestjs/common';
import { BookingsModule } from '../../bookings/bookings.module';
import { EventsModule } from '../../events/events.module';
import { MaybeItemsModule } from '../../maybe-items/maybe-items.module';
import { NotesModule } from '../../notes/notes.module';
import { PlacesModule } from '../../places/places.module';
import { SyncModule } from '../../sync/sync.module';
import { TasksModule } from '../../tasks/tasks.module';
import { AssistantWriteModule } from '../write/assistant-write.module';
import { ApprovalBoxService } from './approval-box.service';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';
import { BookingToolsService } from './booking-tools.service';
import { ChangePlannerService } from './change-planner.service';
import { HeldToolsService } from './held-tools.service';
import { LargeEditsService } from './large-edits.service';

/** Changes that wait for the person's yes (ADR-0245). `ApprovalsService.waitingFor` is what the
 *  updates page lists. */
@Module({
  imports: [
    SyncModule,
    BookingsModule,
    EventsModule,
    MaybeItemsModule,
    NotesModule,
    TasksModule,
    PlacesModule,
    AssistantWriteModule,
  ],
  controllers: [ApprovalsController],
  providers: [
    ApprovalsService,
    ApprovalBoxService,
    ChangePlannerService,
    BookingToolsService,
    HeldToolsService,
    LargeEditsService,
  ],
  exports: [ApprovalsService, ApprovalBoxService, BookingToolsService, LargeEditsService],
})
export class ApprovalsModule {}
