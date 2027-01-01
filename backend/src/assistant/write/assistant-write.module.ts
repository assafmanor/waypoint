import { Module } from '@nestjs/common';
import { EnrichmentModule } from '../../enrichment/enrichment.module';
import { EventsModule } from '../../events/events.module';
import { MaybeItemsModule } from '../../maybe-items/maybe-items.module';
import { NotesModule } from '../../notes/notes.module';
import { PlacesModule } from '../../places/places.module';
import { TasksModule } from '../../tasks/tasks.module';
import { TripsModule } from '../../trips/trips.module';
import { UndoModule } from '../undo/undo.module';
import { DestinationFinderService } from './destination-finder.service';
import { DescribePlacesService } from './describe-places.service';
import { ListToolsService } from './list-tools.service';
import { PlaceFinderService } from './place-finder.service';
import { PlanToolsService } from './plan-tools.service';
import { TripToolsService } from './trip-tools.service';
import { UndoToolService } from './undo-tool.service';
import { WriteTripService } from './write-trip.service';

/** The tools that change flexible plans (ADR-0245). Each exported `*ToolsService` is an
 *  `AssistantToolSource`. `PlaceFinderService` is also for the booking tools. */
@Module({
  imports: [
    EnrichmentModule,
    EventsModule,
    MaybeItemsModule,
    NotesModule,
    TasksModule,
    PlacesModule,
    TripsModule,
    UndoModule,
  ],
  providers: [
    WriteTripService,
    PlaceFinderService,
    DestinationFinderService,
    PlanToolsService,
    ListToolsService,
    DescribePlacesService,
    TripToolsService,
    UndoToolService,
  ],
  exports: [
    WriteTripService,
    PlaceFinderService,
    PlanToolsService,
    ListToolsService,
    DescribePlacesService,
    TripToolsService,
    UndoToolService,
  ],
})
export class AssistantWriteModule {}
