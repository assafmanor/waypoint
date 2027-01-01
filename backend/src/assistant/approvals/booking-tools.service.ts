import { Injectable } from '@nestjs/common';
import {
  ENTITY_TYPE,
  type ApprovalItem,
  type ApprovalView,
  type ApprovalViewStatus,
} from '@waypoint/shared';
import { z } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import {
  APPROVAL_ID,
  defineTool,
  type AssistantCaller,
  type AssistantTool,
  type AssistantToolSource,
} from '../assistant-tool';
import { cleanerForTrips } from '../read/clean-text';
import { assistantTrips } from '../trip-choice';
import { MAX_ITEMS, tripInput } from '../write/inputs';
import { problemOf } from '../write/tool-problem';
import { WriteTripService, type WriteTrip } from '../write/write-trip.service';
import { approvalLink } from './approval-link';
import { ApprovalsService } from './approvals.service';
import {
  bookingChangeInput,
  ChangePlannerService,
  deletionInput,
  Draft,
  fixedPlanChangeInput,
  newBookingInput,
} from './change-planner.service';

/** Fewer than elsewhere: the person reads every one of them before saying yes. */
const MAX_BOOKINGS = 10;

const WAITS =
  'Nothing changes until the person approves it, in this chat or through the link in the answer. Their words to you are not the approval. Put everything they asked for in one call, so they approve once.';
const PLACES =
  'If placeOptions come back, ask the person which one and send the whole request again with its choice value.';

export const STATUS_WORDS: Record<ApprovalViewStatus, string> = {
  pending: 'Waiting for the person. Nothing has changed yet.',
  approved: 'Approved and saved.',
  declined: 'The person said no. Nothing changed.',
  expired:
    'It waited 24 hours without an answer. Nothing changed. Ask again if it is still wanted.',
  stale:
    'The item was edited after the person was asked, so nothing changed. Read it again before asking again.',
  cancelled: 'No longer active. Nothing changed.',
  saving: 'Approved, and being saved now. Check again in a moment before saying it is done.',
  not_saved:
    'Approved, but not all of it was saved. Tell the person which items have saved: false. Read the trip again before asking for those again.',
};

/** A request's items as the assistant may hear of them. A link to a document is left out, title
 *  and all: documents never reach an assistant. */
export const itemsForAssistant = (
  items: ApprovalItem[],
  clean: (text: string) => string | undefined,
): Record<string, unknown>[] =>
  items
    .filter(({ entityType }) => entityType !== ENTITY_TYPE.DOCUMENT_ATTACHMENT)
    .map(({ entityType, entityId, title, action, saved }) => ({
      type: entityType,
      title: clean(title),
      action,
      // One that waits to be added has no row to look up yet.
      ...(action !== 'create' && { id: entityId }),
      ...(saved !== undefined && { saved }),
    }));

/** Bookings, fixed plans and deletions: whatever has to wait for the person's yes. */
@Injectable()
export class BookingToolsService implements AssistantToolSource {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: WriteTripService,
    private readonly planner: ChangePlannerService,
    private readonly approvals: ApprovalsService,
  ) {}

  tools(): AssistantTool[] {
    return [
      defineTool({
        name: 'add_bookings',
        title: 'Add bookings to a trip',
        description: `Adds flights, trains, hotels, restaurant reservations, car hire and other bookings the person already has. It never books anything. One booking for each flight or train of a journey. ${WAITS} ${PLACES}`,
        permission: 'bookings',
        input: z.object({
          trip: tripInput,
          bookings: z.array(newBookingInput).min(1).max(MAX_BOOKINGS),
        }),
        run: (caller, input) =>
          this.propose(caller, input, (draft) =>
            eachOf(
              input.bookings,
              ({ title, type }) => ({ title: title ?? type }),
              (booking) => this.planner.addBooking(draft, booking),
            ),
          ),
      }),
      defineTool({
        name: 'change_bookings',
        title: 'Change bookings in a trip',
        description: `Changes the times, places or details of bookings in Travelive only, never with the hotel or airline. Leave out what stays the same. When a start moves, give the new end as well if it is known. ${WAITS} ${PLACES}`,
        permission: 'bookings',
        input: z.object({
          trip: tripInput,
          changes: z.array(bookingChangeInput).min(1).max(MAX_BOOKINGS),
        }),
        run: (caller, input) =>
          this.propose(caller, input, (draft) =>
            eachOf(
              input.changes,
              ({ bookingId }) => ({ id: bookingId }),
              (change) => this.planner.changeBooking(draft, change),
            ),
          ),
      }),
      defineTool({
        name: 'change_fixed_plans',
        title: 'Change fixed plans in a trip',
        description: `Changes plans marked "fixed" that have no booking. ${WAITS} ${PLACES}`,
        permission: 'bookings',
        input: z.object({
          trip: tripInput,
          changes: z.array(fixedPlanChangeInput).min(1).max(MAX_BOOKINGS),
        }),
        run: (caller, input) =>
          this.propose(caller, input, (draft) =>
            eachOf(
              input.changes,
              ({ eventId }) => ({ id: eventId }),
              (change) => this.planner.changeFixedPlan(draft, change),
            ),
          ),
      }),
      defineTool({
        name: 'delete_items',
        title: 'Delete from a trip',
        description: `Deletes bookings, plans, ideas, notes or tasks, with the notes and tasks attached to them. Deleting a booking does not cancel it with the hotel or airline. To take back something you just did, use undo if you have it. ${WAITS}`,
        permission: 'bookings',
        input: z.object({ trip: tripInput, items: z.array(deletionInput).min(1).max(MAX_ITEMS) }),
        run: (caller, input) =>
          this.propose(caller, input, async (draft) => {
            await this.planner.deleteAll(draft, input.items);
            return [];
          }),
      }),
      defineTool({
        name: 'check_approvals',
        title: 'Check what is waiting for approval',
        description:
          'Says what became of the changes you asked for in the last day: approved, declined or still waiting. Use it when the person says they answered on the Travelive page.',
        // A large edit waits too, and that takes no bookings permission.
        permission: 'plans',
        readOnly: true,
        input: z.object({}),
        run: (caller) => this.recent(caller),
      }),
    ];
  }

  /** All of it becomes one question, or none of it does: an approval for half of what was
   *  asked would send the person round twice. */
  private propose(
    caller: AssistantCaller,
    input: { trip?: string },
    plan: (draft: Draft) => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>> {
    return this.trips.withTrip(caller, input.trip, async (trip) => {
      const draft = new Draft(trip, caller.userId);
      const notReady = await plan(draft);
      if (notReady.length > 0) {
        return { problem: 'The person was not asked yet. Settle these first.', notReady };
      }
      const { trip: _, ...asked } = input;
      const { steps, newPlaces, items } = draft;
      const { id } = await this.approvals.ask(caller, trip, asked, { steps, newPlaces, items });
      return waitingAnswer(await this.approvals.read(caller.userId, id), trip);
    });
  }

  private async recent(caller: AssistantCaller): Promise<Record<string, unknown>> {
    const trips = await assistantTrips(this.prisma, caller);
    const tripIds = trips.map(({ id }) => id);
    const clean = await cleanerForTrips(this.prisma, tripIds);
    const views = await this.approvals.recentBy(caller, tripIds);
    return {
      requests: views.map((view) => ({
        trip: { id: view.tripId, name: clean(view.tripName) },
        items: itemsForAssistant(view.items, clean),
        status: view.status,
        message: STATUS_WORDS[view.status],
        ...(view.status === 'pending' && { link: approvalLink(view.id) }),
      })),
    };
  }
}

export function waitingAnswer(
  { id, expiresAt, items }: ApprovalView,
  trip: WriteTrip,
): Record<string, unknown> {
  return {
    [APPROVAL_ID]: id,
    status: 'pending',
    message:
      'Nothing has changed yet. Give the person this link and ask them to approve it there. The link works only for them.',
    link: approvalLink(id),
    expiresAt,
    items: itemsForAssistant(items, trip.redact),
  };
}

export async function eachOf<T>(
  items: T[],
  label: (item: T) => Record<string, unknown>,
  work: (item: T) => Promise<void>,
): Promise<Record<string, unknown>[]> {
  const notReady: Record<string, unknown>[] = [];
  for (const item of items) {
    try {
      await work(item);
    } catch (err) {
      notReady.push({ ...label(item), ...problemOf(err) });
    }
  }
  return notReady;
}
