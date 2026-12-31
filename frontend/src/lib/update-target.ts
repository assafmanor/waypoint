// Where a changed item opens (ADR-0245), in the trip it belongs to. `null` is "nowhere to send
// anyone": it is gone, or it has no screen of its own.
import type { UpdateItem } from '@waypoint/shared';
import { TAB_PARAM, TASK_PARAM } from '../state/nav-state';
import { noteHostTarget } from './note-host-target';

export function updateTarget(item: UpdateItem): string | null {
  if (!item.exists) return null;
  const { entityType: kind, entityId: id } = item;
  switch (kind) {
    case 'event':
    case 'booking':
    case 'document':
    case 'maybeItem':
      // No "today" to leave out of the URL: the page does not know the other trip's.
      return noteHostTarget({ kind, id, name: item.title, date: item.start?.date }, '');
    case 'task':
      return `/?${TAB_PARAM}=index&${TASK_PARAM}=${id}`;
    default:
      return null;
  }
}
