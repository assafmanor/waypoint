// The way to the updates page, in the trip header and on My trips (ADR-0245). Inside a trip the
// dot is about that trip only, or it would send people looking for a change that is not there. A NUMBER is only what waits
// for this person's yes; anything new to read is a dot, never a count to work off.
import { assistantCopy } from '../i18n/he-assistant';
import { useUpdates } from '../state/updates';
import { Icon } from './Icon';
import './updates-bell.css';

const MAX_COUNT = 9;

export function UpdatesBell({ tripId, onOpen }: { tripId?: string; onOpen: () => void }) {
  const { waiting, hasNew: hasNewIn } = useUpdates();
  const hasNew = hasNewIn(tripId);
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
