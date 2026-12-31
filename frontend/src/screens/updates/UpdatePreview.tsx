// What changed in one item, before going anywhere (ADR-0245): who, when, each detail's first and
// last value, and one button to the item's own screen.
import type { UpdateItem, UpdateLine } from '@waypoint/shared';
import { assistantCopy } from '../../i18n/he-assistant';
import { previewText } from '../../lib/update-text';
import { updateTarget } from '../../lib/update-target';
import { Icon } from '../../ui/Icon';
import { Sheet } from '../../ui/Sheet';
import { Avatar } from '../../ui/primitives/Avatar';

const copy = assistantCopy.updates;

export function UpdateBy({ line: { actor, assistant }, when }: { line: UpdateLine; when: string }) {
  return (
    <>
      {assistant && <Icon name="assistant" />}
      <bdi>{actor.displayName}</bdi>
      {assistant && (
        <>
          , {copy.through} <bdi>{assistant.name}</bdi>
        </>
      )}{' '}
      · {when}
    </>
  );
}

export function UpdatePreview({
  line,
  item,
  today,
  when,
  onOpen,
  onClose,
}: {
  line: UpdateLine;
  item: UpdateItem;
  today: string;
  when: string;
  onOpen: (to: string) => void;
  onClose: () => void;
}) {
  const { title, happened, facts, also } = previewText(item, today);
  const target = updateTarget(item);
  return (
    <Sheet ariaLabel={title} onClose={onClose}>
      <div className="upd-preview">
        <h2 className="upd-pv-title">
          <bdi>{title}</bdi>
        </h2>
        <p className="upd-pv-sub">
          {happened && `${happened} · `}
          <bdi>{line.trip.name}</bdi>
        </p>
        <div className="upd-pv-by">
          <Avatar person={line.actor} size="inherit" className="upd-av" />
          <span className="upd-meta">
            <UpdateBy line={line} when={when} />
          </span>
        </div>
        {facts.length > 0 && (
          <dl className="upd-facts">
            {facts.map(({ label, before, after }) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  {before && (
                    <del>
                      <span className="visually-hidden">{copy.was} </span>
                      <bdi>{before}</bdi>
                    </del>
                  )}{' '}
                  <bdi>{after}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
        {also && <p className="upd-pv-also">{also}</p>}
        {target ? (
          <button type="button" className="upd-pv-go" onClick={() => onOpen(target)}>
            {copy.goTo[item.entityType]}
          </button>
        ) : (
          !item.exists && <p className="upd-pv-also">{copy.gone}</p>
        )}
      </div>
    </Sheet>
  );
}
