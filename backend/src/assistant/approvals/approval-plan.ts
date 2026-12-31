import type {
  ApprovalItem,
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

/** `PendingApproval.operations`. Written and read only here, so it is not parsed. */
export interface StoredPlan extends PlannedChange {
  /** What the assistant sent. The same request sent again finds the row already waiting. */
  asked: unknown;
}
