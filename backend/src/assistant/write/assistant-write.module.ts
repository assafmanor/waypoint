import { Module } from '@nestjs/common';
import { EventsModule } from '../../events/events.module';
import { MaybeItemsModule } from '../../maybe-items/maybe-items.module';
import { NotesModule } from '../../notes/notes.module';
import { PlacesModule } from '../../places/places.module';
import { TasksModule } from '../../tasks/tasks.module';
import { TripsModule } from '../../trips/trips.module';
import { ListToolsService } from './list-tools.service';
import { PlaceFinderService } from './place-finder.service';
import { PlanToolsService } from './plan-tools.service';
import { TripToolsService } from './trip-tools.service';
import { WriteTripService } from './write-trip.service';

/** The tools that change flexible plans (ADR-0245). Each exported `*ToolsService` is an
 *  `AssistantToolSource`. `PlaceFinderService` is also for the booking tools. */
@Module({
  imports: [EventsModule, MaybeItemsModule, NotesModule, TasksModule, PlacesModule, TripsModule],
  providers: [
    WriteTripService,
    PlaceFinderService,
    PlanToolsService,
    ListToolsService,
    TripToolsService,
  ],
  exports: [
    WriteTripService,
    PlaceFinderService,
    PlanToolsService,
    ListToolsService,
    TripToolsService,
  ],
})
export class AssistantWriteModule {}
