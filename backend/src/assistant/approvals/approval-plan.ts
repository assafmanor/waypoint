import type {
  ApprovalItem,
  AssistantPermission,
  CreateBookingInput,
  UpdateBookingInput,
  UpdateEventInput,
} from '@waypoint/shared';
import type { GrantItem } from '../assistant-context';
import type { LocatedResult } from '../write/place-finder.service';

/** What an assistant can delete. Documents are missing because it never sees them, and places
 *  because one that nothing uses goes by itself. */
export type DeletableType = 'booking' | 'event' | 'maybeItem' | 'note' | 'task';

/** One service call the person's yes will run. */
export type ApprovalStep =
  | { do: 'create-booking'; input: CreateBookingInput }
  | { do: 'update-booking'; bookingId: string; input: UpdateBookingInput }
  | { do: 'update-event'; eventId: string; input: UpdateEventInput }
  | { do: 'delete'; entityType: DeletableType; entityId: string };

/** A place that is saved only with the yes. Steps use `ref` as its id until then. */
export interface NewPlace {
  ref: string;
  name: string;
  /** Missing when the place gets no map pin. */
  found?: LocatedResult;
}

export interface PlannedItem {
  /** As the person sees it. `before` is what stood in the trip when the assistant asked. */
  view: ApprovalItem;
  /** Every row this item stands for, at the version the person is asked about. */
  parts: GrantItem[];
}

export interface PlannedChange {
  steps: ApprovalStep[];
  newPlaces: NewPlace[];
  items: PlannedItem[];
}

/** A large edit to flexible plans: the call itself waits, and the yes runs it as it stands here.
 *  Every place in it is named by its id or by a `NewPlace` ref. */
export interface HeldCall {
  tool: string;
  input: Record<string, unknown>;
}

/** `PendingApproval.operations`. Written and read only here, so it is not parsed. */
export interface StoredPlan extends PlannedChange {
  /** What the assistant sent. The same request sent again finds the row already waiting. */
  asked: unknown;
  /** Set for a large edit, which then has no `steps`. */
  call?: HeldCall;
}

/** The switch a request needs. A large edit has no booking in it, and the booking lock still
 *  stands when it runs. */
export const accessNeeded = (operations: unknown): AssistantPermission =>
  (operations as StoredPlan).call ? 'plans' : 'bookings';
