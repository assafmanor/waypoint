// Which items an assistant changed last (ADR-0245). The snapshot says so at boot; after that every
// change moves its own item's mark, and an edit by hand takes it off.
import { CHANGE_ACTION, type AssistantMark, type Change } from '@waypoint/shared';

type MarkingChange = Pick<Change, 'entityType' | 'entityId' | 'action'> &
  Partial<Pick<Change, 'actorUserId' | 'assistant' | 'createdAt'>>;

/** The same array when nothing moved, so a caller can skip its write. */
export function marksAfterChange(marks: AssistantMark[], change: MarkingChange): AssistantMark[] {
  const { entityType, entityId, action, assistant, actorUserId, createdAt } = change;
  const rest = marks.filter((m) => m.entityId !== entityId || m.entityType !== entityType);
  if (assistant && actorUserId && createdAt && action !== CHANGE_ACTION.DELETE) {
    return [...rest, { entityType, entityId, actorUserId, assistant, changedAt: createdAt }];
  }
  return rest.length === marks.length ? marks : rest;
}
