import { AsyncLocalStorage } from 'node:async_hooks';
import { ForbiddenException } from '@nestjs/common';
import { ERROR_CODE } from '@waypoint/shared';

/** The entity types a grant can name. Membership is missing on purpose, so no approval can
 *  cover one. */
export type GrantableEntity =
  | 'trip'
  | 'event'
  | 'booking'
  | 'maybeItem'
  | 'place'
  | 'note'
  | 'task'
  | 'document'
  | 'documentAttachment'
  | 'travelModeOverride';

export interface GrantItem {
  entityType: GrantableEntity;
  entityId: string;
  /** The row's `updatedAt` as an ISO string when the person was asked (`createdAt` for an
   *  attachment, which is never edited). `null` means the row must not exist yet. */
  version: string | null;
}

/**
 * What lets one request past the lock in `ChangeService`, and only for the items it names.
 *
 * - `approval`: the person said yes to these items. Build it only from a `PendingApproval`
 *   row that was just answered, never from anything the assistant sent.
 * - `undo`: takes back an earlier request. It may delete what that request created and
 *   nothing else, and never touches a protected row.
 */
export type AssistantGrant = { tripId: string; items: GrantItem[] } & (
  { kind: 'approval' } | { kind: 'undo'; undoesRequestId: string }
);

export interface AssistantContext {
  connectionId: string;
  /** The assistant's own name for itself, for the live label. Untrusted text. */
  assistantName: string;
  userId: string;
  /** One id per tool call. `ChangeService` writes the `AssistantRequest` row itself, with the
   *  first change, so a caller only has to generate this. */
  requestId: string;
  tool: string;
  grant?: AssistantGrant;
  /** The ids this call's new items get, by position. Set when a person was shown them first. */
  itemIds?: string[];
}

const storage = new AsyncLocalStorage<AssistantContext>();

/** Runs `fn` as an assistant. Every service call inside it is held to the assistant rules, so
 *  existing services need no extra parameter. Anything started inside and left running
 *  inherits the identity too. */
export function runAsAssistant<T>(context: AssistantContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(context, fn);
}

export function currentAssistant(): AssistantContext | undefined {
  return storage.getStore();
}

/** For the few writes that bypass `ChangeService` or change who may do what: no assistant,
 *  no approval that could allow it. */
export function refuseAssistant(): void {
  if (!currentAssistant()) return;
  throw new ForbiddenException({
    error: { code: ERROR_CODE.ASSISTANT_NOT_ALLOWED, message: 'An assistant cannot do this.' },
  });
}
