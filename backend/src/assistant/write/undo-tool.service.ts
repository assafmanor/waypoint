import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { defineTool, type AssistantTool, type AssistantToolSource } from '../assistant-tool';
import { currentAssistant } from '../assistant-context';
import { UNDO_TOOL, UndoService } from '../undo/undo.service';
import { idInput, tripInput } from './inputs';
import { ToolProblem } from './tool-problem';
import { WriteTripService } from './write-trip.service';

@Injectable()
export class UndoToolService implements AssistantToolSource {
  constructor(
    private readonly trips: WriteTripService,
    private readonly undo: UndoService,
  ) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: UNDO_TOOL,
        title: 'Undo a change',
        description:
          'Takes back everything one earlier call changed, or nothing at all. Use the requestId that call answered with, and the same trip. It cannot be undone again, and it does nothing if anyone edited the same items since.',
        permission: 'plans',
        input: z.object({ trip: tripInput, requestId: idInput }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, async (trip) => {
            const context = currentAssistant();
            if (!context) throw new ToolProblem('Undo is not available.');
            await this.undo.undoAsAssistant(context, trip.id, input.requestId);
            return { undone: true };
          }),
      }),
    ];
  }
}
