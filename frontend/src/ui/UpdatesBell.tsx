// The way to the updates page, first in the trip header (ADR-0245). A NUMBER is only what waits
// for this person's yes; anything new to read is a dot, never a count to work off.
import { assistantCopy } from '../i18n/he-assistant';
import { useUpdates } from '../state/updates';
import { Icon } from './Icon';
import './updates-bell.css';

const MAX_COUNT = 9;

export function UpdatesBell({ onOpen }: { onOpen: () => void }) {
  const { waiting, hasNew } = useUpdates();
  return (
    <button
      type="button"
      className={'upd-btn' + (waiting || hasNew ? '' : ' is-quiet')}
      onClick={onOpen}
      aria-label={assistantCopy.updates.bell(waiting, hasNew)}
    >
      <Icon name="bell" />
      {waiting > 0 ? (
        <span className="upd-count" aria-hidden="true">
          {waiting > MAX_COUNT ? `${MAX_COUNT}+` : waiting}
        </span>
      ) : (
        hasNew && <span className="upd-dot" aria-hidden="true" />
      )}
    </button>
  );
}
