import { Injectable } from '@nestjs/common';
import { MAX_TRIP_NAME_LENGTH } from '@waypoint/shared';
import { z } from 'zod';
import { assertTripAdmin } from '../../common/trip-scope.util';
import { PrismaService } from '../../prisma/prisma.service';
import { TripsService } from '../../trips/trips.service';
import { defineTool, type AssistantTool, type AssistantToolSource } from '../assistant-tool';
import { dateInput, idInput, tripInput } from './inputs';
import { PlaceFinderService, placeInputSchema } from './place-finder.service';
import { describePlace } from './plan-tools.service';
import { ToolProblem } from './tool-problem';
import {
  assertNothingHidden,
  requestId,
  WriteTripService,
  type WriteTrip,
} from './write-trip.service';

const MAX_LISTED = 50;

@Injectable()
export class TripToolsService implements AssistantToolSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: WriteTripService,
    private readonly finder: PlaceFinderService,
    private readonly tripsService: TripsService,
  ) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'change_trip',
        title: "Change a trip's name or dates",
        description:
          "Changes a trip's name, first day or last day. Only a trip admin's assistant can. Plans and bookings do not move with the dates: tell the person which ones the answer lists as outside the trip.",
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          name: z.string().trim().min(1).max(MAX_TRIP_NAME_LENGTH).optional(),
          startDate: dateInput.optional(),
          endDate: dateInput.optional(),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, async (trip) => {
            const { name, startDate = trip.startDate, endDate = trip.endDate } = input;
            const datesChange = startDate !== trip.startDate || endDate !== trip.endDate;
            if (!name && !datesChange) throw new ToolProblem('Nothing to change was given.');
            if (endDate < startDate) {
              throw new ToolProblem('The last day would be before the first day.');
            }
            await assertAdmin(this.prisma, trip.id, caller.userId);
            assertNothingHidden(trip, trip.name, name);
            await this.tripsService.updateTrip(trip.id, caller.userId, {
              name,
              ...(datesChange && { startDate, endDate }),
            });
            return {
              trip: { id: trip.id, name: name ?? trip.redact(trip.name), startDate, endDate },
              ...(datesChange && (await this.outside(trip, startDate, endDate))),
              ...requestId(),
            };
          }),
      }),
      defineTool({
        name: 'pin_place',
        title: 'Put a place on the map',
        description:
          'Gives a map pin to a place of the trip that was saved without one. If placeOptions come back, ask the person which one and call again with its choice value.',
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          placeId: idInput,
          place: placeInputSchema.omit({ withoutPin: true }),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, async (trip) => {
            const place = trip.evidence.places.find(({ id }) => id === input.placeId);
            if (!place) throw new ToolProblem('There is no such place in this trip.');
            if (place.lat !== undefined) throw new ToolProblem('This place already has a map pin.');
            const pinned = await this.finder.pin(trip, caller.userId, place, input.place);
            if (pinned.id !== place.id) {
              // One row per real place in a trip, so the unpinned one stays as it was.
              throw new ToolProblem(
                'This trip already has that place on the map. Use change_plans to point the plan to it.',
                describePlace(trip, { place: pinned }),
              );
            }
            return { ...describePlace(trip, { place: pinned }), ...requestId() };
          }),
      }),
    ];
  }

  /** What the new dates leave out. Nothing moves by itself, so the person has to hear it. */
  private async outside(
    trip: WriteTrip,
    startDate: string,
    endDate: string,
  ): Promise<Record<string, unknown>> {
    const ideas = await this.prisma.maybeItem.findMany({
      where: {
        tripId: trip.id,
        consumed: false,
        OR: [{ targetDate: { lt: startDate } }, { targetDate: { gt: endDate } }],
      },
      select: { id: true, title: true, targetDate: true },
    });
    const plans = trip.evidence.events
      .filter((event) => event.date < startDate || (event.endDate ?? event.date) > endDate)
      .sort((a, b) => a.date.localeCompare(b.date));
    const outside = [
      ...plans.map(({ id, title, date, bookingId }) => ({
        id,
        title: trip.redact(title),
        date,
        type: bookingId ? 'booking' : 'plan',
      })),
      ...ideas.map(({ id, title, targetDate }) => ({
        id,
        title: trip.redact(title),
        date: targetDate,
        type: 'idea',
      })),
    ];
    return {
      outsideNewDates: outside.slice(0, MAX_LISTED),
      ...(outside.length > MAX_LISTED && { outsideNewDatesCount: outside.length }),
    };
  }
}

async function assertAdmin(prisma: PrismaService, tripId: string, userId: string): Promise<void> {
  try {
    await assertTripAdmin(prisma, tripId, userId);
  } catch {
    throw new ToolProblem('Only an admin of this trip can change its name or dates.');
  }
}
