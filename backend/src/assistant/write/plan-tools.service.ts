import { Injectable } from '@nestjs/common';
import {
  EVENT_KIND,
  EVENT_SOURCE,
  EVENT_STATUS,
  updateEventSchema,
  type UpdateEventInput,
  type TripEvent,
} from '@waypoint/shared';
import { z } from 'zod';
import { EventsService } from '../../events/events.service';
import { MaybeItemsService } from '../../maybe-items/maybe-items.service';
import { NotesService } from '../../notes/notes.service';
import { PrismaService } from '../../prisma/prisma.service';
import { defineTool, type AssistantTool, type AssistantToolSource } from '../assistant-tool';
import { assertNewTimes, changedEventTimes, newEventTimes } from './event-times';
import {
  ASK_FIRST,
  categoryInput,
  dateInput,
  idInput,
  MAX_ITEMS,
  timeInput,
  titleInput,
  tripInput,
} from './inputs';
import { PlaceFinderService, placeInputSchema, type FoundPlace } from './place-finder.service';
import { BOOKING_PROBLEM, problemOf, ToolProblem } from './tool-problem';
import { assertNothingHidden, WriteTripService, type WriteTrip } from './write-trip.service';

const PLACE_RULE =
  'Give the place whenever there is one, so it gets a map pin. If placeOptions come back, ask the person which one and call again for that item alone. Tell them which place was pinned.';

export const newEventInput = z.object({
  title: titleInput
    .optional()
    .describe("Needed unless ideaId is given, which brings the idea's own title."),
  date: dateInput,
  startTime: timeInput.optional(),
  endTime: timeInput.optional().describe('HH:MM. Earlier than startTime means after midnight.'),
  category: categoryInput.optional(),
  place: placeInputSchema.optional(),
  ideaId: idInput.optional().describe('Schedules this idea, which then leaves the ideas list.'),
});
export const eventChangeInput = z.object({
  eventId: idInput,
  title: titleInput.optional(),
  date: dateInput.optional(),
  startTime: timeInput.optional().describe('HH:MM. The length stays the same without endTime.'),
  endTime: timeInput.optional(),
  category: categoryInput.optional(),
  place: placeInputSchema.optional(),
  status: z.enum(['planned', 'done', 'skipped']).optional(),
});
export const newIdeaInput = z.object({
  title: titleInput,
  category: categoryInput.optional(),
  place: placeInputSchema.optional(),
  day: dateInput.optional().describe('A day it might suit. It is still an idea, not a plan.'),
});

/** Flexible plans and ideas. Bookings and fixed events are turned away here in plain words,
 *  and the lock in `ChangeService` refuses them whatever happens here. */
@Injectable()
export class PlanToolsService implements AssistantToolSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: WriteTripService,
    private readonly finder: PlaceFinderService,
    private readonly events: EventsService,
    private readonly ideas: MaybeItemsService,
    private readonly notes: NotesService,
  ) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'add_plans',
        title: 'Add plans to a trip',
        description: `Adds flexible plans to days of a trip, several at once. Not for flights, hotels or anything with a reservation. Saved at once, and one call is undone as a whole. ${ASK_FIRST} ${PLACE_RULE}`,
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          plans: z.array(newEventInput).min(1).max(MAX_ITEMS),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.plans,
              (plan) => ({ title: plan.title, ideaId: plan.ideaId }),
              (plan, id) => this.addEvent(trip, caller.userId, plan, id),
            ),
          ),
      }),
      defineTool({
        name: 'change_plans',
        title: 'Change plans in a trip',
        description: `Changes flexible plans, several at once: title, day, time, place, or done and skipped. Leave out what stays the same. Bookings and fixed events are refused. ${ASK_FIRST} ${PLACE_RULE}`,
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          changes: z.array(eventChangeInput).min(1).max(MAX_ITEMS),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.changes,
              ({ eventId }) => ({ id: eventId }),
              (change) => this.changeEvent(trip, caller.userId, change),
            ),
          ),
      }),
      defineTool({
        name: 'add_ideas',
        title: 'Add ideas to a trip',
        description: `Adds ideas the group might do, with no fixed day or time, several at once. ${ASK_FIRST} ${PLACE_RULE}`,
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          ideas: z.array(newIdeaInput).min(1).max(MAX_ITEMS),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              input.ideas,
              ({ title }) => ({ title }),
              (idea, id) => this.addIdea(trip, caller.userId, idea, id),
            ),
          ),
      }),
      defineTool({
        name: 'change_idea_day',
        title: 'Change the day of an idea',
        description:
          'Moves an idea to another possible day, or to no day. To put it in the plan, use add_plans with its ideaId.',
        permission: 'plans',
        input: z.object({
          trip: tripInput,
          ideaId: idInput,
          day: dateInput.nullable().describe('null for no particular day'),
        }),
        run: (caller, input) =>
          this.trips.withTrip(caller, input.trip, (trip) =>
            this.trips.forEach(
              [input],
              ({ ideaId }) => ({ id: ideaId }),
              async ({ ideaId, day }) => {
                if (day) assertInTrip(trip, day);
                const idea = await this.ideas.update(
                  trip.id,
                  ideaId,
                  { targetDate: day },
                  caller.userId,
                );
                return { id: idea.id, title: trip.redact(idea.title), day };
              },
            ),
          ),
      }),
    ];
  }

  private async addEvent(
    trip: WriteTrip,
    userId: string,
    plan: z.output<typeof newEventInput>,
    id: string | undefined,
  ): Promise<Record<string, unknown>> {
    assertInTrip(trip, plan.date);
    assertNewTimes(plan);
    const idea = plan.ideaId ? await this.openIdea(trip, plan.ideaId) : undefined;
    const title = plan.title ?? idea?.title;
    if (!title) throw new ToolProblem('A plan needs a title.');

    const found = plan.place && (await this.finder.find(trip, userId, plan.place));
    const placeId = found?.place.id ?? idea?.placeId ?? undefined;
    const event = await this.events.create(trip.id, userId, {
      id,
      title,
      date: plan.date,
      ...newEventTimes(plan, placeId, trip.evidence),
      category: plan.category ?? idea?.category ?? undefined,
      icon: idea?.icon ?? undefined,
      kind: EVENT_KIND.SOFT,
      placeId,
      // After the day's other untimed plans, as the app's own form does.
      sortOrder: 99,
      source: idea ? EVENT_SOURCE.MAYBE_SHELF : EVENT_SOURCE.MANUAL,
    });
    const answer = this.savedEvent(trip, event, plan, found);
    if (!idea) return answer;
    try {
      await this.takeOffShelf(trip, userId, idea.id, event.id);
      return answer;
    } catch (err) {
      // The plan is in, so calling this a failure would have the assistant add it again.
      return { ...answer, note: `The idea is still in the ideas list. ${problemOf(err).problem}` };
    }
  }

  async openIdea(trip: WriteTrip, ideaId: string) {
    const idea = await this.prisma.maybeItem.findFirst({ where: { id: ideaId, tripId: trip.id } });
    if (!idea) throw new ToolProblem('There is no such idea in this trip.');
    if (idea.consumed) throw new ToolProblem('This idea is already in the plan.');
    return idea;
  }

  /** What the app does when an idea is scheduled: its notes follow it to the day. */
  private async takeOffShelf(
    trip: WriteTrip,
    userId: string,
    ideaId: string,
    eventId: string,
  ): Promise<void> {
    const notes = await this.prisma.note.findMany({
      where: { tripId: trip.id, maybeItemId: ideaId },
    });
    for (const { id, title, body, url, category } of notes) {
      const host = { eventId, maybeItemId: null };
      await this.notes.update(trip.id, id, { title, body, url, category, ...host }, userId);
    }
    await this.ideas.consume(trip.id, ideaId, userId);
  }

  /** The plan a change is for, once everything that needs no place lookup has been checked:
   *  a lookup costs money. */
  changeable(trip: WriteTrip, change: z.output<typeof eventChangeInput>): TripEvent {
    const event = trip.evidence.events.find(({ id }) => id === change.eventId);
    if (!event) throw new ToolProblem('There is no such plan in this trip.');
    if (event.kind === EVENT_KIND.HARD || event.bookingId) throw new ToolProblem(BOOKING_PROBLEM);
    assertNothingHidden(trip, event.title, change.title);
    if (change.date) assertInTrip(trip, change.date);
    // Checked with the old place first, so bad times are refused before a lookup too.
    changedEventTimes(event, change, event.placeId, trip.evidence);
    return event;
  }

  private async changeEvent(
    trip: WriteTrip,
    userId: string,
    change: z.output<typeof eventChangeInput>,
  ): Promise<Record<string, unknown>> {
    const event = this.changeable(trip, change);
    const found = change.place && (await this.finder.find(trip, userId, change.place));
    const patch = eventPatch(trip, event, change, found?.place.id);
    // Checked, not taken: its output carries a default `source` that would rewrite where the
    // plan came from.
    updateEventSchema.parse(patch);
    const saved = await this.events.update(trip.id, event.id, userId, patch, false);
    trip.evidence.events = trip.evidence.events.map((e) => (e.id === saved.id ? saved : e));
    return this.savedEvent(trip, saved, change, found);
  }

  private async addIdea(
    trip: WriteTrip,
    userId: string,
    { title, category, place, day }: z.output<typeof newIdeaInput>,
    id: string | undefined,
  ): Promise<Record<string, unknown>> {
    if (day) assertInTrip(trip, day);
    const found = place && (await this.finder.find(trip, userId, place));
    const idea = await this.ideas.create(trip.id, userId, {
      id,
      title,
      category,
      targetDate: day,
      placeId: found?.place.id,
    });
    return { id: idea.id, title, day, ...describePlace(trip, found) };
  }

  private savedEvent(
    trip: WriteTrip,
    event: TripEvent,
    typed: { startTime?: string; endTime?: string },
    found: FoundPlace | undefined,
  ): Record<string, unknown> {
    return {
      id: event.id,
      title: trip.redact(event.title),
      date: event.date,
      ...(typed.startTime && { startTime: typed.startTime }),
      ...(typed.endTime && { endTime: typed.endTime }),
      ...(event.status !== EVENT_STATUS.PLANNED && { status: event.status }),
      ...describePlace(trip, found),
    };
  }
}

/** What a change writes. `trip.evidence` has to know the new place by now. */
export function eventPatch(
  trip: WriteTrip,
  event: TripEvent,
  change: z.output<typeof eventChangeInput>,
  placeId: string | undefined,
): UpdateEventInput {
  const moves = change.date || change.startTime || change.endTime || placeId;
  const patch: UpdateEventInput = {
    title: change.title,
    category: change.category,
    status: change.status,
    placeId,
    ...(moves && changedEventTimes(event, change, placeId ?? event.placeId, trip.evidence)),
  };
  if (Object.values(patch).every((value) => value === undefined)) {
    throw new ToolProblem('Nothing to change was given.');
  }
  return patch;
}

export function describePlace(
  trip: WriteTrip,
  found: FoundPlace | undefined,
): Record<string, unknown> {
  if (!found) return {};
  const { place, withoutPin } = found;
  return {
    place: {
      id: place.id,
      name: trip.redact(place.name),
      ...(place.address && { address: trip.redact(place.address) }),
      onMap: place.lat !== undefined && place.lng !== undefined,
      ...(withoutPin && { note: withoutPin }),
    },
  };
}

export function assertInTrip(trip: WriteTrip, date: string): void {
  if (date >= trip.startDate && date <= trip.endDate) return;
  throw new ToolProblem(
    `That day is outside the trip, which is ${trip.startDate} to ${trip.endDate}.`,
  );
}
